#!/usr/bin/env node
// FirstLove Pro catalog scraper: https://www.firstlove-online.com, the publisher's own LnwShop store
// (uncut BL manga and translated Japanese BL novels).
//
// Usage:
//   node scripts/scrapers/firstlovepro.mjs                    crawl (cache first) and write scripts/data/firstlovepro.json
//   node scripts/scrapers/firstlovepro.mjs --offline          rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/firstlovepro.mjs --max 20           stop after 20 product pages (quick test)
//   node scripts/scrapers/firstlovepro.mjs --status <agent>   write .pipeline/agents/<agent>.json while running
//
// Discovery: /sitemap.xml lists one sitemap per category (category/<id>/sitemap.xml); each lists its
// sub-categories and its products. Root categories: 8 การ์ตูนอันคัท (manga; sub-categories per series
// "ซีรี่ย์-…", per author "ผลงาน-…" and one-shots "เล่มเดียวจบ"), 7 นิยายญี่ปุ่นแปลไทย (novels), 2 pre-order,
// 22 sticker promotion (goods). A series category groups its products into one series.
// Product page: the shop embeds the product as JSON ("var payload = {"pdata": …}": name, price, code,
// raw image URLs); the long description is the "รายละเอียดสินค้า" row (credits, set contents, synopsis).
// Editions: "[Special set]", "Autograph set", "Fondant Hollow promotion" -> special; "Limited (box) set" ->
// boxset/limited; "regular set … ต้น-ปลาย" bundles of volumes that are also sold alone are skipped.
// The shop shows no ISBN and no publication date.
//
// Politeness: robots.txt read first and obeyed (User-agent * : Allow /, Disallow /api/), one request per
// 3.5 s per host (shop pages and the lnwfile.com image host each), user agent
// "BookShelfImporter/1.0 (catalog sync)". 401/403/429 or a challenge page stops the host and writes a
// question for the coordinator. Network errors and 5xx are retried and never cached.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'firstlovepro';
const PUBLISHER = 'FirstLove Pro';
const SOURCE = 'https://www.firstlove-online.com';
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const MIN_INTERVAL_MS = 3500;
const MIN_COVER_WIDTH = 300;
const QUESTION_PREFIX = 'cb';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(SCRIPTS_DIR, '..');
const PIPELINE_DIR = path.join(ROOT, '.pipeline');
const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', KEY);
const OUT_FILE = path.join(SCRIPTS_DIR, 'data', `${KEY}.json`);

const args = process.argv.slice(2);
const OFFLINE = args.includes('--offline');
const maxIdx = args.indexOf('--max');
const MAX = maxIdx >= 0 ? Number(args[maxIdx + 1]) : Infinity;
if (maxIdx >= 0 && !(MAX > 0)) {
  console.error('--max needs a positive number');
  process.exit(1);
}
const stIdx = args.indexOf('--status');
const AGENT = stIdx >= 0 ? args[stIdx + 1] : null;

const warnings = [];
const warn = (msg) => {
  warnings.push(msg);
  console.warn('WARN:', msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha1 = (s) => createHash('sha1').update(s).digest('hex');

// ---------- progress file (.pipeline/agents/<agent>.json) ----------

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file.replace(/\.json$/, '') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1) + '\n', 'utf8');
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      if (i >= 5) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); // reader has it open: retry shortly
    }
  }
}

const st = { doing: 'Crawling', series: null, done: 0, total: 0, state: 'running' };
let lastStatusWrite = 0;
function writeStatus() {
  if (!AGENT) return;
  lastStatusWrite = Date.now();
  try {
    writeJsonAtomic(path.join(PIPELINE_DIR, 'agents', `${AGENT}.json`), {
      agent: AGENT,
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
function status(patch = {}, force = false) {
  const changed = (patch.series !== undefined && patch.series !== st.series) || (patch.doing !== undefined && patch.doing !== st.doing);
  Object.assign(st, patch);
  if (force || changed || Date.now() - lastStatusWrite > 5000) writeStatus();
}
const heartbeat = AGENT ? setInterval(writeStatus, 15000) : null;
heartbeat?.unref();

// ---------- HTTP: robots.txt, per-host throttle, disk cache, block detection ----------

const hosts = new Map(); // host -> { last, interval, robots, blocked }
function hostState(host) {
  if (!hosts.has(host)) hosts.set(host, { last: 0, interval: MIN_INTERVAL_MS, robots: null, blocked: null });
  return hosts.get(host);
}
async function throttle(h) {
  const wait = h.last + h.interval - Date.now();
  if (wait > 0) await sleep(wait);
  h.last = Date.now();
}

function cachePaths(key) {
  const h = sha1(key);
  return { meta: path.join(CACHE_DIR, `${h}.meta.json`), body: path.join(CACHE_DIR, `${h}.body`) };
}
function readCache(key) {
  const p = cachePaths(key);
  try {
    const meta = JSON.parse(fs.readFileSync(p.meta, 'utf8'));
    const body = meta.status === 200 || meta.status === 206 ? fs.readFileSync(p.body) : null;
    return { ...meta, body, cached: true };
  } catch {
    return null;
  }
}
function writeCache(key, meta, body) {
  const p = cachePaths(key);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  if (body) fs.writeFileSync(p.body, body);
  fs.writeFileSync(p.meta, JSON.stringify(meta));
}

/** Rules of the robots.txt group for our agent ("bookshelfimporter" if named, else "*"). */
function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent || !cur) {
        cur = { agents: [], rules: [], delay: null };
        groups.push(cur);
      }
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
    if (!r.path) continue;
    const re = new RegExp('^' + r.path.split('').map((c) => (c === '*' ? '.*' : c === '$' ? '$' : c.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join(''));
    if (!re.test(p)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return !best || best.allow;
}

function askCoordinator(text, options) {
  try {
    const dir = path.join(PIPELINE_DIR, 'questions');
    fs.mkdirSync(dir, { recursive: true });
    const taken = new Set(fs.readdirSync(dir));
    let n = 1;
    while (taken.has(`${QUESTION_PREFIX}-${n}.json`) || taken.has(`${QUESTION_PREFIX}-${n}.tmp`)) n++;
    writeJsonAtomic(path.join(dir, `${QUESTION_PREFIX}-${n}.json`), {
      id: `${QUESTION_PREFIX}-${n}`,
      for: 'opus',
      from: AGENT ?? 'opus-collect-b',
      publisher: PUBLISHER,
      text,
      options,
      state: 'open',
      answer: null,
      asked: new Date().toISOString(),
      answered_at: null,
    });
  } catch (err) {
    console.warn('question write failed:', err.message);
  }
}

function block(host, reason, url) {
  const h = hostState(host);
  if (h.blocked) return;
  h.blocked = reason;
  warn(`BLOCKED on ${host}: ${reason} (${url}); stopped all requests to this host`);
  askCoordinator(
    `${PUBLISHER} (${KEY}): ${host} answered ${reason} for ${url}. The scraper stopped on this host at once and did not work around it. Everything fetched so far is cached (--offline rebuilds from it). How should we proceed?`,
    ['retry later at a slower rate', 'use what is cached and mark the data partial', 'skip this host', 'ask the owner'],
  );
}

const CHALLENGE_RE = /<title>\s*Just a moment\.\.\.\s*<\/title>|cf_chl_opt|Attention Required! \| Cloudflare|cf-browser-verification|g-recaptcha|hcaptcha\.com/i;

async function robotsFor(origin) {
  const host = new URL(origin).host;
  const h = hostState(host);
  if (h.robots) return h.robots;
  const url = `${origin}/robots.txt`;
  let r = readCache(url);
  if (!r && !OFFLINE) {
    await throttle(h);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      const body = Buffer.from(await res.arrayBuffer());
      if (res.status === 403 || res.status === 429) block(host, `HTTP ${res.status} on robots.txt`, url);
      else if (res.status < 500) {
        r = { status: res.status, body: res.status === 200 ? body : null };
        writeCache(url, { status: res.status, finalUrl: res.url, fetchedAt: new Date().toISOString() }, r.body);
      }
    } catch (err) {
      warn(`robots.txt of ${host} not readable (${err.message})`);
    }
  }
  if (!r) {
    // Unknown robots (offline without cache, or 5xx): be strict and treat as disallow-all unless cached data exists.
    h.robots = OFFLINE ? { rules: [], delay: null } : { rules: [{ allow: false, path: '/' }], delay: null };
    if (!OFFLINE) warn(`robots.txt of ${host} unavailable: host treated as disallowed for this run`);
    return h.robots;
  }
  // 4xx = no robots file = no restrictions (RFC 9309).
  h.robots = r.status === 200 && r.body ? parseRobots(r.body.toString('utf8')) : { rules: [], delay: null };
  if (h.robots.delay && h.robots.delay * 1000 > h.interval) h.interval = h.robots.delay * 1000;
  return h.robots;
}

/**
 * GET with the disk cache. Returns { status, body: Buffer|null, finalUrl, contentType }; status null when the
 * page is unavailable (offline and not cached, network failure after retries, 5xx after retries, robots, block).
 * 200/206 bodies and 404/410 answers are cached; network errors and 5xx never are, so a re-run retries them.
 */
async function fetchCached(url, { range = null } = {}) {
  const cacheKey = range ? `${url}#range=${range}` : url;
  const cached = readCache(cacheKey);
  if (cached) return cached;
  if (OFFLINE) return { status: null, body: null, finalUrl: null };
  const u = new URL(url);
  const h = hostState(u.host);
  if (h.blocked) return { status: null, body: null, finalUrl: null };
  const robots = await robotsFor(u.origin);
  if (!robotsAllows(robots, u.pathname + u.search)) {
    warn(`robots.txt disallows ${url}; not fetched`);
    return { status: null, body: null, finalUrl: null };
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(5000 * 2 ** (attempt - 1));
    if (h.blocked) break;
    await throttle(h);
    let res;
    let body;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'th,en;q=0.8', ...(range ? { Range: `bytes=${range}` } : {}) },
        redirect: 'follow',
        signal: AbortSignal.timeout(45000),
      });
      // A Range request answered with the whole file (200): keep only the first bytes, enough for the header.
      body = range && res.status === 200 ? await readUpTo(res, 1 + Number(range.split('-')[1])) : Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt === 3) warn(`network error after retries (not cached, a re-run retries): ${url} (${err.message})`);
      continue;
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (res.headers.get('cf-mitigated') === 'challenge' || (/text\/html/.test(contentType) && CHALLENGE_RE.test(body.toString('utf8').slice(0, 20000)))) {
      block(u.host, 'a Cloudflare / captcha challenge page', url);
      return { status: null, body: null, finalUrl: res.url };
    }
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      block(u.host, `HTTP ${res.status}`, url);
      return { status: null, body: null, finalUrl: res.url };
    }
    if (res.status >= 500 || res.status === 408) {
      if (attempt === 3) warn(`HTTP ${res.status} after retries (not cached, a re-run retries): ${url}`);
      continue;
    }
    const meta = { status: res.status, finalUrl: res.url, contentType, fetchedAt: new Date().toISOString() };
    if (res.status === 200 || res.status === 206 || res.status === 404 || res.status === 410) {
      const ok = res.status === 200 || res.status === 206;
      writeCache(cacheKey, meta, ok ? body : null);
      return { ...meta, body: ok ? body : null };
    }
    warn(`HTTP ${res.status} (not cached): ${url}`);
    return { ...meta, body: null };
  }
  return { status: null, body: null, finalUrl: null };
}

async function readUpTo(res, limit) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (total < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    total += value.length;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, limit);
}

async function fetchText(url) {
  const r = await fetchCached(url);
  return r.status === 200 && r.body ? r.body.toString('utf8') : null;
}

// ---------- image header (width / height from the first bytes) ----------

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
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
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

/** { width, height } of an image: first 64 KB (Range), the whole file only when the header is further in. */
async function imageInfo(url) {
  let r = await fetchCached(url, { range: '0-65535' });
  let size = r.body ? imageSize(r.body) : null;
  if (!size && r.body && r.body.length >= 65536) {
    const full = await fetchCached(url);
    size = full.body ? imageSize(full.body) : null;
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
    .replace(/<!--[\s\S]*?-->/g, '')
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
const normKey = (s) => String(s ?? '').normalize('NFC').toLowerCase().replace(/[่้๊๋]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
function isbn13(raw) {
  const d = String(raw ?? '').replace(/[^0-9]/g, '');
  if (!/^97[89]\d{10}$/.test(d)) return null;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[12]) ? d : null;
}


// ---------- LnwShop sitemaps and product pages ----------

const locs = (xml) => [...String(xml ?? '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeEntities(m[1]));
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
function categoryOfUrl(u) {
  const m = u.match(/\/category\/(\d+)(?:\/([^?#]*))?/);
  if (!m || /sitemap\.xml$/.test(u)) return null;
  return { id: Number(m[1]), segs: (m[2] ?? '').split('/').filter(Boolean).map(safeDecode) };
}

/** Every category sitemap (the index plus any child category found on the way): categories and products. */
async function discover() {
  const index = await fetchText(`${SOURCE}/sitemap.xml`);
  if (!index) throw new Error('sitemap.xml not readable');
  const categories = new Map(); // id -> { id, segs, parents: Set }
  const products = new Map(); // pid -> { pid, url, cats: Set }
  const roots = locs(await fetchText(`${SOURCE}/category/sitemap.xml`)).map(categoryOfUrl).filter(Boolean);
  for (const c of roots) categories.set(c.id, { ...c, parents: new Set(), root: true });
  const queue = [...new Set([...roots.map((c) => c.id), ...locs(index).map((u) => Number(u.match(/\/category\/(\d+)\/sitemap\.xml$/)?.[1])).filter(Boolean)])];
  const seen = new Set();
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (seen.has(id)) continue;
    seen.add(id);
    status({ doing: 'Reading category sitemaps', series: categories.get(id)?.segs.at(-1) ?? null, done: i + 1, total: queue.length });
    const xml = await fetchText(`${SOURCE}/category/${id}/sitemap.xml`);
    if (!xml) {
      warn(`category ${id}: sitemap not readable`);
      continue;
    }
    for (const u of locs(xml)) {
      const c = categoryOfUrl(u);
      if (c) {
        if (!categories.has(c.id)) categories.set(c.id, { ...c, parents: new Set() });
        if (c.id !== id) categories.get(c.id).parents.add(id);
        if (!seen.has(c.id)) queue.push(c.id);
        continue;
      }
      const p = u.match(/\/product\/(\d+)(?:\/|$)/);
      if (p) {
        const pid = Number(p[1]);
        if (!products.has(pid)) products.set(pid, { pid, url: u, cats: new Set() });
        products.get(pid).cats.add(id);
      }
    }
  }
  return { categories, products };
}

/** The shop's product JSON ("var payload = {"pdata": …}") and the long description row. */
function parseProduct(html) {
  const m = html.match(/var payload = (\{"pdata":[\s\S]*?\});\s*\n/);
  if (!m) return null;
  let pdata;
  try {
    pdata = JSON.parse(m[1]).pdata;
  } catch {
    return null;
  }
  if (!pdata?.id) return null;
  let description = null;
  const d = html.search(/<td class="headTD">\s*รายละเอียดสินค้า\s*<\/td>/);
  if (d >= 0) {
    let slice = html.slice(d, d + 80000).replace(/^<td class="headTD">[\s\S]*?<\/td>/, '');
    const end = slice.search(/<tr class="(?:conditionTR|tagTR|detailTR|descTR)"|<\/table>/);
    if (end >= 0) slice = slice.slice(0, end);
    description = htmlToText(slice.replace(/<\/span><span/g, '</span> <span')) || null;
  }
  return {
    id: Number(pdata.id),
    name: clean(decodeEntities(pdata.name ?? pdata.title ?? '')),
    price: typeof pdata.price === 'number' ? pdata.price : Number(pdata.price) || null,
    code: pdata.code ?? null,
    barcode: pdata.barcode ?? null,
    images: Array.isArray(pdata.images) && pdata.images.length ? pdata.images : pdata.image ? [pdata.image] : [],
    category: pdata.category ? { id: Number(pdata.category.id), name: clean(decodeEntities(pdata.category.name ?? '')) } : null,
    tags: pdata.tags && typeof pdata.tags === 'object' ? Object.values(pdata.tags).map((t) => clean(decodeEntities(String(t)))).filter(Boolean) : [],
    attrs: Array.isArray(pdata.attrs) ? pdata.attrs.filter((a) => a && a.value != null && a.value !== '').map((a) => ({ name: clean(a.name), value: clean(String(a.value)) })) : [],
    preorder: Boolean(pdata.preorder_flag) || Boolean(pdata.status?.preorder),
    soldout: Boolean(pdata.status?.soldout),
    description,
  };
}

// ---------- names: edition, volume, series stem ----------

const EDITION_WORDS = [
  // [regex, edition_type | null (regular), note, flags]
  [/\[?\s*limited\s*(?:edition\s*)?box\s*-?\s*set(?:\s*edition)?\s*\]?/i, 'boxset', 'Limited box set'],
  [/\[?\s*premium\s*box\s*-?\s*set(?:\s*edition)?\s*\]?/i, 'boxset', 'Premium box set'],
  [/\[?\s*premium\s*-?\s*set\s*\]?/i, 'special', 'Premium set'],
  [/\[?\s*animate\s*limited\s*edition\s*\]?/i, 'exclusive', 'Animate limited edition'],
  [/\[?\s*animate\s*limited\s*-?\s*set\s*\]?/i, 'exclusive', 'Animate limited set', 'set'],
  [/\[?\s*animate\s*edition\s*\]?/i, 'exclusive', 'Animate edition'],
  [/\[?\s*limited\s*edition\s*\]?/i, 'limited', 'Limited edition'],
  [/\[?\s*limited\s*-?\s*set\s*\]?/i, 'limited', 'Limited set', 'set'],
  [/\[?\s*special\s*-?\s*set\s*\]?/i, 'special', 'Special set'],
  [/\[?\s*special\s*edition\s*\]?/i, 'special', 'Special edition'],
  [/\[?\s*autograph\s*set\s*\]?/i, 'special', 'Autograph set'],
  [/\[?\s*fondant\s*hollow\s*promotion\s*\]?/i, 'special', 'Fondant Hollow promotion'],
  [/\[?\s*regular\s*-?\s*set\s*\]?/i, null, 'Regular set', 'set'],
  [/^\s*\[?\s*box\s*-?\s*set\s*\]?/i, 'boxset', 'Box set'],
  [/^\s*set\s+/i, null, 'Set', 'set'],
  [/\[?\s*standard\s*edition\s*\]?/i, null, null],
  [/\[?\s*pre-?\s*order\s*\]?/i, null, null],
  [/\[?\s*pre-?\s*sale\s*\]?/i, null, null],
];
const HALF = { ต้น: 1, กลาง: 2, ปลาย: 2 };

function parseName(raw) {
  let t = ` ${raw} `;
  let edition = 'regular';
  const notes = [];
  let set = false;
  for (const [re, type, note, flag] of EDITION_WORDS) {
    if (!re.test(t)) continue;
    t = t.replace(re, ' ');
    if (type && edition === 'regular') edition = type;
    if (note) notes.push(note);
    if (flag === 'set') set = true;
  }
  t = t.replace(/\(\s*(?:เล่มจบ|จบ|เล่มเดียวจบ)\s*\)|\[\s*(?:เล่มจบ|จบ)\s*\]/g, ' ');
  // "[2 เล่มจบ]" = complete in 2 volumes; "(Season 1)"; "[ต้น]" / "[ต้น-ปลาย]" written in brackets.
  let completeIn = null; // noted on sets only; on a single volume it says nothing about the edition
  t = t.replace(/[\[(]\s*(\d+)\s*เล่มจบ\s*[\])]/g, (_, n) => {
    completeIn = `${n} เล่มจบ`;
    return ' ';
  });
  t = t.replace(/\(\s*(season\s*\d+)\s*\)/gi, (_, s) => {
    notes.push(s.replace(/\s+/g, ' '));
    return ' ';
  });
  t = t.replace(/\[\s*(ต้น\s*[-–]\s*ปลาย|ต้น|กลาง|ปลาย)\s*\]/g, ' $1 ').replace(/\s+/g, ' ').trim();
  let volume = null;
  let range = null;
  let half = null;
  let guess = null;
  let m;
  if ((m = t.match(/(?:เล่ม(?:ที่)?\s*|\bvol\.?\s*)?(\d+)\s*[-–]\s*(\d+)\s*(?:เล่มจบ|จบ)?$/i)) && Number(m[1]) < Number(m[2]) && Number(m[2]) <= 30) {
    range = `${Number(m[1])}-${Number(m[2])}`;
    t = t.slice(0, m.index);
  } else if ((m = t.match(/\bvol\.?\s*(\d+(?:\.\d+)?)/i))) {
    volume = Number(m[1]);
    t = (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).trim();
  } else if ((m = t.match(/\s(ต้น)\s*[-–]\s*(ปลาย)\s*$/))) {
    range = 'ต้น-ปลาย';
    t = t.slice(0, m.index);
  } else if ((m = t.match(/เล่ม(?:ที่)?\s*(\d+(?:\.\d+)?)/))) {
    volume = Number(m[1]);
    t = (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).trim();
  } else if ((m = t.match(/\s(ต้น|กลาง|ปลาย)\s*$/))) {
    half = m[1];
    volume = HALF[m[1]];
    t = t.slice(0, m.index);
  } else if ((m = t.match(/\s(\d{1,2})\s*$/)) && Number(m[1]) >= 1 && Number(m[1]) <= 30) {
    volume = Number(m[1]);
    guess = `trailing number ${m[1]} read as the volume`;
    t = t.slice(0, m.index);
  }
  t = t.replace(/เล่มจบ|เล่ม\s*$/g, ' ').replace(/\[\s*(?:นิยาย|novel|การ์ตูน|comic)\s*\]/gi, ' ');
  // A box of two works by one author: "“Maki Masaki” จุมพิตละลายหัวใจให้นายหันมารัก+My Little Vampire" goes
  // with the first work; the second is named in the notes.
  let bundle = null;
  if (edition !== 'regular' || set) {
    t = t.replace(/^\s*[“"][^”"]{2,40}[”"]\s*/, ' ');
    const plus = t.match(/^(.*?\S)\s*\+\s*(\S.*)$/);
    if (plus) {
      t = plus[1];
      bundle = plus[2].trim();
      notes.push(`with ${bundle}`);
    }
  }
  const stem = t.replace(/^[\s\-–:|/#+,·]+|[\s\-–:|/#+,·]+$/g, '').replace(/\s+/g, ' ').trim();
  if (completeIn && (set || range || volume == null)) notes.push(completeIn);
  if (range) notes.push(range === 'ต้น-ปลาย' ? 'ต้น-ปลาย' : `เล่ม ${range}`);
  if (bundle) guess = `box of two works; filed under "${stem}", the other ("${bundle}") named in edition_notes`;
  return { stem, volume, range, half, edition, notes, set, guess };
}

// ---------- description: credits, set contents, synopsis ----------

const LETTER = /[ก-ฮA-Za-z]/;
const NOTICE_RE = /พรีออเดอร์|pre-?order|จัดส่ง|ราคา|บาท|สั่งซื้อ|โปรโมชั่น|promotion|ส่วนลด|ร้านค้า|shopee|lazada|http|www\.|line\s*@|ตั้งแต่วันที่|ภายในวันที่|รอบส่ง|เปิดจอง|ปิดจอง|ของแถม|สินค้า|หมายเหตุ|ติดตาม/i;
const CREDIT_RE = /^(เรื่องและภาพ|เรื่อง\s*\/\s*ภาพ|เรื่อง|ภาพ|ผู้แต่ง|ผู้เขียน|นักเขียน|ผู้วาด|นักวาด|ภาพประกอบ|ผู้แปล|แปล|story\s*&\s*art|story|art)\s*[:：]\s*(.+)$/i;
const stripBullet = (l) => l.replace(/^[^ก-๛A-Za-z0-9“"'(\[]+/u, '').trim();
const isDivider = (l) => !LETTER.test(l) && l.length >= 1;

function readDescription(text, name) {
  const out = { authors: [], illustrators: [], translators: [], bonus: [], synopsis: null };
  if (!text) return out;
  const lines = text.split('\n').map((l) => l.replace(/⠀/g, '').trim());
  let inSet = false;
  let synStart = -1;
  const prose = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const l = stripBullet(raw);
    if (!l) {
      continue;
    }
    const c = l.match(CREDIT_RE);
    if (c) {
      // The shop sometimes runs the next field into the credit: "ยูโอะ โยโดงาวะราคา : 180 บาท".
      const value = c[2].replace(/\s*(?:ราคา|จำนวนหน้า|ขนาด|ISBN|สำนักพิมพ์)\s*[:：].*$/i, '');
      const names = value.split(/\s*[,/、]\s*|\s+และ\s+/).map((x) => x.trim()).filter((x) => x && x.length <= 40);
      const role = c[1].toLowerCase();
      if (/แปล/.test(role)) out.translators.push(...names);
      else if (/^(?:ภาพ|ผู้วาด|นักวาด|ภาพประกอบ|art)$/.test(role)) out.illustrators.push(...names);
      else if (/เรื่องและภาพ|เรื่อง\s*\/\s*ภาพ|story\s*&\s*art/.test(role)) {
        out.authors.push(...names);
        out.illustrators.push(...names);
      } else out.authors.push(...names);
      inSet = false;
      continue;
    }
    if (/รายละเอียดภายใน|ภายใน\s*set|ภายในเซ็ต|ประกอบด้วย|ในเซ็ตประกอบ|set\s*ประกอบ/i.test(l)) {
      inSet = true;
      continue;
    }
    if (/เรื่องย่อ/.test(l) && l.length < 30) {
      synStart = i + 1;
      inSet = false;
      break;
    }
    if (inSet) {
      if (isDivider(raw) && !LETTER.test(raw)) {
        inSet = false;
        continue;
      }
      if (/^:?\s*ราคา/.test(l)) continue;
      if (/^หนังสือ\s*[“"]/.test(l) || normKey(l).includes(normKey(name).slice(0, 12))) continue;
      if (l.length <= 120) out.bonus.push(l);
      continue;
    }
    prose.push({ i, l: raw });
  }
  // Synopsis: after a "เรื่องย่อ" heading up to the next divider / notice; else the prose lines that are not
  // the product name echo, credits or shop notices.
  let syn = [];
  if (synStart >= 0) {
    for (let i = synStart; i < lines.length; i++) {
      const l = lines[i];
      if (!l) {
        if (syn.length && syn.at(-1) !== '') syn.push('');
        continue;
      }
      if (!LETTER.test(l)) {
        if (syn.length) break;
        continue;
      }
      if (NOTICE_RE.test(l) && /\d/.test(l)) break;
      syn.push(stripBullet(l) || l);
    }
  } else {
    for (const { l } of prose) {
      const s = stripBullet(l);
      if (!s || !LETTER.test(s)) continue;
      if (normKey(s) === normKey(name) || (normKey(name).length > 6 && normKey(s).startsWith(normKey(name)) && s.length < name.length + 15)) continue;
      if (NOTICE_RE.test(s)) continue;
      syn.push(s);
    }
  }
  const synopsis = syn.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  out.synopsis = synopsis.length >= 40 ? synopsis : null;
  for (const k of ['authors', 'illustrators', 'translators', 'bonus']) out[k] = [...new Set(out[k])];
  return out;
}

// ---------- classification ----------

const MERCH_RULES = [
  ['acrylic_stand', /อะคริลิค|อะคริลิก|แอคริลิค|acrylic\s*stand|standee/i],
  ['keychain', /พวงกุญแจ|keychain|key\s*ring|charm/i],
  ['poster', /โปสเตอร์|poster/i],
  ['postcard', /โปสการ์ด|โปสต์การ์ด|postcard/i],
  ['bookmark', /ที่คั่น|bookmark/i],
  ['tapestry', /ผ้าแขวน|tapestry/i],
  ['art_print', /art\s*print|อาร์ตปริ้น/i],
  ['collectible', /สติ๊กเกอร์|สติกเกอร์|sticker|เข็มกลัด|badge|การ์ดสะสม/i],
];
const SKIP_RULES = [
  ['shipping / service / gift card', /ค่าจัดส่ง|ค่าส่ง|ห่อของขวัญ|บัตรของขวัญ|gift\s*card|ticket|บัตร/i],
  ['empty box', /กล่องเปล่า|box\s*only|เฉพาะกล่อง/i],
];

function rootOf(catId, categories, depth = 0) {
  const c = categories.get(catId);
  if (!c || depth > 10) return null;
  if (c.root || !c.parents.size) return c;
  return rootOf([...c.parents][0], categories, depth + 1);
}
const isSeriesCategory = (c) => c && !c.root && !/^ผลงาน|^เล่มเดียวจบ/.test(c.segs.at(-1) ?? '');

// ---------- main ----------

/** The first of the first 3 gallery images that is a portrait, cover-shaped image >= 300 px wide. */
async function pickCover(page) {
  page.cover = null;
  page.coverNote = page.images.length ? null : "no image";
  for (const img of page.images.slice(0, 3)) {
    const size = await imageInfo(img);
    if (!size) {
      page.coverNote ??= "image size unknown";
      continue;
    }
    const ratio = size.height / size.width;
    if (ratio < 1.3 || ratio > 1.75) {
      page.coverNote ??= `image ${size.width}x${size.height} is not a single flat cover (promo / set photo)`;
      continue;
    }
    if (size.width < MIN_COVER_WIDTH) {
      page.coverNote ??= `only ${size.width}x${size.height}`;
      continue;
    }
    page.cover = img;
    page.coverSize = size;
    return;
  }
}

// Shop prefixes like "[Special Set] X" / "[Pre-Order] X" / "[นิยาย] X" become "X (Special Set)" (the edition is also in edition_type).
function bookTitle(name) {
  let t = name.replace(/\[\s*pre-?\s*order\s*\]\s*/gi, '').replace(/^\s*\[\s*นิยาย\s*\]\s*/, '').trim();
  const tags = [];
  for (let m; (m = t.match(/^\[([^\]]*(?:set|edition|limited|animate|promotion|premium|box)[^\]]*)\]\s*/i)); ) {
    tags.push(m[1].trim());
    t = t.slice(m[0].length);
  }
  return tags.length && t ? `${t} (${tags.join(' · ')})` : t || name.trim();
}

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${MAX !== Infinity ? `, max ${MAX}` : ''}`);
  status({ doing: 'Crawling', done: 0, total: 0 }, true);
  const { categories, products } = await discover();
  const list = [...products.values()].sort((a, b) => a.pid - b.pid).slice(0, MAX);
  console.log(`${products.size} products in ${categories.size} categories; reading ${list.length}`);

  // Covers are checked on the image host while the next product pages are read (separate hosts, separate throttles).
  const pages = new Map();
  const unavailable = [];
  let imageChain = Promise.resolve();
  let coversDone = 0;
  status({ doing: "Reading product pages", done: 0, total: list.length }, true);
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const r = await fetchCached(p.url);
    if (r.status === 200 && r.body) {
      const page = parseProduct(r.body.toString("utf8"));
      if (page) {
        pages.set(p.pid, page);
        imageChain = imageChain.then(() => pickCover(page)).then(() => coversDone++);
      } else unavailable.push(`${p.pid} (no product data)`);
    } else unavailable.push(`${p.pid} (${r.status ?? "not fetched"})`);
    status({ series: pages.get(p.pid)?.name ?? null, done: i + 1, total: list.length });
    if ((i + 1) % 50 === 0) console.log(`  ${i + 1}/${list.length} product pages, ${coversDone} covers checked`);
  }
  if (unavailable.length) warn(`${unavailable.length} products not readable: ${unavailable.slice(0, 20).join("; ")}`);
  status({ doing: "Checking covers", series: null, done: coversDone, total: pages.size }, true);
  await imageChain;

  const doc = build({ list, pages, categories });
  let lastCrawl = null;
  try {
    lastCrawl = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')).summary?.crawl_seconds ?? null;
  } catch {
    // no earlier output
  }
  // An --offline rebuild keeps the crawl time of the last online run.
  doc.summary.crawl_seconds = OFFLINE && lastCrawl > 0 ? lastCrawl : Math.round((Date.now() - started) / 1000);
  status({ doing: 'Writing output', series: null }, true);
  writeJsonAtomic(OUT_FILE, doc);
  console.log(`Wrote ${OUT_FILE}`);
  console.log(JSON.stringify(doc.summary, null, 1));
  console.log(`warnings ${warnings.length}; runtime ${((Date.now() - started) / 1000).toFixed(0)}s`);
  status({ doing: 'Done', state: 'done' }, true);
}

function build({ list, pages, categories }) {
  const skipped = {};
  const skip = (why, n = 1) => (skipped[why] = (skipped[why] ?? 0) + n);
  const books = [];
  const merch = [];
  for (const p of list) {
    const page = pages.get(p.pid);
    if (!page || !page.name) continue;
    const name = page.name;
    const rule = SKIP_RULES.find(([, re]) => re.test(name));
    if (rule) {
      skip(rule[0]);
      continue;
    }
    const roots = new Set([...p.cats].map((c) => rootOf(c, categories)?.segs[0] ?? ''));
    const parsed = parseName(name);
    const hasVolume = parsed.volume != null || parsed.range;
    const merchType = MERCH_RULES.find(([, re]) => re.test(name))?.[0];
    const goodsRoot = [...roots].every((r) => /sticker|promotion/i.test(r)) && roots.size > 0;
    // Themed promotion sets ("[SET] Ancient Woods", "Set Aquatic", "[Pre-Sale] [Premium Set] Dark Secret"):
    // several different books (each sold alone) plus a sticker or ticket, not goods and not a volume.
    const bare = name.replace(/\[\s*pre-?\s*(?:order|sale)\s*\]\s*/gi, '');
    if (/^\s*\[?\s*(?:special\s*|premium\s*)?set\s*\]?\s*[A-Za-z][A-Za-z ]+$/i.test(bare) && (goodsRoot || /ประกอบ(?:ไป)?ด้วย\s*(?:หนังสือ|เล่ม)/.test(page.description ?? ''))) {
      skip('themed promotion set of different books (each sold alone)');
      continue;
    }
    // "[Promotion Set] …", "[Promotion Special Set] … 1-2": volumes already listed one by one, sold together.
    if (/^\s*\[\s*promotion\b[^\]]*\]/i.test(bare)) {
      skip('promotion bundle of volumes also listed one by one');
      continue;
    }
    if ((merchType || goodsRoot) && !hasVolume && !/หนังสือ|การ์ตูน|มังงะ|นิยาย/.test(name)) {
      merch.push({ p, page, merchType: merchType ?? 'other' });
      continue;
    }
    const novel = [...roots].some((r) => /นิยาย/.test(r)) || /นิยาย|novel/i.test(name);
    const seriesCats = [...p.cats].map((c) => categories.get(c)).filter(isSeriesCategory);
    books.push({ p, page, parsed, type: novel ? 'novel' : 'manga', seriesCats: seriesCats.map((c) => c.id) });
  }

  // Group by type + normalised stem. A shop series category can hold several works of one franchise
  // ("บ่วงรัก / เสี้ยวรัก / ละมุนรัก -สัตว์อสูร-", each with its own volume 1): those stay separate series.
  const groups = new Map();
  for (const b of books) {
    const k = `${b.type}|${normKey(b.parsed.stem)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(b);
  }
  const stemsPerCategory = new Map();
  for (const b of books) for (const c of b.seriesCats) stemsPerCategory.set(c, new Set([...(stemsPerCategory.get(c) ?? []), b.parsed.stem]));
  for (const [c, stems] of stemsPerCategory) {
    if (stems.size > 1) warn(`shop series category ${c} (${categories.get(c)?.segs.at(-1)}) holds ${stems.size} titles, kept as separate series: ${[...stems].join(' | ')}`);
  }

  const seriesList = [];
  const bundleBooks = new Set(); // sets / ranges: never given a single volume number
  for (const members of groups.values()) {
    // Title: the stem of the lowest regular single volume, else the most common stem.
    const singles = members.filter((b) => b.parsed.edition === 'regular' && !b.parsed.range && !b.parsed.set);
    const pick = (singles.length ? singles : members).slice().sort((a, b) => (a.parsed.volume ?? 0) - (b.parsed.volume ?? 0) || a.p.pid - b.p.pid)[0];
    const title = pick.parsed.stem || pick.page.name;
    const hasGrave = members.some((b) => b.parsed.half === 'กลาง');
    const regularVolumes = new Set(members.filter((b) => b.parsed.edition === 'regular' && !b.parsed.set && !b.parsed.range && b.parsed.volume != null).map((b) => (b.parsed.half === 'ปลาย' && hasGrave ? 3 : b.parsed.volume)));
    const s = { ref: '', title, original_title: null, series_type: members[0].type, genres: ["Boys' Love"], books: [], merchandise: [] };
    for (const b of members) {
      const { parsed, page, p } = b;
      let volume = parsed.half === 'ปลาย' && hasGrave ? 3 : parsed.volume;
      let edition = parsed.edition;
      // "[Limited Set] … เล่ม 4" is an edition of volume 4 (book + extras); a set without one volume number
      // ("[Regular Set] … [2 เล่มจบ]", "… 01-02") holds several volumes.
      const isBundle = Boolean(parsed.range || (parsed.set && parsed.volume == null));
      if (isBundle) {
        const [a, z] = parsed.range === 'ต้น-ปลาย' ? [1, hasGrave ? 3 : 2] : (parsed.range ?? '').split('-').map(Number);
        const covered = a && z && Array.from({ length: z - a + 1 }, (_, k) => a + k).every((v) => regularVolumes.has(v));
        if (edition === 'regular' && covered) {
          skip('regular set of volumes that are also sold one by one');
          continue;
        }
        if (edition === 'regular') edition = 'boxset';
        volume = null;
      }
      if (parsed.guess) warn(`firstlovepro:${p.pid}: ${parsed.guess} ("${page.name}")`);
      const desc = readDescription(page.description, page.name);
      const ref = `${KEY}:${p.pid}`;
      if (!page.cover) warn(`${ref}: cover_url null (${page.coverNote ?? 'no usable image'}) ${page.name}`);
      else if (edition !== 'regular') warn(`${ref}: ${edition} edition cover taken from a portrait cover-shaped image (check it is the flat cover, not a set photo) ${page.name}`);
      const book = {
        ref,
        title: bookTitle(page.name),
        volume_number: volume,
        item_type: b.type,
        edition_type: edition,
        edition_notes: parsed.notes.length ? parsed.notes.join(' · ') : null,
        cover_url: page.cover,
        synopsis: desc.synopsis,
        price: page.price,
        currency: 'THB',
        isbn: null,
        product_url: p.url,
        publication_date: null,
        authors: desc.authors,
        illustrators: desc.illustrators,
        translators: desc.translators,
        bonus_items: edition === 'regular' ? [] : desc.bonus.slice(0, 30),
      };
      if (isBundle) bundleBooks.add(book);
      s.books.push(book);
    }
    if (!s.books.length) continue;
    // The shop often leaves "เล่ม 1" out of the first volume's name: one unnumbered regular book in a series
    // whose numbered volumes start at 2 is volume 1.
    // The same holds per edition: "[Special Set] ล้อมวงรักอลเวง" next to "[Special Set] ล้อมวงรักอลเวง เล่ม 2".
    const numbered = s.books.filter((x) => x.volume_number != null).map((x) => x.volume_number);
    if (numbered.length && Math.min(...numbered) === 2) {
      for (const ed of new Set(s.books.map((x) => x.edition_type))) {
        const unnumbered = s.books.filter((x) => x.edition_type === ed && x.volume_number == null && !bundleBooks.has(x));
        if (unnumbered.length !== 1) continue;
        unnumbered[0].volume_number = 1;
        warn(`${unnumbered[0].ref}: no volume number in "${unnumbered[0].title}"; read as volume 1 (the series' other volumes start at 2)`);
      }
    }
    s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || (a.edition_type === 'regular' ? -1 : 1) - (b.edition_type === 'regular' ? -1 : 1) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
    seriesList.push(s);
  }

  // Merchandise: attach to the series whose title the item names, else a series of its own.
  for (const { p, page, merchType } of merch) {
    const hay = normKey(page.name);
    let best = null;
    for (const s of seriesList) {
      const k = normKey(s.title);
      if (k.length >= 4 && hay.includes(k) && (!best || k.length > normKey(best.title).length)) best = s;
    }
    if (!best) {
      best = { ref: '', title: clean(page.name.replace(/\[[^\]]*\]/g, ' ')) || page.name, original_title: null, series_type: 'other', genres: [], books: [], merchandise: [] };
      seriesList.push(best);
      warn(`${KEY}:${p.pid}: merchandise without a matching series, kept as its own series: ${page.name}`);
    }
    const img = page.images[0] ?? null;
    best.merchandise.push({ ref: `${KEY}:${p.pid}`, title: page.name, merch_type: merchType, description: readDescription(page.description, page.name).synopsis, image_url: img, price: page.price, currency: 'THB', product_url: p.url });
  }

  // Same title as novel and manga: the novel gets "(นิยาย)".
  const titleTypes = new Map();
  for (const s of seriesList) titleTypes.set(normKey(s.title), new Set([...(titleTypes.get(normKey(s.title)) ?? []), s.series_type]));
  for (const s of seriesList) if (s.series_type === 'novel' && titleTypes.get(normKey(s.title)).has('manga')) s.title = `${s.title} (นิยาย)`;
  const used = new Set();
  for (const s of seriesList) {
    const first = s.books[0]?.ref ?? s.merchandise[0]?.ref;
    let ref = `${KEY}:series:${first.slice(KEY.length + 1)}`;
    if (used.has(ref)) ref = `${ref}-${s.series_type}`;
    used.add(ref);
    s.ref = ref;
  }
  seriesList.sort((a, b) => a.title.localeCompare(b.title, 'th'));
  warn(`genre "Boys' Love" set on every book series: the shop sells only uncut BL ("การ์ตูนและนิยายวาย แนวอันคัท")`);

  const all = seriesList.flatMap((s) => s.books);
  return {
    publisher: PUBLISHER,
    key: KEY,
    source: SOURCE,
    generated_at: new Date().toISOString(),
    summary: {
      series: seriesList.length,
      books: all.length,
      merchandise: seriesList.reduce((k, s) => k + s.merchandise.length, 0),
      with_cover: all.filter((b) => b.cover_url).length,
      with_isbn: 0,
      with_synopsis: all.filter((b) => b.synopsis).length,
      series_with_genres: seriesList.filter((s) => s.genres.length).length,
      skipped,
      note: 'Uncut (explicit) BL manga and BL novels; the shop shows no ISBN and no publication date.',
    },
    warnings,
    series: seriesList,
  };
}

main().catch((err) => {
  console.error(err);
  st.state = 'blocked';
  st.doing = `Error: ${String(err.message).slice(0, 80)}`;
  writeStatus();
  process.exit(1);
});
