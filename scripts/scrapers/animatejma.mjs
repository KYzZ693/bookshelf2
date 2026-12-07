#!/usr/bin/env node
// animate JMA (บริษัท อะนิเมท เจเอ็มเอ จำกัด) catalog scraper: its own Thai editions only.
//
// Usage:
//   node scripts/scrapers/animatejma.mjs                 crawl (cache first) and write scripts/data/animatejma.json
//   node scripts/scrapers/animatejma.mjs --offline       rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/animatejma.mjs --max 20        stop after 20 product pages per source (quick test)
//   node scripts/scrapers/animatejma.mjs --status AGENT  write progress to .pipeline/agents/AGENT.json
//   node scripts/scrapers/animatejma.mjs --progress FILE write the same progress object to FILE instead
//
// Sources (robots.txt of both hosts allow everything; 1 request / 3.5 s per host):
//   1. animatebkk-online.com, animate's own shop: the public JSON listing behind /products
//      (?filter-categories=<cat>&action-type=api&page=N) gives name, SKU (= ISBN, sometimes joined with an
//      animate bonus barcode), list price, image; the product page adds the tag names (romaji original title).
//      The shop is a retailer: its Thai Comic category also sells other publishers' books. A shop row is kept
//      only when its ISBN publisher prefix is one of animate JMA's own blocks (JMA_ISBN_PREFIXES below; each
//      block was tied to animate JMA through a title that BOOK☆WALKER lists under publisher "animate JMA").
//   2. bookwalker.in.th/publishers/3344/ (BOOK☆WALKER Thailand, publisher "animate JMA"): publisher-filtered
//      e-book list; each product page has Product JSON-LD (synopsis, author, release date, cover) and the
//      genre labels. Used for synopsis / author / date / cover of the same volumes, and for volumes the shop
//      no longer lists. Its "(animate Limited Booklet)" rows are e-book-only bundles and are skipped.
//
// No Cloudflare bypass, no login: a 403 / 429 / challenge page stops all requests to that host and writes
// a question file.

import { createHash } from 'node:crypto';
import { promises as fs, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'animatejma';
const PUBLISHER = 'animate JMA';
const SOURCE = 'https://animatebkk-online.com';
const BW = 'https://bookwalker.in.th';
const BW_PUBLISHER_ID = 3344;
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

async function getJson(url) {
  const t = await getText(url);
  if (t == null) return null;
  try {
    return JSON.parse(t);
  } catch {
    warn(`not JSON: ${url}`);
    return null;
  }
}

// ---------- animate JMA's ISBN blocks ----------

// Thai ISBN publisher prefixes (978-616-xxxxx, 10-ISBN blocks) that belong to animate JMA. Each one holds at
// least one title that BOOK☆WALKER lists under publisher "animate JMA", so every ISBN of the block is theirs:
//   93712  ทาชิโระคุง นายนี่มัน... 1-3          (BOOK☆WALKER: animate JMA)
//   94340  Dear My Killer Tune                  (BOOK☆WALKER: animate JMA)  + ราเม็งอากาเนโกะ 1-4
//   94576  ราเม็งอากาเนโกะ 5-10                   (same series as a 94340 title)
//   94954  อยากรอดตายก็ไม่วายต้องปั้นวีรบุรุษ 1    (BOOK☆WALKER: animate JMA)  + ซาโซริกับโอโตเมะ 1
//   95122  ซาโซริกับโอโตเมะ 2, ราเม็งอากาเนโกะ 11-12, หวังว่าคงไม่ใช่รัก (same block as two JMA series)
//   95331  อยากรอดตายก็ไม่วายต้องปั้นวีรบุรุษ 2    (BOOK☆WALKER: animate JMA)
// A shop row whose title matches a BOOK☆WALKER animate JMA series is also kept, and a new prefix is reported.
const JMA_ISBN_PREFIXES = new Set(['97861693712', '97861694340', '97861694576', '97861694954', '97861695122', '97861695331']);
const SHOP_CATEGORIES = ['thai-comic', 'thai-illustration-book'];

// BOOK☆WALKER genre labels -> genre names that exist in our catalog. Other labels stay in source_categories.
const GENRE_MAP = new Map(
  [
    ['Boy Love / Yaoi', ["Boys' Love"]],
    ['BL', ["Boys' Love"]],
    ['Girl Love / Yuri', ['Yuri']],
    ['ยูริ', ['Yuri']],
    ['โรแมนติก', ['Romance']],
    ['โรแมนซ์', ['Romance']],
    ['คอมเมดี้', ['Comedy']],
    ['ตลก', ['Comedy']],
    ['ดราม่า', ['Drama']],
    ['แฟนตาซี', ['Fantasy']],
    ['แอ็กชัน', ['Action']],
    ['แอคชั่น', ['Action']],
    ['สยองขวัญ', ['Horror']],
    ['ลึกลับ', ['Mystery']],
    ['สืบสวน', ['Mystery']],
    ['ชีวิตประจำวัน', ['Slice of Life']],
    ['อาหาร', ['Food']],
    ['โรงเรียน', ['School']],
    ['กีฬา', ['Sport']],
    ['ไซไฟ', ['Science Fiction']],
    ['ต่างโลก', ['Isekai']],
    ['รอม-คอม', ['Romantic Comedy']],
    ['ไอดอล', ['Idol']],
  ].map(([k, v]) => [normKey(k), v]),
);
const GENERIC_TAGS = new Set(['bl', 'thai book', 'libre', 'animate limited', 'animate limited set', 'special set', 'thai comic', 'book/comic', 'pre-order', 'yaoi', 'gl', 'yuri'].map((s) => s.toLowerCase()));

// ---------- source 1: the animate shop ----------

const listingUrl = (cat, page) =>
  `${SOURCE}/products?s=&filter-categories=${cat}&filter-tags=all&filter-price-start=0&filter-price-end=30000&filter-price-set=0&sort-type=1&action-type=api&page=${page}`;

async function shopListing() {
  const rows = new Map();
  for (const cat of SHOP_CATEGORIES) {
    let page = 1;
    let pages = 1;
    do {
      status({ doing: 'Reading shop listing', series: `${cat} page ${page}` });
      const j = await getJson(listingUrl(cat, page));
      if (!j || j.status !== true || !Array.isArray(j.products)) {
        warn(`shop listing ${cat} page ${page}: no product list`);
        break;
      }
      pages = Number(j.all_pages) || 1;
      for (const p of j.products) if (!rows.has(p.id)) rows.set(p.id, { ...p, _category: cat });
      page++;
    } while (page <= pages && page <= 50);
  }
  return [...rows.values()];
}

/** ISBN-13 candidates in a SKU such as "9786169457695-2600000017565" or "9786169434047, 2600000016544". */
function isbnsOfSku(sku) {
  return [...String(sku ?? '').replace(/\s+/g, '').matchAll(/(?<!\d)97[89]\d{10}(?!\d)/g)].map((m) => isbn13(m[0])).filter(Boolean);
}

/** Tag names of a shop product page (the romaji original title is one of them). */
async function shopTags(slug) {
  const url = `${SOURCE}/product/${encodeURIComponent(slug).replace(/%2F/g, '/')}`;
  const html = await getText(url);
  if (!html) return { url, tags: [], ok: false };
  const box = html.match(/<div class="spec__tags">([\s\S]*?)<\/div>\s*<\/div>/);
  const tags = box ? [...box[1].matchAll(/<span class="item">([\s\S]*?)<\/span>/g)].map((m) => clean(decodeEntities(m[1]))).filter(Boolean) : [];
  return { url, tags, ok: true };
}

// ---------- source 2: BOOK☆WALKER publisher page ----------

async function bookwalkerList() {
  const out = new Map();
  for (let page = 1; page <= 20; page++) {
    status({ doing: 'Reading BOOK☆WALKER list', series: `page ${page}` });
    const url = `${BW}/publishers/${BW_PUBLISHER_ID}/?order=release_date${page > 1 ? `&page=${page}` : ''}`;
    const html = await getText(url);
    if (!html) {
      warn(`BOOK☆WALKER list page ${page} not available`);
      break;
    }
    let added = 0;
    for (const m of html.matchAll(/href="\/product\/([0-9a-f-]{36})"><img alt="([^"]+)"/g)) {
      if (!out.has(m[1])) {
        out.set(m[1], { uuid: m[1], title: clean(decodeEntities(m[2])) });
        added++;
      }
    }
    const range = html.match(/(\d+)-(\d+)\s*จาก\s*(\d+)/);
    if (!added || !range || Number(range[2]) >= Number(range[3])) break;
  }
  return [...out.values()];
}

async function bookwalkerProduct(uuid) {
  const url = `${BW}/product/${uuid}/`;
  const html = await getText(url);
  if (!html) return null;
  let ld = null;
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const j = JSON.parse(m[1]);
      const types = [].concat(j['@type'] ?? []);
      if (types.includes('Product') || types.includes('Book')) ld = j;
    } catch {
      // ignore
    }
  }
  if (!ld) return null;
  const spec = (label) => {
    const i = html.indexOf(`>${label}</h3>`);
    if (i < 0) return [];
    const end = html.indexOf('</div>', i);
    return [...html.slice(i, end).matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => clean(htmlToText(m[1]))).filter(Boolean);
  };
  const authors = [].concat(ld.author ?? []).map((a) => clean(a?.name ?? a)).filter(Boolean);
  return {
    uuid,
    url,
    name: clean(ld.name),
    description: ld.description ? String(ld.description).replace(/\r\n?/g, '\n').trim() : null,
    date: /^\d{4}-\d{2}-\d{2}$/.test(ld.datePublished ?? '') ? ld.datePublished : null,
    publisher: clean(ld.publisher?.name ?? ''),
    authors: authors.length ? authors : spec('นักเขียน'),
    series: spec('ซีรีส์')[0] ?? null,
    genres: spec('ประเภท'),
    image: [].concat(ld.image ?? [])[0] ?? null,
    pages: Number(ld.numberOfPages) || null,
    price: Number(ld.offers?.price) || null,
  };
}

// ---------- titles ----------

const VOL_RE = /(?:เล่มที่|เล่ม|vol\.?)\s*0*(\d{1,3})\b/i;

/** Shop / BOOK☆WALKER product name -> { stem, volume, edition, notes, bonus }. */
function parseName(raw) {
  let t = ` ${raw} `;
  const notes = [];
  const bonus = [];
  let edition = 'regular';
  t = t.replace(/\*\s*Libre\s*\*/gi, ' ');
  t = t.replace(/\((?:การ์ตูน|นิยาย)[^)]*\)/g, ' ');
  if (/animate\s*Limited\s*Booklet/i.test(t)) {
    edition = 'limited';
    notes.push('animate Limited Booklet');
    t = t.replace(/\(?\s*animate\s*Limited\s*Booklet\s*\)?/gi, ' ');
  }
  if (/animate\s*Limited\s*Set/i.test(t)) {
    edition = 'limited';
    notes.push('animate Limited Set');
    t = t.replace(/\(?\s*animate\s*Limited\s*Set\s*\)?/gi, ' ');
  }
  const special = t.match(/[[(]\s*(special\s*(?:set|edition))\s*[\])]/i);
  if (special) {
    edition = edition === 'regular' ? 'special' : edition;
    notes.push(special[1].replace(/\s+/g, ' '));
    t = t.replace(special[0], ' ');
  }
  if (/limited\s*edition|box\s*set/i.test(t)) {
    edition = /box\s*set/i.test(t) ? 'boxset' : 'limited';
    notes.push(clean(t.match(/limited\s*edition(?:\s*box\s*set)?|box\s*set/i)[0]));
    t = t.replace(/limited\s*edition|box\s*set/gi, ' ');
  }
  const bonusM = t.match(/\+\s*(ของแถมเฉพาะอะนิเมท|Bonus\s*\[[^\]]*\]|Bonus[^()]*)/i);
  if (bonusM) {
    bonus.push(clean(bonusM[1].replace(/^Bonus\s*\[([^\]]*)\]/i, 'Bonus $1')));
    t = t.replace(bonusM[0], ' ');
  }
  const withBonus = t.match(/\(พร้อมของแถม([^)]*)\)/);
  if (withBonus) {
    bonus.push(clean(`ของแถม${withBonus[1]}`).replace(/^ของแถมเป็น/, ''));
    t = t.replace(withBonus[0], ' ');
  }
  t = t.replace(/\((?:Lot\.?\s*)?ไม่มีของแถม\)/gi, ' ').replace(/\(\s*จบ\s*\)/g, ' ').replace(/\(ระบุเล่มได้\)/g, ' ');
  let volume = null;
  const v = t.match(VOL_RE);
  if (v) {
    volume = Number(v[1]);
    t = t.replace(v[0], ' ');
  } else {
    const tail = t.match(/\s0*(\d{1,3})\s*$/);
    if (tail) {
      volume = Number(tail[1]);
      t = t.replace(/\s0*\d{1,3}\s*$/, ' ');
    }
  }
  // "Dear My Killer Tune / เดียร์ มาย คิลเลอร์ จูน": keep the first (official) title
  let stem = clean(t.replace(/\s+\/\s+.*$/, '').replace(/^[\s\-–:|/+]+|[\s\-–:|/+]+$/g, '')) ?? clean(raw);
  return { stem, volume, edition, notes: notes.length ? notes.join(', ') : null, bonus };
}

function cleanSynopsis(text) {
  if (!text) return null;
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => !/^©|originally published|translation rights|all rights reserved/i.test(l));
  const s = lines.join('\n').trim();
  return s.length >= 30 ? s : null;
}

// ---------- main ----------

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${MAX !== Infinity ? `, max ${MAX}` : ''}`);
  const skipped = {};
  const skip = (reason, n = 1) => (skipped[reason] = (skipped[reason] ?? 0) + n);

  // --- BOOK☆WALKER (publisher-filtered) ---
  const bwList = await bookwalkerList();
  console.log(`BOOK☆WALKER: ${bwList.length} e-books under animate JMA`);
  const bwItems = [];
  for (const [i, it] of bwList.slice(0, MAX === Infinity ? bwList.length : MAX).entries()) {
    status({ doing: 'Reading BOOK☆WALKER pages', series: it.title, done: i + 1, total: bwList.length });
    const d = await bookwalkerProduct(it.uuid);
    if (!d) {
      warn(`BOOK☆WALKER product ${it.uuid} (${it.title}) not readable`);
      continue;
    }
    if (d.publisher && normKey(d.publisher) !== normKey('animate JMA')) {
      warn(`BOOK☆WALKER product ${it.uuid} names publisher "${d.publisher}"; skipped`);
      skip('BOOK☆WALKER row of another publisher');
      continue;
    }
    bwItems.push({ ...d, parsed: parseName(d.name ?? it.title) });
  }
  const bwSeriesKeys = new Map(); // normKey(series) -> BOOK☆WALKER series title
  for (const d of bwItems) {
    const title = d.series ?? d.parsed.stem;
    bwSeriesKeys.set(normKey(title), title);
    bwSeriesKeys.set(normKey(d.parsed.stem), title);
  }
  const bwSeriesOf = (stem) => {
    const k = normKey(stem);
    if (bwSeriesKeys.has(k)) return bwSeriesKeys.get(k);
    for (const [bk, title] of bwSeriesKeys) if (bk.length >= 6 && (k.startsWith(bk) || bk.startsWith(k))) return title;
    return null;
  };

  // --- shop ---
  const shopRows = await shopListing();
  console.log(`shop: ${shopRows.length} products in ${SHOP_CATEGORIES.join(', ')}`);
  const shopItems = [];
  const otherPublishers = [];
  const rows = shopRows.map((r) => {
    const isbn = isbnsOfSku(r.sku)[0] ?? null;
    const parsed = parseName(r.name);
    return { r, isbn, parsed, prefixOk: Boolean(isbn && JMA_ISBN_PREFIXES.has(isbn.slice(0, 11))), bwSeries: bwSeriesOf(parsed.stem) };
  });
  // Series animate JMA publishes: BOOK☆WALKER's, plus every shop row inside its ISBN blocks.
  const jmaStems = new Set(rows.filter((x) => x.prefixOk).map((x) => normKey(x.parsed.stem)));
  for (const x of rows) {
    const { r, isbn, prefixOk, bwSeries } = x;
    const shopSeries = jmaStems.has(normKey(x.parsed.stem));
    if (!prefixOk && !bwSeries && !(shopSeries && !isbn)) {
      otherPublishers.push(`${r.name} [${r.sku ?? 'no SKU'}]`);
      skip('shop row of another publisher (ISBN outside animate JMA blocks)');
      continue;
    }
    if (!prefixOk && isbn) warn(`shop ${r.id} "${r.name}": ISBN ${isbn} is outside the known animate JMA blocks but the title matches BOOK☆WALKER series "${bwSeries}"; kept (new block ${isbn.slice(3, 11)}?)`);
    if (!prefixOk && !isbn) warn(`shop ${r.id} "${r.name}": SKU "${r.sku}" is not an ISBN; kept because the series is animate JMA's (${bwSeries ? 'BOOK☆WALKER' : 'ISBN block of its other volumes'})`);
    shopItems.push(x);
  }
  if (otherPublishers.length) warn(`${otherPublishers.length} shop rows left out as other publishers' books: ${otherPublishers.join(' | ')}`);

  // Shop pages: tag names (romaji original title).
  const todoShop = shopItems.slice(0, MAX === Infinity ? shopItems.length : MAX);
  for (const [i, it] of todoShop.entries()) {
    status({ doing: 'Reading shop product pages', series: it.parsed.stem, done: i + 1, total: todoShop.length });
    const t = await shopTags(it.r.slug);
    it.tags = t.tags;
    it.url = t.url;
    if (!t.ok) warn(`shop ${it.r.id}: product page not readable (${t.url})`);
  }

  // --- merge into series / books ---
  const seriesMap = new Map();
  const seriesFor = (title) => {
    const k = normKey(title);
    if (!seriesMap.has(k)) seriesMap.set(k, { ref: '', title, original_title: null, series_type: 'manga', genres: [], source_categories: [], books: [], merchandise: [] });
    return seriesMap.get(k);
  };
  const addGenres = (s, labels) => {
    for (const l of labels) {
      if (!s.source_categories.includes(l)) s.source_categories.push(l);
      for (const g of GENRE_MAP.get(normKey(l)) ?? []) if (!s.genres.includes(g)) s.genres.push(g);
    }
  };

  // Shop rows first (print books with ISBN and price).
  const regularByVol = new Map(); // seriesKey|vol -> book
  const shopVolumeless = [];
  for (const it of shopItems) {
    const { r, parsed } = it;
    const s = seriesFor(it.bwSeries ?? parsed.stem);
    const tags = it.tags ?? [];
    for (const t of tags) {
      if (GENERIC_TAGS.has(t.toLowerCase()) || /[฀-๿]/.test(t) || !/^[A-Za-z0-9][A-Za-z0-9 .,'’:!?~-]+$/.test(t) || t.split(' ').length < 2) continue;
      if (!s.original_title) {
        s.original_title = t.replace(/\s+series$/i, '');
        warn(`series "${s.title}": original_title "${s.original_title}" taken from a shop tag (romaji; guess)`);
      }
    }
    if (tags.some((t) => /^BL$/i.test(t)) || /การ์ตูน\s*BL/i.test(r.name)) addGenres(s, ['BL']);
    const book = {
      ref: '',
      title: clean(r.name.replace(/\*\s*Libre\s*\*/gi, ' ')),
      volume_number: parsed.volume,
      item_type: 'manga',
      edition_type: parsed.edition,
      edition_notes: parsed.notes,
      cover_url: null,
      synopsis: null,
      price: Number(r.price) || null,
      currency: 'THB',
      isbn: it.isbn,
      product_url: encodeURI(safeDecodeURI(it.url ?? `${SOURCE}/product/${r.slug}`)),
      publication_date: null,
      authors: [],
      illustrators: [],
      translators: [],
      bonus_items: parsed.bonus,
      _shopId: r.id,
      _image: r.thumb_file || null,
      _gallery: (() => {
        try {
          const g = JSON.parse(r.gallery_file ?? '[]');
          return (Array.isArray(g) ? g : []).map((x) => (typeof x === 'string' ? x : x?.url ?? x?.file ?? x?.src ?? x?.path ?? null)).filter((x) => typeof x === 'string' && /^https?:\/\//.test(x));
        } catch {
          return [];
        }
      })(),
      _series: s,
    };
    s.books.push(book);
    if (parsed.edition === 'regular') {
      if (parsed.volume == null) shopVolumeless.push(book);
      else regularByVol.set(`${normKey(s.title)}|${parsed.volume}`, book);
    }
  }

  // BOOK☆WALKER rows: fill synopsis / author / date / cover of the matching print volume, else add the volume.
  const bwBySeries = new Map();
  for (const d of bwItems) {
    if (d.parsed.notes && /Booklet/i.test(d.parsed.notes)) {
      skip('BOOK☆WALKER "animate Limited Booklet" e-book bundle');
      continue;
    }
    const title = d.series ?? d.parsed.stem;
    const s = seriesFor(title);
    addGenres(s, d.genres);
    const vol = d.parsed.volume;
    bwBySeries.set(normKey(s.title), [...(bwBySeries.get(normKey(s.title)) ?? []), d]);
    let book = vol != null ? regularByVol.get(`${normKey(s.title)}|${vol}`) : null;
    if (!book) {
      // a shop row without a volume number in its name: the first BOOK☆WALKER volume of the same series
      const cand = shopVolumeless.find((b) => b._series === s && b.volume_number == null);
      if (cand && (vol === 1 || vol == null)) {
        book = cand;
        if (vol != null) {
          book.volume_number = vol;
          warn(`shop ${book._shopId} "${book.title}": no volume in the shop name; set to ${vol} from BOOK☆WALKER "${d.name}" (guess: the earliest volume)`);
        }
      }
    }
    if (book) {
      book.synopsis = book.synopsis ?? cleanSynopsis(d.description);
      if (!book.authors.length) book.authors = d.authors;
      book._bwImage = d.image;
      book._bwUrl = d.url;
      continue;
    }
    s.books.push({
      ref: '',
      title: d.name,
      volume_number: vol,
      item_type: 'manga',
      edition_type: 'regular',
      edition_notes: null,
      cover_url: null,
      synopsis: cleanSynopsis(d.description),
      price: null,
      currency: 'THB',
      isbn: null,
      product_url: d.url,
      publication_date: null,
      authors: d.authors,
      illustrators: [],
      translators: [],
      bonus_items: [],
      _bw: d.uuid,
      _bwImage: d.image,
      _series: s,
    });
  }
  // Synopsis / author of a limited or special set: the regular book of the same volume.
  for (const s of seriesMap.values()) {
    for (const b of s.books) {
      if (b.edition_type === 'regular' || b.volume_number == null) continue;
      const reg = s.books.find((x) => x.edition_type === 'regular' && x.volume_number === b.volume_number);
      if (reg) {
        b.synopsis = b.synopsis ?? reg.synopsis;
        if (!b.authors.length) b.authors = reg.authors;
      }
    }
  }

  // --- titles: "<series> เล่ม N (edition notes)"; the shop names carry shop notes ("Lot. ไม่มีของแถม", "+ ของแถม...") ---
  for (const s of seriesMap.values()) {
    for (const b of s.books) {
      b.title = [s.title, b.volume_number != null ? `เล่ม ${b.volume_number}` : null, b.edition_notes ? `(${b.edition_notes})` : null].filter(Boolean).join(' ');
    }
  }

  // --- covers ---
  const allBooks = [...seriesMap.values()].flatMap((s) => s.books);
  let checked = 0;
  for (const [i, b] of allBooks.entries()) {
    status({ doing: 'Checking covers', series: b._series.title, done: i + 1, total: allBooks.length });
    // BOOK☆WALKER's cover is the flat e-book cover; the shop photo can show bonus items. The shop image is
    // used for a limited / special set (its own packaging) and when BOOK☆WALKER has no cover.
    const candidates = b.edition_type === 'regular' ? [b._bwImage, b._image, ...(b._gallery ?? [])] : [b._image, ...(b._gallery ?? [])];
    for (const c of candidates.filter(Boolean)) {
      const url = encodeURI(safeDecodeURI(c));
      const size = await imageInfo(url);
      checked++;
      if (!size) {
        warn(`${b.title}: image size unknown (${url})`);
        continue;
      }
      if (size.width < MIN_COVER_WIDTH) {
        warn(`${b.title}: cover candidate only ${size.width}px wide (${url}); not used`);
        continue;
      }
      if (size.height < size.width * 1.2) {
        warn(`${b.title}: image ${size.width}x${size.height} is not a portrait cover (photo / promo); not used`);
        continue;
      }
      b.cover_url = url;
      break;
    }
    if (!b.cover_url) warn(`${b.title}: no flat cover >= ${MIN_COVER_WIDTH}px; cover_url left null`);
  }

  // --- refs, sort, clean ---
  const seriesList = [...seriesMap.values()].filter((s) => s.books.length);
  const usedRefs = new Set();
  for (const s of seriesList) {
    s.ref = `${KEY}:series:${slugify(s.title) || 'untitled'}`;
    if (usedRefs.has(s.ref)) s.ref += '-2';
    usedRefs.add(s.ref);
    for (const b of s.books) {
      const base = b._shopId != null ? `${KEY}:${b._shopId}` : `${KEY}:bw-${b._bw}`;
      b.ref = b.volume_number != null && b.edition_type === 'regular' ? `${base}:${b.volume_number}` : base;
      if (!b.synopsis && b.edition_type === 'regular') warn(`${b.title}: no synopsis (the shop has none; BOOK☆WALKER does not list this volume)`);
      if (b._shopId == null) warn(`${b.title}: known only from BOOK☆WALKER (e-book listing; the shop no longer lists it): print ISBN and price unknown`);
      for (const k of Object.keys(b)) if (k.startsWith('_')) delete b[k];
    }
    s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.edition_type.localeCompare(b.edition_type) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  }
  seriesList.sort((a, b) => a.ref.localeCompare(b.ref));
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
      shop_rows: shopRows.length,
      shop_rows_kept: shopItems.length,
      bookwalker_rows: bwList.length,
      images_checked: checked,
      skipped,
      notes: [
        'books = print editions from the animate shop (ISBN, list price) merged with BOOK☆WALKER (publisher animate JMA) by series + volume',
        'synopsis and authors come from BOOK☆WALKER; publication_date is left null: BOOK☆WALKER dates are e-book upload dates (many rows share one day), the shop has no print date',
        'book titles are rebuilt as "<series> เล่ม N (edition notes)"; the raw shop names carry shop notes',
        'cover = BOOK☆WALKER flat cover for regular volumes, the shop image for limited / special sets',
        'genres mapped from BOOK☆WALKER labels / the shop BL tag; all source labels are in series.source_categories',
      ],
    },
    warnings,
    series: seriesList,
  };
  if (MAX !== Infinity) out.summary.partial = `--max ${MAX}: first ${MAX} product pages per source only`;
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

function safeDecodeURI(u) {
  try {
    return decodeURI(u);
  } catch {
    return u;
  }
}

main().catch((err) => {
  console.error(err);
  st.state = 'blocked';
  writeStatus();
  process.exit(1);
});
