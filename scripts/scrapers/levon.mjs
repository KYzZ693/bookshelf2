#!/usr/bin/env node
// Levon Publishing (สำนักพิมพ์เลวอน) catalog scraper. Levon has no web shop of its own (it sells through
// Shopee / Lazada, which are JS/API-only, and book retailers), so the source is the retailer Phanpha Book
// Center (phanpha.com), whose publisher listing "Levon - เลวอน" is a public page.
//
// Usage:
//   node scripts/scrapers/levon.mjs                    crawl (cache first) and write scripts/data/levon.json
//   node scripts/scrapers/levon.mjs --offline          rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/levon.mjs --max 20           stop after 20 items (quick test)
//   node scripts/scrapers/levon.mjs --status <agent>   write .pipeline/agents/<agent>.json while running
//
// Source: https://www.phanpha.com/cartoon/Levon---เลวอน/all (every item on one page), then each item page
// (/item/<slug>): title, list price, ISBN, author / translator, synopsis, the publisher tag (kept only when it
// is "Levon - เลวอน"). Phanpha only lists what it stocks, so titles it never carried are missing.
// Covers: phanpha's images are its own scans with a "phanpha.com" watermark over the whole picture, so no
// cover is taken from it (cover_url null on every book) and no image is downloaded.
//
// Politeness: robots.txt read first and obeyed (Crawl-delay: 10): one request per 10.5 s, user agent
// "BookShelfImporter/1.0 (catalog sync)". The gap is shared with the other process that reads phanpha
// (scripts/.cache/_hosts-find-rest.json). 401/403/429 or a challenge page stops the host and writes a
// question for the coordinator. Network errors and 5xx are retried and never cached.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'levon';
const PUBLISHER = 'Levon Publishing';
const SOURCE = 'https://www.phanpha.com';
const LISTING = encodeURI(`${SOURCE}/cartoon/Levon---เลวอน/all`);
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const MIN_INTERVAL_MS = 10500; // robots.txt Crawl-delay: 10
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
  if (!hosts.has(host)) hosts.set(host, { host, last: 0, interval: MIN_INTERVAL_MS, robots: null, blocked: null });
  return hosts.get(host);
}
// phanpha.com is also read by agent opus-find-rest (scripts/scrapers/lib/rest.mjs), which keeps its per-host
// gap across processes in scripts/.cache/_hosts-find-rest.json: honour that stamp and add ours, so the two
// processes together never come closer than the Crawl-delay.
const SHARED_HOSTS_FILE = path.join(SCRIPTS_DIR, '.cache', '_hosts-find-rest.json');
function readShared() {
  try {
    return JSON.parse(fs.readFileSync(SHARED_HOSTS_FILE, 'utf8'));
  } catch {
    return {};
  }
}
function stampShared(host, t) {
  try {
    const all = readShared();
    all[host] = t;
    const tmp = `${SHARED_HOSTS_FILE}.${KEY}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all));
    fs.renameSync(tmp, SHARED_HOSTS_FILE);
  } catch {
    // best effort: our own gap still holds
  }
}
async function throttle(h) {
  for (;;) {
    const last = Math.max(h.last, Number(readShared()[h.host]) || 0);
    const wait = last + h.interval - Date.now();
    if (wait <= 0) break;
    await sleep(wait);
  }
  h.last = Date.now();
  stampShared(h.host, h.last);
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


// ---------- phanpha pages ----------

function parseListing(html) {
  const items = [];
  const re = /<li class="views-row[^"]*">([\s\S]*?)<\/li>/g;
  let m;
  while ((m = re.exec(html))) {
    const card = m[1];
    const a = card.match(/<a href="(\/item\/[^"]+)">([^<]*)<\/a>/);
    if (!a) continue;
    items.push({
      url: `${SOURCE}${a[1]}`,
      title: clean(decodeEntities(a[2])),
      listPrice: priceOf(card.match(/ปกติ:\s*<\/span>\s*<span class="field-content"><span[^>]*>([^<]*)/)?.[1]),
      soldOut: /สินค้าหมด/.test(card),
    });
  }
  return items;
}

function priceOf(s) {
  const n = Number(String(s ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Item page: <h1 class="title">, taxonomy tags (category, publisher), list / sell price, "product-body" with
// "<strong>LABEL</strong> : value<br />" lines, then the synopsis paragraphs and a "====" separated blurb.
function parseItem(html) {
  const title = clean(decodeEntities(html.match(/<h1 class="title">([\s\S]*?)<\/h1>/)?.[1]?.replace(/<[^>]+>/g, '') ?? ''));
  const nid = html.match(/<div id="node-(\d+)" class="node[^"]*full-node/)?.[1] ?? null;
  const terms = [...(html.match(/<ul class="taxonomy">([\s\S]*?)<\/ul>/)?.[1] ?? '').matchAll(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map((t) => ({ href: t[1], name: clean(decodeEntities(t[2]).replace(/^-\s*/, '')) }));
  const publisher = terms.find((t) => t.href.startsWith('/publisher/')) ?? null;
  const categories = terms.filter((t) => t.href.startsWith('/product/')).map((t) => t.name);
  const image = html.match(/<div class="main-product-image"><a href="([^"]+)"/)?.[1] ?? null;
  const barcode = html.match(/รหัสสินค้า \/ Barcode:\s*([0-9X-]+)/)?.[1] ?? null;
  const listPrice = priceOf(html.match(/uc-price-list uc-price"><span class="price-prefixes">ปกติ: <\/span>([^<]*)/)?.[1]);
  const bodyHtml = html.match(/<div class="product-body">([\s\S]*?)<\/div><div class="add-to-cart">/)?.[1] ?? html.match(/<div class="product-body">([\s\S]*?)<\/div>/)?.[1] ?? '';
  const text = htmlToText(bodyHtml.replace(/<li[^>]*>/gi, '\n• '));
  const fields = {};
  const synopsis = [];
  const blurb = [];
  let afterRule = false;
  for (const line of text.split('\n')) {
    const l = line.trim();
    if (!l) {
      if (!afterRule && synopsis.length && synopsis.at(-1) !== '') synopsis.push('');
      continue;
    }
    if (/^[=\-_*]{4,}$/.test(l)) {
      afterRule = true;
      continue;
    }
    const f = l.match(/^([^:：]{1,20}?)\s*[:：]\s*(.+)$/);
    if (f && /^(ISBN|เขียน|ผู้เขียน|ผู้แต่ง|เรื่อง|แปล|ผู้แปล|ภาพ|วาด|ผู้วาด|สำนักพิมพ์|อื่นๆ|จำนวนหน้า|ของแถม)$/.test(f[1].trim())) {
      fields[f[1].trim()] = clean(f[2]);
      continue;
    }
    (afterRule ? blurb : synopsis).push(l);
  }
  const names = (v) => (v ? v.split(/\s*[,/、&]\s*|\s+และ\s+/).map((x) => x.trim()).filter((x) => x && x.length <= 60) : []);
  return {
    title,
    nid,
    publisher,
    categories,
    image,
    barcode,
    listPrice,
    isbn: isbn13(fields.ISBN) ?? isbn13(barcode),
    authors: names(fields['เขียน'] ?? fields['ผู้เขียน'] ?? fields['ผู้แต่ง'] ?? fields['เรื่อง']),
    translators: names(fields['แปล'] ?? fields['ผู้แปล']),
    illustrators: names(fields['ภาพ'] ?? fields['วาด'] ?? fields['ผู้วาด']),
    pages: Number(fields['อื่นๆ']?.match(/(\d+)\s*หน้า/)?.[1] ?? fields['จำนวนหน้า']?.match(/(\d+)/)?.[1]) || null,
    bonus: fields['ของแถม'] ? names(fields['ของแถม']) : [],
    synopsis: synopsis.join('\n').replace(/\n{3,}/g, '\n\n').trim() || null,
    blurb: blurb.map((l) => l.replace(/^•\s*/, '')),
  };
}

// "<series> เล่ม 03", "<series> เล่ม 03 + ของแถม"
function parseTitle(title) {
  let t = clean(title) ?? '';
  let withBonus = false;
  t = t.replace(/\s*[+＋(]\s*ของแถม\s*\)?\s*$/, () => {
    withBonus = true;
    return '';
  });
  const m = t.match(/^(.*?)\s*เล่ม\s*0*(\d+)\s*(?:\((?:จบ|end)\))?\s*$/i);
  if (m) return { stem: clean(m[1]), volume: Number(m[2]), withBonus };
  return { stem: t, volume: null, withBonus };
}

// ---------- main ----------

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${Number.isFinite(MAX) ? `, max ${MAX}` : ''}`);
  status({ doing: 'Reading the phanpha listing', series: null, done: 0, total: 0 }, true);
  const listingHtml = await fetchText(LISTING);
  if (!listingHtml) throw new Error(`listing not readable: ${LISTING}`);
  const listed = parseListing(listingHtml);
  const take = listed.slice(0, MAX);
  console.log(`${listed.length} items on the Levon listing; reading ${take.length}`);

  const items = [];
  const dropped = {};
  for (const [i, it] of take.entries()) {
    status({ doing: 'Reading item pages', series: parseTitle(it.title).stem, done: i, total: take.length });
    const html = await fetchText(it.url);
    if (!html) {
      warn(`item page not readable: ${it.url} (${it.title})`);
      continue;
    }
    const p = parseItem(html);
    if (!p.publisher || !/^\/publisher\/levon/i.test(p.publisher.href)) {
      dropped[p.publisher?.name ?? 'no publisher tag'] = (dropped[p.publisher?.name ?? 'no publisher tag'] ?? 0) + 1;
      continue;
    }
    items.push({ listed: it, p });
    if ((i + 1) % 5 === 0) console.log(`  ${i + 1}/${take.length} item pages`);
  }
  for (const [name, n] of Object.entries(dropped)) warn(`${n} item(s) on the listing dropped: publisher tag "${name}", not Levon`);

  const doc = build(items);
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

function build(items) {
  const groups = new Map();
  for (const it of items) {
    const parsed = parseTitle(it.p.title ?? it.listed.title);
    const k = normKey(parsed.stem);
    if (!groups.has(k)) groups.set(k, { stem: parsed.stem, rows: [] });
    groups.get(k).rows.push({ ...it, parsed });
  }
  const seriesList = [];
  for (const { stem, rows } of groups.values()) {
    rows.sort((a, b) => (a.parsed.volume ?? 0) - (b.parsed.volume ?? 0));
    const latin = stem.match(/^([A-Za-z0-9][A-Za-z0-9 :'!?.&-]*[A-Za-z0-9])\s+[฀-๿]/)?.[1] ?? null;
    const s = {
      ref: `${KEY}:series:${sha1(normKey(stem)).slice(0, 12)}`,
      title: stem,
      original_title: latin,
      series_type: 'novel',
      genres: [],
      books: [],
      merchandise: [],
    };
    const seen = new Map();
    for (const r of rows) {
      const { p, parsed, listed } = r;
      const bonus = [...p.bonus];
      if (parsed.withBonus && !bonus.length) bonus.push('ของแถม (phanpha does not say which)');
      const book = {
        ref: `${KEY}:${p.isbn ?? `phanpha-${p.nid}`}`,
        title: parsed.volume != null ? `${parsed.stem} เล่ม ${parsed.volume}` : parsed.stem, // no zero padding, no "+ ของแถม" (bonus_items has it)
        volume_number: parsed.volume,
        item_type: 'novel',
        edition_type: 'regular',
        edition_notes: null,
        cover_url: null,
        synopsis: p.synopsis,
        price: p.listPrice ?? listed.listPrice,
        currency: 'THB',
        isbn: p.isbn,
        product_url: listed.url,
        publication_date: null,
        authors: p.authors,
        illustrators: p.illustrators,
        translators: p.translators,
        bonus_items: bonus,
      };
      if (parsed.volume == null) warn(`${book.ref}: no volume number in "${book.title}"`);
      if (!p.isbn) warn(`${book.ref}: no valid ISBN on the item page (${p.barcode ?? 'no barcode'})`);
      const dupKey = `${parsed.volume}`;
      if (parsed.volume != null && seen.has(dupKey)) {
        warn(`${book.ref}: second listing of ${stem} vol ${parsed.volume} (${seen.get(dupKey)}) skipped`);
        continue;
      }
      seen.set(dupKey, book.ref);
      s.books.push(book);
    }
    const vols = s.books.map((b) => b.volume_number).filter((v) => v != null);
    const max = Math.max(0, ...vols);
    const missing = [];
    for (let v = 1; v <= max; v++) if (!vols.includes(v)) missing.push(v);
    if (missing.length) warn(`series "${stem}": phanpha does not list vol ${missing.join(', ')}`);
    seriesList.push(s);
  }
  seriesList.sort((a, b) => a.title.localeCompare(b.title, 'th'));

  const all = seriesList.flatMap((s) => s.books);
  warn(`cover_url null on all ${all.length} books: phanpha.com's images are its own scans with a "phanpha.com" watermark across the cover (checked 7 FATES CHAKHO vol 3 and อันธพาลแห่งตระกูลเคานต์ vol 1: both scans with the watermark repeated over the cover); no other public source of Levon's flat covers`);
  warn(`series_type "novel" for every series: Korean web novels in translation (phanpha category "นวนิยายแปล"); Levon's announced comic licences are not on phanpha yet`);
  warn(`no genres: phanpha files every Levon title under "นวนิยาย / นวนิยายแปล" only`);
  warn(`publication_date null: phanpha shows only the date it added the item, not the publication date`);
  warn(`catalog from a retailer (phanpha.com), not from Levon: titles phanpha never stocked are missing (e.g. ผมแค่อยากเป็นพนักงานธรรมดา แต่ดันเกิดมามีชะตาเป็นร่างทรง, seen in Levon's own posts)`);
  if (all.some((b) => b.bonus_items.some((x) => /phanpha does not say/.test(x)))) warn(`bonus_items "ของแถม (phanpha does not say which)" where the title says "+ ของแถม" and the page names no item`);

  return {
    publisher: PUBLISHER,
    key: KEY,
    source: LISTING,
    generated_at: new Date().toISOString(),
    summary: {
      series: seriesList.length,
      books: all.length,
      merchandise: 0,
      with_cover: all.filter((b) => b.cover_url).length,
      with_isbn: all.filter((b) => b.isbn).length,
      with_synopsis: all.filter((b) => b.synopsis).length,
      series_with_genres: seriesList.filter((s) => s.genres.length).length,
      note: 'Korean web novels in Thai translation; source is the retailer phanpha.com (Levon has no own shop), covers withheld (watermarked).',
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
