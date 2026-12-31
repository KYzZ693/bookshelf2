#!/usr/bin/env node
// 13357 Publishing (www.13357.co, own MakeWebEasy shop) catalog scraper.
//
// Usage:
//   node scripts/scrapers/p13357.mjs                 crawl (cache first) and write scripts/data/p13357.json
//   node scripts/scrapers/p13357.mjs --offline       rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/p13357.mjs --max 20        stop after 20 product pages (quick test)
//   node scripts/scrapers/p13357.mjs --status AGENT  write progress to .pipeline/agents/AGENT.json
//   node scripts/scrapers/p13357.mjs --progress FILE write the same progress object to FILE instead
//
// Source: https://www.13357.co/sitemap.xml lists every /product/<productId>-<skuId>/<slug> page. A product
// page carries schema.org Product JSON-LD (name, sku = ISBN-13, category path, images, offer price), the
// "เขียนโดย ..." credit line and the full description tab (synopsis + "ข้อมูลหนังสือเพิ่มเติม": size,
// bonus items, cover price).
// robots.txt (checked by the scraper before the first request to each host): Disallow /include/ and /page/
// only, no Crawl-delay. We keep 1 request / 3.5 s per host.
//
// Scope (coordinator decision): fiction (novels, Y / yuri, mystery, short stories, youth literature, tales)
// and manga only. Non-fiction categories (finance, self-help, psychology, academic, travel, essays /
// memoirs), the detective puzzle / game books (category เกมสืบสวน) and defective-stock listings are skipped
// and counted in summary.skipped.

import { createHash } from 'node:crypto';
import { promises as fs, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'p13357';
const PUBLISHER = '13357 Publishing';
const SOURCE = 'https://www.13357.co';
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const MIN_INTERVAL_MS = 3500; // per host
const MIN_COVER_WIDTH = 300;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(SCRIPTS_DIR, '..');
const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', KEY);
const OUT_FILE = path.join(SCRIPTS_DIR, 'data', `${KEY}.json`);
const PIPELINE_DIR = path.join(ROOT, '.pipeline');

// ---------- command line ----------

const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const OFFLINE = args.includes('--offline');
const MAX = argValue('--max') != null ? Number(argValue('--max')) : Infinity;
if (!(MAX > 0)) {
  console.error('--max needs a positive number');
  process.exit(1);
}
const AGENT = argValue('--status');
const PROGRESS_FILE = argValue('--progress') ?? (AGENT ? path.join(PIPELINE_DIR, 'agents', `${AGENT}.json`) : null);

const warnings = [];
const warn = (msg) => {
  warnings.push(msg);
  console.warn('WARN:', msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha1 = (s) => createHash('sha1').update(s).digest('hex');

function writeJsonAtomic(file, obj) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file.replace(/\.json$/, '') + '.tmp';
  writeFileSync(tmp, JSON.stringify(obj, null, 1) + '\n', 'utf8');
  renameSync(tmp, file);
}

// ---------- progress file ----------

const st = { doing: 'Crawling', series: null, done: 0, total: 0, state: 'running' };
let lastStatusWrite = 0;
function writeStatus() {
  if (!PROGRESS_FILE) return;
  lastStatusWrite = Date.now();
  try {
    writeJsonAtomic(PROGRESS_FILE, {
      agent: AGENT ?? 'opus-collect-a',
      model: 'opus',
      stage: 1,
      doing: st.doing,
      publisher: PUBLISHER,
      series: st.series,
      done: st.done,
      total: st.total,
      state: st.state,
      updated: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('status write failed:', err.message);
  }
}
function status(patch = {}) {
  const changed = (patch.doing !== undefined && patch.doing !== st.doing) || (patch.series !== undefined && patch.series !== st.series);
  Object.assign(st, patch);
  if (changed || Date.now() - lastStatusWrite > 5000) writeStatus();
}
const heartbeat = PROGRESS_FILE ? setInterval(writeStatus, 15000) : null;
heartbeat?.unref();

// ---------- HTTP: disk cache, robots.txt, 1 request / 3.5 s per host, stop on a block ----------

const hosts = new Map(); // host -> { last, interval, robots, blocked }
const hostState = (host) => {
  if (!hosts.has(host)) hosts.set(host, { last: 0, interval: MIN_INTERVAL_MS, robots: null, blocked: null });
  return hosts.get(host);
};
async function throttle(h) {
  const wait = h.last + h.interval - Date.now();
  if (wait > 0) await sleep(wait);
  h.last = Date.now();
}
const cachePaths = (key) => {
  const h = sha1(key);
  return { meta: path.join(CACHE_DIR, `${h}.meta.json`), body: path.join(CACHE_DIR, `${h}.body`) };
};
async function readCache(key) {
  const p = cachePaths(key);
  try {
    const meta = JSON.parse(await fs.readFile(p.meta, 'utf8'));
    const body = meta.status === 200 || meta.status === 206 ? await fs.readFile(p.body) : null;
    return { ...meta, body };
  } catch {
    return null;
  }
}
async function writeCache(key, meta, body) {
  const p = cachePaths(key);
  await fs.mkdir(CACHE_DIR, { recursive: true });
  if (body) await fs.writeFile(p.body, body);
  await fs.writeFile(p.meta, JSON.stringify(meta));
}

// Markers of an interstitial challenge page only. Normal pages can carry Cloudflare's injected
// /cdn-cgi/challenge-platform/ script or a reCAPTCHA login widget, so those strings are not used.
const CHALLENGE_RE = /<title>\s*(?:Just a moment\.\.\.|Attention Required! \| Cloudflare)|cf-browser-verification|window\._cf_chl_opt|captcha-delivery\.com/i;

function block(host, reason, url) {
  const h = hostState(host);
  if (h.blocked) return;
  h.blocked = reason;
  warn(`BLOCKED on ${host}: ${reason} (${url}); stopped all requests to this host`);
  try {
    const dir = path.join(PIPELINE_DIR, 'questions');
    mkdirSync(dir, { recursive: true });
    const taken = new Set(readdirSync(dir));
    let n = 1;
    while (taken.has(`ca-${n}.json`) || taken.has(`ca-${n}.tmp`)) n++;
    writeJsonAtomic(path.join(dir, `ca-${n}.json`), {
      id: `ca-${n}`,
      for: 'opus',
      from: AGENT ?? 'opus-collect-a',
      publisher: PUBLISHER,
      text: `${PUBLISHER} (${KEY}): ${host} answered ${reason} for ${url}. The scraper stopped on this host and did not work around it. Data so far is in the cache; how should we proceed?`,
      options: ['wait and retry later at a slower rate', 'skip this host', 'ask the owner'],
      state: 'open',
      answer: null,
      asked: new Date().toISOString(),
      answered_at: null,
    });
  } catch (err) {
    console.warn('question write failed:', err.message);
  }
}

function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const m = raw.replace(/#.*/, '').trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent || !cur) groups.push((cur = { agents: [], rules: [], delay: null }));
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (field === 'disallow' || field === 'allow') cur.rules.push({ allow: field === 'allow', path: value });
    else if (field === 'crawl-delay') cur.delay = Number(value) || null;
  }
  const ours = groups.filter((g) => g.agents.some((a) => a !== '*' && 'bookshelfimporter'.includes(a)));
  const pick = ours.length ? ours : groups.filter((g) => g.agents.includes('*'));
  return { rules: pick.flatMap((g) => g.rules), delay: Math.max(0, ...pick.map((g) => g.delay ?? 0)) || null };
}
function robotsAllows(robots, p) {
  let best = null;
  for (const r of robots.rules) {
    if (r.path === '') continue;
    const re = new RegExp('^' + r.path.split('').map((c) => (c === '*' ? '.*' : c === '$' ? '$' : c.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join(''));
    let decoded = p;
    try {
      decoded = decodeURI(p);
    } catch {
      // keep raw
    }
    if (!re.test(p) && !re.test(decoded)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return !best || best.allow;
}
async function robotsFor(origin) {
  const h = hostState(new URL(origin).host);
  if (h.robots) return h.robots;
  const url = `${origin}/robots.txt`;
  let r = await readCache(url);
  if (!r && !OFFLINE) {
    await throttle(h);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      const body = Buffer.from(await res.arrayBuffer());
      r = { status: res.status, body: res.status === 200 ? body : null };
      if (res.status === 403 || res.status === 429) block(new URL(origin).host, `HTTP ${res.status} on robots.txt`, url);
      else if (res.status < 500) await writeCache(url, { status: res.status, finalUrl: res.url, fetchedAt: new Date().toISOString() }, r.body);
    } catch (err) {
      warn(`robots.txt of ${origin} not readable (${err.message}); treated as allow-all`);
      r = null;
    }
  }
  h.robots = r && r.status === 200 && r.body ? parseRobots(r.body.toString('utf8')) : { rules: [], delay: null };
  if (h.robots.delay && h.robots.delay * 1000 > h.interval) h.interval = h.robots.delay * 1000;
  return h.robots;
}

/** GET with disk cache. 5xx and network errors are temporary: retried with backoff, never cached. */
async function get(url, { range = null } = {}) {
  const cacheKey = range ? `${url}#range=${range}` : url;
  const cached = await readCache(cacheKey);
  if (cached) return cached;
  if (OFFLINE) return { status: null, body: null };
  const u = new URL(url);
  const h = hostState(u.host);
  if (h.blocked) return { status: null, body: null };
  const robots = await robotsFor(u.origin);
  if (!robotsAllows(robots, u.pathname + u.search)) {
    warn(`robots.txt disallows ${url}; not fetched`);
    return { status: null, body: null };
  }
  let lastStatus = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(5000 * 2 ** (attempt - 1));
    if (h.blocked) break;
    await throttle(h);
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'th,en;q=0.8', ...(range ? { Range: `bytes=${range}` } : {}) },
        redirect: 'follow',
        signal: AbortSignal.timeout(45000),
      });
    } catch (err) {
      if (attempt === 2) warn(`fetch failed after retries: ${url} (${err.message})`);
      continue;
    }
    const body = Buffer.from(await res.arrayBuffer());
    const contentType = res.headers.get('content-type') ?? '';
    if (res.status === 403 || res.status === 429) {
      block(u.host, `HTTP ${res.status}`, url);
      return { status: res.status, body: null };
    }
    if (/text\/html/.test(contentType) && body.length < 200000 && CHALLENGE_RE.test(body.toString('utf8'))) {
      block(u.host, 'a captcha / bot challenge page', url);
      return { status: null, body: null };
    }
    if (res.status >= 500) {
      lastStatus = res.status;
      if (attempt === 2) warn(`HTTP ${res.status} after retries (not cached): ${url}`);
      continue;
    }
    const ok = res.status === 200 || res.status === 206;
    const meta = { status: res.status, finalUrl: res.url, contentType, fetchedAt: new Date().toISOString() };
    await writeCache(cacheKey, meta, ok ? body : null);
    return { ...meta, body: ok ? body : null };
  }
  return { status: lastStatus, body: null };
}
async function getText(url) {
  const r = await get(url);
  return r.status === 200 && r.body ? r.body.toString('utf8') : null;
}

// ---------- image size from the first bytes ----------

function imageSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const m = buf[i + 1];
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      if (m === 0xd9) break;
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return null;
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
  }
  if (buf.toString('ascii', 0, 3) === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  return null;
}
/** { width, height } of an image from its first 128 KB (the whole file when the header is further in). */
async function imageInfo(url) {
  let r = await get(url, { range: '0-131071' });
  let size = r.body ? imageSize(r.body) : null;
  if (!size && r.status === 206) {
    r = await get(url);
    size = r.body ? imageSize(r.body) : null;
  }
  return size;
}

// ---------- text helpers ----------

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', laquo: '«', raquo: '»', middot: '·', bull: '•', times: '×' };
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED_ENTITIES[n.toLowerCase()] ?? m);
}
function htmlToText(html) {
  const t = String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|table|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(t)
    .replace(/[​‌‍﻿]/g, '')
    .split('\n')
    .map((l) => l.replace(/[\s ]+/g, ' ').trim())
    .filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== ''))
    .join('\n')
    .trim();
}
const clean = (s) => (s == null ? null : String(s).replace(/[\s ]+/g, ' ').trim() || null);
const normKey = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const slugify = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
function isbn13(raw) {
  const d = String(raw ?? '').replace(/[^0-9]/g, '');
  if (!/^97[89]\d{10}$/.test(d)) return null;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[12]) ? d : null;
}

// ---------- catalog ----------

async function sitemap() {
  const xml = await getText(`${SOURCE}/sitemap.xml`);
  if (!xml) throw new Error('sitemap.xml not available');
  const urls = [];
  const categories = [];
  for (const m of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    const u = decodeEntities(m[1]);
    if (/\/product\/\d+-\d+\//.test(u) && !urls.includes(u)) urls.push(u);
    else if (/\/category\/\d+\//.test(u) && !categories.includes(u)) categories.push(u);
  }
  return { urls, categories };
}

/**
 * Category pages render each product card with the normal (list) price and the sale price:
 * <span class="NmPrice productOldPrice">฿350</span> ... <span class="SpePrice">฿315</span>.
 * The product page itself loads its price through /page/ (robots.txt: Disallow), so the cards are the
 * only allowed source of the list price. Returns Map(productId -> { list, sale }).
 */
async function listPrices(categoryUrls) {
  const prices = new Map();
  for (const [i, u] of categoryUrls.entries()) {
    status({ doing: 'Reading category pages', done: i + 1, total: categoryUrls.length });
    const html = await getText(u);
    if (!html) {
      warn(`category page not available: ${u}`);
      continue;
    }
    const parts = html.split(/<div class="productName"/).slice(1);
    for (const part of parts) {
      const id = part.match(/href="\/product\/(\d+)-\d+\//)?.[1];
      if (!id) continue;
      const card = part.slice(0, 3000);
      const num = (re) => {
        const m = card.match(re);
        return m ? Number(m[1].replace(/,/g, '')) : null;
      };
      const list = num(/class="NmPrice[^"]*">\s*฿\s*([\d,]+(?:\.\d+)?)/);
      const sale = num(/class="SpePrice[^"]*">\s*฿\s*([\d,]+(?:\.\d+)?)/) ?? num(/class="price[^"]*">\s*฿\s*([\d,]+(?:\.\d+)?)/);
      if (!prices.has(Number(id)) && (list || sale)) prices.set(Number(id), { list, sale });
    }
  }
  return prices;
}
function safeDecodeURI(u) {
  try {
    return decodeURI(u);
  } catch {
    return u;
  }
}

function parseProduct(html, url) {
  const pid = html.match(/id="hiddenProductID" value="(\d+)"/)?.[1];
  const skuId = html.match(/id="hiddenProductSkuID" value="(\d+)"/)?.[1];
  const h1 = html.match(/<h1 class="productName">([\s\S]*?)<\/h1>/);
  if (!pid || !h1) return null;
  const title = clean(htmlToText(h1[1]));

  let ld = null;
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const j = JSON.parse(m[1]);
      if (j['@type'] === 'Product') ld = j;
    } catch {
      // JSON-LD with raw control characters: fall back to the regexes below
      if (/"@type":\s*"Product"/.test(m[1])) {
        ld = {
          sku: m[1].match(/"sku":\s*"([^"]*)"/)?.[1],
          category: m[1].match(/"category":\s*"([^"]*)"/)?.[1],
          offers: { price: m[1].match(/"price":\s*"([^"]*)"/)?.[1] },
          image: [...m[1].matchAll(/"(https:\/\/image\.makewebeasy\.net\/[^"]+)"/g)].map((x) => x[1]),
        };
      }
    }
  }
  const categories = String(ld?.category ?? '')
    .split('/')
    .map((c) => clean(decodeEntities(c)))
    .filter(Boolean);

  // Gallery images in page order (full-size m_1920x0 links), query strings dropped.
  const images = [];
  for (const m of html.matchAll(/id="imgFullSlide\d+"[^>]*>\s*<a href="([^"]+)"/g)) {
    const u = decodeEntities(m[1]).replace(/\?v=\d+$/, '');
    if (!images.includes(u)) images.push(u);
  }
  if (!images.length) for (const u of Array.isArray(ld?.image) ? ld.image : ld?.image ? [ld.image] : []) if (!images.includes(u)) images.push(u);

  // Credit lines of the product-information block ("เขียนโดย ...", "แปลโดย ...").
  const infoStart = html.indexOf('<!-- Start Product information -->');
  const infoEnd = html.indexOf('class="productPrice"', infoStart);
  const info = infoStart >= 0 && infoEnd > infoStart ? html.slice(infoStart, infoEnd) : '';
  const creditLines = [...info.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => htmlToText(m[1])).flatMap((t) => t.split('\n')).map(clean).filter(Boolean);

  // Description tab.
  let description = null;
  const d = html.indexOf('class="tab-description');
  if (d >= 0) {
    const start = html.indexOf('>', d) + 1;
    const end = html.indexOf('</div>', start);
    description = htmlToText(html.slice(start, end)) || null;
  }

  return {
    pid: Number(pid),
    skuId: skuId ? Number(skuId) : null,
    url: decodeEntities(ld?.url ?? url),
    title,
    categories,
    sku: ld?.sku ? String(ld.sku).trim() : null,
    offerPrice: ld?.offers?.price != null ? Number(String(ld.offers.price).replace(/,/g, '')) || null : null,
    images,
    creditLines,
    description,
  };
}

// ---------- classification ----------

// Category -> genre names that already exist in our catalog (unknown labels stay in source_categories only:
// import_catalog would create a new site-wide genre for any name it does not know).
// Category names are compared by normKey (the JSON-LD writes "การเงิน การลงทุน", the URL "การเงิน-การลงทุน").
const GENRE_OF_CATEGORY = new Map([
  ['นิยายวาย', ["Boys' Love"]],
  ['นิยายรักโรแมนติก', ['Romance']],
  ['นวนิยายสืบสวน', ['Mystery']],
  ['รวมเรื่องสั้น', ['Short Stories']],
  ['วรรณกรรมทั่วไป', ['Literary Fiction']],
].map(([k, v]) => [normKey(k), v]));
const keySet = (list) => new Set(list.map(normKey));
const FICTION_CATEGORIES = keySet(['นิยายวาย', 'นิยายรักโรแมนติก', 'นวนิยายสืบสวน', 'รวมเรื่องสั้น', 'วรรณกรรมทั่วไป', 'วรรณกรรมเยาวชน', 'นิทาน', 'การ์ตูน']);
const NONFICTION_CATEGORIES = keySet(['การเงิน-การลงทุน', 'จิตวิทยาและพัฒนาตัวเอง', 'พัฒนาตนเอง', 'วิชาการ', 'สารคดีการเดินทาง', 'ความเรียงบันทึกประสบการณ์']);
const GAME_CATEGORY = normKey('เกมสืบสวน');
// Shop groupings that say nothing about the content.
const NEUTRAL_CATEGORIES = keySet(['หนังสือใหม่', 'Box Set', 'Pre-Order', 'Special Promotion']);

function classify(p) {
  if (/ตำหนิ/.test(p.title)) return { kind: 'skip', reason: 'defective-stock listing (สินค้ามีตำหนิ)' };
  const cats = p.categories;
  const fiction = cats.filter((c) => FICTION_CATEGORIES.has(normKey(c)));
  const nonfiction = cats.filter((c) => NONFICTION_CATEGORIES.has(normKey(c)));
  if (cats.some((c) => normKey(c) === GAME_CATEGORY) && !fiction.length) return { kind: 'skip', reason: 'detective puzzle / game book (เกมสืบสวน), not narrative fiction' };
  if (nonfiction.length && !fiction.length) return { kind: 'skip', reason: `non-fiction (${nonfiction.join(', ')})` };
  if (nonfiction.length && fiction.length) warn(`product ${p.pid} "${p.title}": both fiction (${fiction.join(', ')}) and non-fiction (${nonfiction.join(', ')}) categories; kept as fiction`);
  if (!fiction.length) {
    const unknown = cats.filter((c) => !NEUTRAL_CATEGORIES.has(normKey(c)) && normKey(c) !== GAME_CATEGORY);
    if (unknown.length) warn(`product ${p.pid} "${p.title}": unknown categories ${unknown.join(', ')}; kept as fiction (guess)`);
    else warn(`product ${p.pid} "${p.title}": only shop categories (${cats.join(', ') || 'none'}); kept as fiction (guess)`);
  }
  return { kind: 'book' };
}

// Edition markers in a product title -> { type, notes, stem }. Reprints and new covers are regular editions
// with a note; spray-edge copies are special; an English translation is "other".
const EDITION_MARKERS = [
  [/\(?\s*ฉบับแปลภาษาอังกฤษ\s*\)?/i, 'other', 'ฉบับแปลภาษาอังกฤษ'],
  [/\(?\s*ฉบับ\s*spray\s*edge(?:\s*\d{4})?\s*\)?|\(?\s*spray\s*edge\s*\)?/i, 'special', 'spray edge'],
  [/\(?\s*ฉบับบรรณาธิการใหม่(?:\s*\d{4})?\s*\)?/i, 'regular', 'ฉบับบรรณาธิการใหม่'],
  [/\(?\s*ฉบับ(?:ตี)?พิมพ์ใหม่(?:\s*\d{4})?\s*\)?/i, 'regular', 'ฉบับพิมพ์ใหม่'],
  [/\(?\s*พิมพ์ครั้งที่\s*\d+\s*\)?/i, 'regular', null],
  [/\(?\s*(?:พิมพ์ใหม่|ปกใหม่)\s*\)?/i, 'regular', null],
  [/\(?\s*ปกอ่อน\s*\)?/i, 'regular', 'ปกอ่อน'],
  [/\(?\s*ปกแข็ง\s*\)?/i, 'regular', 'ปกแข็ง'],
];
function editionOf(title) {
  let stem = title;
  let type = 'regular';
  const notes = [];
  for (const [re, t, note] of EDITION_MARKERS) {
    const m = stem.match(re);
    if (!m) continue;
    stem = stem.replace(re, ' ');
    if (type === 'regular' && t !== 'regular') type = t;
    notes.push(note ?? clean(m[0].replace(/[()]/g, '')));
  }
  return { type, notes: notes.length ? [...new Set(notes)].join(', ') : null, stem: clean(stem) ?? title };
}

const BOXSET_RE = /box\s*set|boxset|บ็อกซ์เซ็ต|บ๊อกซ์เซ็ต/i;
// Gallery image to use as the cover, checked by eye (0-based index into the product gallery).
const COVER_IMAGE_INDEX = { 38659: 2 };
const COVER_IMAGE_NOTE = { 38659: 'checked by eye: #1 is a landscape promo of both volumes, #2 the volume 2 cover, #3 the volume 1 cover' };
const THAI_NUM = { หนึ่ง: 1, สอง: 2, สาม: 3, สี่: 4, ห้า: 5 };

/** Series stem and volume from an edition-free title. */
function seriesAndVolume(stem) {
  let t = stem.replace(BOXSET_RE, ' ').replace(/\bset\b/i, ' ');
  let volume = null;
  // "Dear Dopamine ลุ่มหลงจงรัก 1 ภาค Dopamine": volume number before a part subtitle
  let m = t.match(/^(.*?\S)\s+(\d{1,2})\s+(ภาค\s*\S.*)$/);
  if (m) {
    volume = Number(m[2]);
    return { title: clean(m[1]), volume, subtitle: clean(m[3]) };
  }
  // "เกียร์สีขาวกับกาวน์สีฝุ่น ภาค 1"
  m = t.match(/^(.*?\S)\s+ภาค\s*(\d{1,2})\s*$/);
  if (m) return { title: clean(m[1]), volume: Number(m[2]), subtitle: null };
  // "... เล่ม 3"
  m = t.match(/^(.*?\S)\s+(?:เล่มที่|เล่ม|vol\.?)\s*(\d{1,2})\s*$/i);
  if (m) return { title: clean(m[1]), volume: Number(m[2]), subtitle: null };
  t = clean(t.replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/^[\s+\-–:|/]+|[\s+\-–:|/]+$/g, '')) ?? stem;
  return { title: t, volume, subtitle: null };
}

/** Description -> { synopsis, coverPrice, bonus, pages, binding }. */
function splitDescription(desc, title) {
  if (!desc) return { synopsis: null, coverPrice: null, bonus: [], extra: null };
  let lines = desc.split('\n');
  // The first line repeats the product name (bold header): drop it when it is the title or a title variant.
  // Also a quoted title line ("“จวบจนสิ้งแสงแดงดาว”", with the shop's typo) or "หนังสือนวนิยาย "..."".
  const tk = normKey(title).slice(0, 8);
  const first = lines[0] ?? '';
  const isHeader =
    first.length <= 90 && ((tk && normKey(first).includes(tk)) || /^["“'‘][^"“”'‘’]{2,60}["”'’]$/.test(first) || /^หนังสือ\S*\s*["“]/.test(first));
  if (lines.length > 1 && isHeader) lines = lines.slice(1);
  while (lines.length && lines[0] === '') lines = lines.slice(1);
  const text = lines.join('\n');
  const cut = text.search(/ข้อมูลหนังสือ(?:เพิ่มเติม)?|รายละเอียดหนังสือ|ขนาด\s*\d+(?:\.\d+)?\s*[*x×]\s*\d+|ราคาปก\s*\d/);
  const story = (cut >= 0 ? text.slice(0, cut) : text).trim();
  const extra = cut >= 0 ? text.slice(cut) : '';
  const cp = extra.match(/ราคาปก\s*([\d,]+(?:\.\d+)?)\s*บาท/) ?? text.match(/ราคาปก\s*([\d,]+(?:\.\d+)?)\s*บาท/);
  const bonus = [];
  for (const m of extra.matchAll(/(?:แถมฟรี|ของแถม|พิเศษ!?\s*แถม)\s*:?\s*([^\n]+)/g)) {
    for (const part of m[1].split(/\s*(?:,|และ|\+)\s*/)) {
      const b = clean(part.replace(/[()]/g, ' ').replace(/\s*ภายในเล่ม\s*$/, ''));
      if (b && b.length <= 120) bonus.push(b);
    }
  }
  return {
    synopsis: story.length >= 30 && normKey(story) !== normKey(title) ? story : null,
    coverPrice: cp ? Number(cp[1].replace(/,/g, '')) : null,
    bonus: [...new Set(bonus)],
    extra: clean(extra) || null,
  };
}

/** Leading short lines that only repeat the title or name the edition ("ฉบับปกใหม่ โดย Wonderwhale"). */
function stripHeaderLines(text, seriesTitle) {
  if (!text) return null;
  const lines = text.split('\n');
  const sk = normKey(seriesTitle);
  while (lines.length > 1) {
    const l = lines[0].trim();
    const header =
      l === '' ||
      (l.length <= 90 && /ฉบับ(?:ปกใหม่|พิมพ์ใหม่|ตีพิมพ์ใหม่|แปลภาษา\S*|บรรณาธิการใหม่|รีไรท์)|spray\s*edge/i.test(l)) ||
      (l.length <= 90 && sk.length >= 4 && normKey(l).includes(sk) && normKey(l).length <= sk.length + 30);
    if (!header) break;
    lines.shift();
  }
  const s = lines.join('\n').trim();
  return s.length >= 30 ? s : null;
}

function creditsOf(lines) {
  const out = { authors: [], illustrators: [], translators: [] };
  for (const l of lines) {
    let m;
    if ((m = l.match(/^(?:เขียนโดย|เรื่องโดย|ผู้เขียน|เขียน|โดย)\s*:?\s*(.+)$/))) {
      // "กิตติศักดิ์ คงคา ภาพ ภัทรสุดา รัตนจัง": the part after "ภาพ" is the illustrator
      const [a, ill] = m[1].split(/\s+ภาพ(?:โดย|ประกอบ(?:โดย)?)?\s+/);
      out.authors.push(...splitNames(a));
      if (ill) out.illustrators.push(...splitNames(ill));
    } else if ((m = l.match(/^(?:แปลโดย|ผู้แปล|แปล)\s*:?\s*(.+)$/))) out.translators.push(...splitNames(m[1]));
    else if ((m = l.match(/^(?:ภาพโดย|วาดโดย|ภาพประกอบโดย|ภาพประกอบ|ภาพปก)\s*:?\s*(.+)$/))) out.illustrators.push(...splitNames(m[1]));
  }
  return out;
}
// Names joined by ",", "&" or "และ" ("... ปัดมะริด และกิตติศักดิ์ คงคา"); "และคณะ" (and others) is not a name.
const splitNames = (s) =>
  s
    .replace(/\s*และคณะ\s*$/, '')
    .split(/\s*(?:,|、|\s&\s)\s*|\s+และ\s*/)
    .map(clean)
    .filter((n) => n && n.length <= 60 && n !== 'คณะ');

// ---------- main ----------

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${MAX !== Infinity ? `, max ${MAX}` : ''}`);
  status({ doing: 'Reading sitemap', done: 0, total: 0 });

  const { urls, categories: categoryUrls } = await sitemap();
  const todo = urls.slice(0, MAX === Infinity ? urls.length : MAX);
  console.log(`sitemap: ${urls.length} product URLs, ${categoryUrls.length} categories; reading ${todo.length}`);
  const prices = await listPrices(categoryUrls);
  console.log(`category pages: prices for ${prices.size} products`);
  status({ doing: 'Reading product pages', total: todo.length });

  const products = [];
  for (const [i, url] of todo.entries()) {
    const html = await getText(url);
    status({ done: i + 1 });
    if (!html) {
      warn(`product page not available: ${url}`);
      continue;
    }
    const p = parseProduct(html, url);
    if (!p) {
      warn(`no product data on ${url}`);
      continue;
    }
    status({ series: p.title });
    products.push(p);
  }

  // Classify.
  const skipped = {};
  const skip = (reason) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
  const entries = [];
  for (const p of products) {
    const c = classify(p);
    if (c.kind === 'skip') {
      skip(c.reason);
      console.log(`  skip ${p.pid} ${p.title} — ${c.reason}`);
      continue;
    }
    const isManga = p.categories.some((c) => normKey(c) === normKey('การ์ตูน')) || /มังงะ|การ์ตูน|manga|comic/i.test(p.title);
    const ed = editionOf(p.title);
    const isBox = BOXSET_RE.test(p.title);
    const emptyBoxSpecial = /box\s*เปล่า/i.test(p.title);
    let stem = ed.stem;
    if (emptyBoxSpecial) stem = stem.replace(/box\s*เปล่า|เล่มพิเศษ|\+/gi, ' ');
    const multi = stem.match(/\(?\s*เล่ม\s*(\d+)\s*(?:,|-|–|ถึง)\s*(\d+)\s*\)?/); // "(เล่ม 1, 2)": one product holding two volumes
    if (multi) stem = stem.replace(multi[0], ' ');
    if (isManga) stem = stem.replace(/\s*ฉบับ\s*มังงะ|\s*\(?\s*มังงะ\s*\)?/g, ' ');
    const sv = seriesAndVolume(clean(stem) ?? p.title);
    let seriesTitle = sv.title;
    // English edition "The Raven’s Execution (กาสักอังก์ฆาต ฉบับแปลภาษาอังกฤษ)": the Thai title is the series,
    // the English title goes into the edition notes.
    const originalTitle = null;
    let editionType = ed.type;
    let editionNotes = ed.notes;
    if (ed.type === 'other') {
      const thai = seriesTitle.match(/[฀-๿][^()]*/);
      const english = clean(seriesTitle.replace(/\(.*$/, '').replace(/[฀-๿].*$/, ''));
      if (thai) seriesTitle = clean(thai[0]);
      if (english) editionNotes = `${editionNotes} (${english})`;
    }
    // Reprint / new-cover markers written only in the description ("ฉบับปกใหม่ โดย Wonderwhale").
    const descHead = (p.description ?? '').slice(0, 200);
    const descEd = descHead.match(/ฉบับ(?:ปกใหม่|พิมพ์ใหม่|ตีพิมพ์ใหม่|รีไรท์)/);
    if (descEd && !(editionNotes ?? '').includes(descEd[0].replace(/^ฉบับ/, ''))) editionNotes = [editionNotes, descEd[0]].filter(Boolean).join(', ');
    let volume = sv.volume;
    if (isBox) {
      editionType = 'boxset';
      volume = null;
    } else if (multi) {
      editionType = 'boxset';
      editionNotes = [editionNotes, `เล่ม ${multi[1]}-${multi[2]} (ชุด)`].filter(Boolean).join(', ');
      volume = null;
      warn(`product ${p.pid} "${p.title}": one product holds volumes ${multi[1]}-${multi[2]}; kept as one set (edition boxset), not split`);
    } else if (emptyBoxSpecial) {
      editionType = 'special';
      editionNotes = [editionNotes, 'box เปล่า + เล่มพิเศษ'].filter(Boolean).join(', ');
      volume = null;
    }
    entries.push({ p, isManga, seriesTitle, originalTitle, volume, editionType, editionNotes, isBox });
  }

  // Box sets whose volumes are all listed on their own repackage them: skipped (coordinator rule).
  const singlesBySeries = new Map();
  for (const e of entries) if (!e.isBox) singlesBySeries.set(normKey(e.seriesTitle), (singlesBySeries.get(normKey(e.seriesTitle)) ?? 0) + 1);
  const kept = [];
  for (const e of entries) {
    if (e.isBox && (singlesBySeries.get(normKey(e.seriesTitle)) ?? 0) > 0) {
      skip('box set repackaging volumes already listed');
      console.log(`  skip ${e.p.pid} ${e.p.title} — box set of listed volumes`);
      continue;
    }
    kept.push(e);
  }

  // Build series.
  status({ doing: 'Checking covers', done: 0, total: kept.length });
  const seriesMap = new Map();
  let coverChecked = 0;
  const salePriceOnly = [];
  for (const [i, e] of kept.entries()) {
    const { p } = e;
    status({ series: e.seriesTitle, done: i + 1 });
    const type = e.isManga ? 'manga' : 'novel';

    // Cover: the first portrait gallery image of at least 300 px. Square / landscape images are promo
    // banners or photos of the book and are never used.
    let cover = null;
    const pick = COVER_IMAGE_INDEX[p.pid];
    const images = pick != null && p.images[pick] ? [p.images[pick], ...p.images.filter((_, n) => n !== pick)] : p.images;
    if (pick != null) warn(`product ${p.pid}: cover is gallery image #${pick + 1} (${COVER_IMAGE_NOTE[p.pid]})`);
    for (const [n, img] of images.entries()) {
      const size = await imageInfo(img);
      coverChecked++;
      if (!size) {
        warn(`product ${p.pid}: image size unknown for ${img}`);
        continue;
      }
      if (size.height >= size.width * 1.2 && size.width >= MIN_COVER_WIDTH) {
        cover = img;
        if (n > 0) warn(`product ${p.pid}: first gallery image is not a portrait cover; used image #${n + 1} (${size.width}x${size.height})`);
        break;
      }
      if (size.height >= size.width * 1.2) warn(`product ${p.pid}: cover candidate only ${size.width}px wide; not used`);
      if (n === 0 && p.images.length === 1) break;
      if (n >= 2) break; // later gallery images are sample pages / extras
    }
    if (!cover) warn(`product ${p.pid} "${p.title}": no flat portrait cover >= ${MIN_COVER_WIDTH}px in the gallery; cover_url left null`);

    const desc = splitDescription(p.description, p.title);
    const credits = creditsOf(p.creditLines);
    if (!credits.authors.length) warn(`product ${p.pid} "${p.title}": no author line`);
    const isbn = isbn13(p.sku);
    if (p.sku && !isbn) warn(`product ${p.pid}: sku "${p.sku}" is not a valid ISBN-13; isbn left null`);
    const card = prices.get(p.pid);
    let price = desc.coverPrice ?? card?.list ?? null;
    if (price == null) {
      price = card?.sale ?? p.offerPrice ?? null;
      if (price != null) salePriceOnly.push(p.pid);
    }
    if (desc.coverPrice && card?.list && desc.coverPrice !== card.list) warn(`product ${p.pid}: cover price ${desc.coverPrice} in the description but list price ${card.list} on the category page; kept ${desc.coverPrice}`);

    const book = {
      ref: `${KEY}:${p.pid}${e.volume != null ? `:${e.volume}` : ''}`,
      title: p.title,
      volume_number: e.volume,
      item_type: type,
      edition_type: e.editionType,
      edition_notes: e.editionNotes,
      cover_url: cover ? encodeURI(safeDecodeURI(cover)) : null,
      synopsis: stripHeaderLines(desc.synopsis, e.seriesTitle),
      price,
      currency: 'THB',
      isbn,
      product_url: encodeURI(safeDecodeURI(p.url)),
      publication_date: null,
      authors: credits.authors,
      illustrators: credits.illustrators,
      translators: credits.translators,
      bonus_items: desc.bonus,
    };
    const key = `${type}|${normKey(e.seriesTitle)}`;
    if (!seriesMap.has(key)) {
      seriesMap.set(key, {
        ref: '',
        title: e.seriesTitle,
        original_title: e.originalTitle,
        series_type: type,
        genres: [],
        source_categories: [],
        books: [],
        merchandise: [],
      });
    }
    const s = seriesMap.get(key);
    s.books.push(book);
    for (const c of p.categories) {
      if (!s.source_categories.includes(c)) s.source_categories.push(c);
      for (const g of GENRE_OF_CATEGORY.get(normKey(c)) ?? []) if (!s.genres.includes(g)) s.genres.push(g);
    }
  }

  const seriesList = [...seriesMap.values()];
  // A novel and a manga with the same title: the novel gets "(นิยาย)" as in the other scrapers.
  const byTitle = new Map();
  for (const s of seriesList) byTitle.set(normKey(s.title), [...(byTitle.get(normKey(s.title)) ?? []), s]);
  for (const group of byTitle.values()) {
    if (group.length > 1 && group.some((s) => s.series_type === 'manga')) for (const s of group) if (s.series_type === 'novel') s.title = `${s.title} (นิยาย)`;
  }
  const usedRefs = new Set();
  for (const s of seriesList) {
    let ref = `${KEY}:series:${slugify(s.title) || 'untitled'}`;
    if (usedRefs.has(ref)) ref = `${ref}-${s.series_type}`;
    usedRefs.add(ref);
    s.ref = ref;
    s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
    const vols = s.books.filter((b) => b.edition_type === 'regular' && b.volume_number != null).map((b) => b.volume_number);
    if (new Set(vols).size !== vols.length) warn(`series "${s.title}": several regular books share a volume number (reprints / new covers; see edition_notes)`);
    // A reprint / new cover / spray-edge copy of a single-volume book has the first edition's author. The shop
    // writes "เขียนโดย กิตติศักดิ์ คงคา" on some re-listings of other authors' books (e.g. คิมหันต์สุดท้าย... by
    // นายพินต้า), so a later edition whose credit differs takes the first edition's credit.
    const first = s.books.find((b) => b.volume_number == null && b.authors.length);
    for (const b of s.books) {
      if (b === first || !first || b.volume_number != null || b.edition_type === 'boxset') continue;
      if (b.authors.join('|') !== first.authors.join('|')) {
        warn(`${b.ref} "${b.title}": shop credit "${b.authors.join(', ') || '(none)'}" differs from the first edition ${first.ref} ("${first.authors.join(', ')}"); used the first edition's author (guess)`);
        b.authors = [...first.authors];
        if (!b.illustrators.length) b.illustrators = [...first.illustrators];
      }
    }
  }
  seriesList.sort((a, b) => a.ref.localeCompare(b.ref));

  if (salePriceOnly.length) warn(`${salePriceOnly.length} product(s) without a cover / list price: price is the shop's sale price (may be discounted): ${salePriceOnly.join(', ')}`);
  const all = seriesList.flatMap((s) => s.books);
  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: SOURCE,
    generated_at: new Date().toISOString(),
    summary: {
      series: seriesList.length,
      books: all.length,
      merchandise: 0,
      with_cover: all.filter((b) => b.cover_url).length,
      with_isbn: all.filter((b) => b.isbn).length,
      with_synopsis: all.filter((b) => b.synopsis).length,
      series_with_genres: seriesList.filter((s) => s.genres.length).length,
      with_authors: all.filter((b) => b.authors.length).length,
      products_read: products.length,
      products_in_sitemap: urls.length,
      images_checked: coverChecked,
      skipped,
      notes: [
        'price = the cover price ("ราคาปก") in the description, else the list (crossed-out) price on the category page, else the sale price (listed in a warning)',
        'genres mapped from shop categories to existing genre names; every shop category is kept in series.source_categories',
        'reprints / new covers / editor’s editions are regular books with edition_notes; spray-edge copies are special; the English translation is edition_type other',
      ],
    },
    warnings,
    series: seriesList,
  };
  if (MAX !== Infinity) {
    out.summary.partial = `--max ${MAX}: only the first ${todo.length} of ${urls.length} products`;
  }
  status({ doing: 'Writing data file', series: null });
  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  const tmp = OUT_FILE.replace(/\.json$/, '.tmp');
  await fs.writeFile(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, OUT_FILE);
  console.log(`Wrote ${OUT_FILE}`);
  console.log(`series ${seriesList.length}, books ${all.length}, covers ${out.summary.with_cover}, synopsis ${out.summary.with_synopsis}, isbn ${out.summary.with_isbn}, skipped ${JSON.stringify(skipped)}, warnings ${warnings.length}`);
  console.log(`Runtime ${((Date.now() - started) / 1000).toFixed(0)}s`);
  st.state = 'done';
  writeStatus();
  if (heartbeat) clearInterval(heartbeat);
}

main().catch((err) => {
  console.error(err);
  st.state = 'blocked';
  writeStatus();
  process.exit(1);
});
