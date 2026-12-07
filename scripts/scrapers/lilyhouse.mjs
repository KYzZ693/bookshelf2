#!/usr/bin/env node
// Lily House catalog scraper: https://lily-house.com, the publisher's own WooCommerce shop (yuri / GL novels,
// light novels and comics, English editions of Thai GL novels, goods).
//
// Usage:
//   node scripts/scrapers/lilyhouse.mjs                    crawl (cache first) and write scripts/data/lilyhouse.json
//   node scripts/scrapers/lilyhouse.mjs --offline          rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/lilyhouse.mjs --max 20           stop after 20 products (quick test)
//   node scripts/scrapers/lilyhouse.mjs --status <agent>   write .pipeline/agents/<agent>.json while running
//
// Source: the public WooCommerce Store API (no key): /wp-json/wc/store/v1/products?category=850 is the
// shop's own-brand category "lily house." (the shop also sells other publishers' yuri books; those are not
// read). 100 products a page; variable products (one listing, one variation per volume) read each variation
// from /wp-json/wc/store/v1/products/<variation id>. The odd "lowpr.php?sitemap" entries in robots.txt
// (SEO spam) are not followed; no sitemap is used.
// Product: name, SKU, price, categories (genre labels under "แนวหนังสือ"), images with srcset (cover width and
// shape are read from the srcset, no image download), description (synopsis above the separator; author,
// illustrator, translator and freebies below it).
// Pre-order listings ("(PRE) …", SKU PRE-…) duplicate the stock listing of the same book: the stock listing
// wins. English editions ("(English Version)") are their own series, titled as the shop writes them.
//
// Politeness: robots.txt read first and obeyed (User-agent * : Allow /), one request per 3.5 s, user agent
// "BookShelfImporter/1.0 (catalog sync)". 401/403/429 or a challenge page stops the host and writes a
// question for the coordinator. Network errors and 5xx are retried and never cached.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'lilyhouse';
const PUBLISHER = 'Lily House';
const SOURCE = 'https://lily-house.com';
const CATEGORY_ID = 850; // "lily house." (slug lily-house): the publisher's own titles
const GENRE_PARENT_ID = 535; // "แนวหนังสือ": genre categories
const NOT_GENRES = new Set([1495]); // "Series" (a shop grouping)
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const MIN_INTERVAL_MS = 3500;
const MIN_COVER_WIDTH = 300;
const QUESTION_PREFIX = 'cb';
// Japanese authors credited in the shop's own titles (Thai or Latin spelling as the shop writes them).
const JAPANESE_AUTHORS = /อิโนริ|โทชิโซ|Toushizo|โยมิ\s*ฮิราซากะ|อุสะ\s*นาราฮารุ|โคซาเมะ\s*ทามาโอกิ|อาซาคุระ\s*เนรุ/i;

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


// ---------- WooCommerce Store API ----------

const API = `${SOURCE}/wp-json/wc/store/v1`;

async function fetchJson(url) {
  const t = await fetchText(url);
  if (t == null) return null;
  try {
    return JSON.parse(t);
  } catch {
    warn(`not JSON: ${url}`);
    return null;
  }
}

const priceOf = (prices) => {
  if (!prices) return null;
  const unit = 10 ** (Number(prices.currency_minor_unit) || 0);
  const v = Number(prices.regular_price || prices.price);
  return Number.isFinite(v) && v > 0 ? Math.round((v / unit) * 100) / 100 : null;
};

/** Width and shape of a WordPress image from its srcset ("…-300x428.jpg 300w" entries); no download. */
function imageShape(img) {
  if (!img?.src) return null;
  const entries = String(img.srcset ?? '')
    .split(/,\s*/)
    .map((e) => e.trim().match(/^(\S+)\s+(\d+)w$/))
    .filter(Boolean)
    .map((m) => ({ url: m[1], w: Number(m[2]), dims: m[1].match(/-(\d+)x(\d+)\.\w+$/) }));
  const width = entries.length ? Math.max(...entries.map((e) => e.w)) : null;
  // Aspect from the resized copies; square ones are thumbnail crops and say nothing about the original.
  const ratios = entries.filter((e) => e.dims && e.dims[1] !== e.dims[2]).map((e) => Number(e.dims[2]) / Number(e.dims[1]));
  const ratio = ratios.length ? ratios.sort((a, b) => a - b)[Math.floor(ratios.length / 2)] : null;
  return { width, ratio };
}

// ---------- names ----------

const PREFIX_TAGS = [
  [/\(\s*pre-?\s*order\s*\)|\(\s*pre\s*\)|\[\s*pre\s*\]/gi, 'pre'],
  [/\(\s*comic\s*\)/gi, 'comic'],
  [/\(\s*big\s*set\s*\)/gi, 'bigset'],
  [/\(\s*box\s*-?\s*set\s*\)|^\s*box\s*-?\s*set\s+/gi, 'boxset'],
  [/\(\s*set\s*\)|^\s*set\s+/gi, 'set'],
  [/\(\s*set\s*ของที่ระลึก\s*\)|ชุดของที่ระลึก|gift\s*set/gi, 'goodsset'],
  [/\(\s*english\s*-?\s*version\s*\)/gi, 'english'],
  [/\(\s*revised\s*\)/gi, 'revised'],
  [/\blimited\s*edition\b/gi, 'limited'],
  [/\[\s*lily\s*house\.?\s*\]|\(\s*lily\s*house\.?\s*\)/gi, 'brand'],
];

function parseName(raw) {
  let t = ` ${decodeEntities(raw).replace(/[‘’]/g, '’')} `;
  const flags = new Set();
  for (const [re, flag] of PREFIX_TAGS) {
    if (re.test(t)) {
      flags.add(flag);
      t = t.replace(re, ' ');
    }
  }
  t = t.replace(/\s+/g, ' ').trim();
  let volume = null;
  let range = null;
  let omnibus = false;
  let subtitle = null;
  let m;
  const done = (stemPart) => (t = stemPart);
  if ((m = t.match(/\(?\s*(?:เล่ม|vol\.?)\s*(\d+)\s*[-–]\s*(\d+)\s*\)?/i)) || (m = t.match(/\s(\d+)\s*[-–]\s*(\d+)\s*$/)) || (m = t.match(/\s(\d+)\s*และ\s*(\d+)\s*$/))) {
    range = `${m[1]}-${m[2]}`;
    done(t.slice(0, m.index));
  } else if ((m = t.match(/ฉบับรวมเล่ม\s*(\d+)/))) {
    volume = Number(m[1]);
    omnibus = true;
    done(t.slice(0, m.index));
  } else if ((m = t.match(/\sเล่ม(ต้น|ปลาย)\s*$/))) {
    volume = m[1] === 'ต้น' ? 1 : 2;
    done(t.slice(0, m.index));
  } else if ((m = t.match(/เล่ม\s*(\d+(?:\.\d+)?)/))) {
    volume = Number(m[1]);
    const after = clean(t.slice(m.index + m[0].length).replace(/\(\s*จบ\s*\)/g, ''));
    let before = t.slice(0, m.index).trim();
    const paren = before.match(/\s*\(([^()]*)\)\s*$/);
    if (paren) {
      subtitle = paren[1];
      before = before.slice(0, paren.index);
    }
    if (after) subtitle = clean(after.replace(/^\(|\)$/g, ''));
    done(before);
  } else if ((m = t.match(/\s(\d{1,2}(?:\.\d)?)\s*(?:\(\s*จบ\s*\))?\s*(\([^()]*\))?\s*$/)) && Number(m[1]) <= 60 && t.slice(0, m.index).trim()) {
    volume = Number(m[1]);
    if (m[2]) subtitle = m[2].slice(1, -1);
    done(t.slice(0, m.index));
  }
  t = t.replace(/\(\s*จบ\s*\)|เล่มจบ/g, ' ');
  const stem = t.replace(/^[\s\-–:|/#+,·]+|[\s\-–:|/#+,·]+$/g, '').replace(/\s+/g, ' ').trim();
  return { stem, volume, range, omnibus, subtitle, flags };
}

// ---------- description ----------

const FIELD_RE = /^\s*([^:：\n]{1,40}?)\s*[:：]\s*(.*)$/;
const NOTICE_RE = /จัดส่ง|shipping|ship\b|pre-?\s*order|ปิดพรี|เปิดพรี|พรีออเดอร์|ราคา|THB|บาท|ทดลองอ่าน|รอบสต็อก|worldwide|หมดแล้วหมดเลย|สินค้ารายการนี้|สินค้ามีจำนวนจำกัด|^\.$|^tw\b|^cw\b|trigger warning|content warning/i;

function roleOf(label) {
  const l = label.toLowerCase().replace(/\s+/g, '');
  if (/แปล|translat/.test(l)) return 'translators';
  const story = /นักเขียน|ผู้แต่ง|เขียนโดย|ผู้เขียน|เรื่องโดย|เนื้อเรื่อง|^เรื่อง|author|writer|story/.test(l);
  const art = /ผู้วาด|นักวาด|ภาพ|illustrat|artist|art$/.test(l);
  if (story && art) return 'both';
  if (story) return 'authors';
  if (art) return 'illustrators';
  if (/ของแถม|freebie|bonus|พิเศษเฉพาะรอบ/.test(l)) return 'bonus';
  if (/isbn/.test(l)) return 'isbn';
  return null;
}

function readDescription(html) {
  const out = { synopsis: null, authors: [], illustrators: [], translators: [], bonus: [], isbn: null };
  if (!html) return out;
  const src = String(html).replace(/<!--[\s\S]*?-->/g, '');
  const sepAt = src.search(/<hr[^>]*>/i);
  const head = sepAt >= 0 ? src.slice(0, sepAt) : src;
  const tail = sepAt >= 0 ? src.slice(sepAt) : src;
  // Fields (label : value); a label with an empty value is followed by a <ul> list (freebies).
  const tailLines = htmlToText(tail.replace(/<li[^>]*>/gi, '\n• ')).split('\n');
  let listFor = null;
  for (const line of tailLines) {
    const l = line.trim();
    if (!l) continue;
    if (l.startsWith('•')) {
      const item = clean(l.slice(1));
      if (item && listFor === 'bonus') out.bonus.push(item);
      continue;
    }
    const bare = l.replace(/^[^\p{L}\p{N}]+/u, '');
    // Credits are sometimes written without a colon: "เรื่อง อาซาคุระ เนรุ", "ภาพ ชิงุสะ มิโนริ".
    const f = bare.match(FIELD_RE) ?? bare.match(/^(เรื่องและภาพ|เรื่อง|ภาพ|แปล)\s+([^\s:：].{1,40})$/);
    listFor = null;
    if (!f) continue;
    const role = roleOf(f[1]);
    const value = clean(f[2]);
    if (!role) continue;
    if (role === 'bonus') {
      if (value) out.bonus.push(...value.split(/\s*[/,]\s*/).filter(Boolean));
      else listFor = 'bonus';
      continue;
    }
    if (role === 'isbn') {
      out.isbn = isbn13(value);
      continue;
    }
    if (!value) continue;
    const names = value.split(/\s*[,/、&]\s*|\s+และ\s+|\s+and\s+/i).map((x) => x.trim()).filter((x) => x && x.length <= 60);
    if (role === 'both') {
      out.authors.push(...names);
      out.illustrators.push(...names);
    } else out[role].push(...names);
  }
  // Synopsis: the text above the separator without shop notices (or, with no separator, the non-field lines).
  const lines = htmlToText(sepAt >= 0 ? head : src).split('\n');
  const syn = [];
  for (const line of lines) {
    const l = line.trim();
    if (!l) {
      if (syn.length && syn.at(-1) !== '') syn.push('');
      continue;
    }
    if (sepAt < 0 && FIELD_RE.test(l) && roleOf(l.match(FIELD_RE)[1])) continue;
    if (/^(เรื่องและภาพ|เรื่อง|ภาพ|แปล)\s+[^\s:：].{1,40}$/.test(l)) continue;
    if (NOTICE_RE.test(l) && l.length < 160) continue;
    if (/^(?:ขนาด|จำนวนหน้า|size|pages?|สำนักพิมพ์|สนพ)\s*[:：]/i.test(l)) continue;
    syn.push(l);
  }
  const text = syn.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  out.synopsis = text.length >= 40 ? text : null;
  const isbnAny = String(html).match(/ISBN[^0-9]{0,10}(97[89][\d-]{10,14})/i);
  if (!out.isbn && isbnAny) out.isbn = isbn13(isbnAny[1]);
  for (const k of ['authors', 'illustrators', 'translators', 'bonus']) out[k] = [...new Set(out[k])].slice(0, 30);
  return out;
}

// ---------- classification ----------

const MERCH_RULES = [
  ['acrylic_stand', /อะคริลิค|อะคริลิก|แสตนดี้|standee|acrylic\s*stand/i],
  ['keychain', /พวงกุญแจ|keychain|key\s*ring/i],
  ['postcard', /โปสการ์ด|postcard/i],
  ['bookmark', /ที่คั่น|bookmark/i],
  ['collectible', /เข็มกลัด|\bpin\b|sticker|สติ๊กเกอร์|สติกเกอร์|badge/i],
  ['art_collection', /photo\s*book|โฟโต้บุ๊ก|art\s*book|อาร์ตบุ๊ก/i],
  ['character_goods', /ชุดของที่ระลึก|ของที่ระลึก|gift\s*set|merch/i],
];
const BUNDLE_OF_TITLES_RE = /เซ็ทรวมหนังสือ|set of \d+ (?:newly )?(?:released )?books|ชุดการ์ตูน.*\d+\s*เล่ม/i;

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${MAX !== Infinity ? `, max ${MAX}` : ''}`);
  status({ doing: 'Reading the shop API', done: 0, total: 0 }, true);
  const cats = (await fetchJson(`${API}/products/categories?per_page=100`)) ?? [];
  const genreCats = new Map(cats.filter((c) => c.parent === GENRE_PARENT_ID && !NOT_GENRES.has(c.id)).map((c) => [c.id, decodeEntities(c.name)]));
  if (!genreCats.size) warn('genre categories not readable: genres left empty');
  const products = [];
  for (let page = 1; page <= 50 && products.length < MAX; page++) {
    const list = await fetchJson(`${API}/products?category=${CATEGORY_ID}&per_page=100&page=${page}`);
    if (!Array.isArray(list)) {
      warn(`products page ${page} not readable`);
      break;
    }
    products.push(...list);
    status({ done: products.length, total: products.length });
    if (list.length < 100) break;
  }
  const take = products.slice(0, MAX);
  console.log(`${products.length} products in category ${CATEGORY_ID}; using ${take.length}`);

  // Variations of variable book products (one per volume).
  status({ doing: 'Reading variations', done: 0, total: take.length }, true);
  for (const p of take) {
    p._variations = [];
    if (p.type !== 'variable' || !p.variations?.length) continue;
    if ((p.categories ?? []).some((c) => c.slug === 'merch')) continue; // goods: one item whatever the colour / size
    for (const v of p.variations) {
      const vj = await fetchJson(`${API}/products/${v.id}`);
      if (vj) p._variations.push({ ...vj, _label: v.attributes.map((a) => a.value).join(' ') });
      else warn(`variation ${v.id} of ${p.id} not readable`);
    }
  }

  const doc = build(take, genreCats);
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

function build(products, genreCats) {
  const skipped = {};
  const skip = (why, n = 1) => (skipped[why] = (skipped[why] ?? 0) + n);
  const rows = []; // books, before de-duplication
  const merch = [];
  const coverOf = (p, notes) => {
    const img = p.images?.[0];
    if (!img) return { url: null, note: 'no image' };
    const shape = imageShape(img);
    if (!shape?.width) return { url: null, note: 'image size unknown' };
    if (shape.width < MIN_COVER_WIDTH) return { url: null, note: `only ${shape.width}px wide` };
    if (shape.ratio && (shape.ratio < 1.3 || shape.ratio > 1.75)) return { url: null, note: `image shape ${shape.ratio.toFixed(2)} is not a single flat cover (set photo / promo)` };
    if (!shape.ratio) notes.push('cover shape unknown (no resized copies)');
    return { url: img.src, note: null };
  };

  for (const p of products) {
    const name = clean(decodeEntities(p.name));
    const catSlugs = new Set((p.categories ?? []).map((c) => c.slug));
    const genres = (p.categories ?? []).filter((c) => genreCats.has(c.id)).map((c) => genreCats.get(c.id));
    const parsed = parseName(name);
    const desc = readDescription(p.description || p.short_description);
    const base = { p, name, parsed, desc, genres, catSlugs, sku: clean(p.sku) ?? '' };
    if (BUNDLE_OF_TITLES_RE.test(name)) {
      skip('bundle of different titles (sold one by one)');
      warn(`${KEY}:${p.id}: bundle of different titles skipped: ${name}`);
      continue;
    }
    const isMerchCat = catSlugs.has('merch');
    const bookSet = /big\s*set|box\s*-?\s*set/i.test(name);
    if (parsed.flags.has('goodsset') || (isMerchCat && !bookSet)) {
      const type = MERCH_RULES.find(([, re]) => re.test(name))?.[0] ?? 'other';
      merch.push({ ...base, merchType: type });
      continue;
    }
    if (p._variations?.length) {
      for (const v of p._variations) {
        const vol = Number(String(v._label).match(/(\d+(?:\.\d+)?)/)?.[1]);
        rows.push({ ...base, v, parsed: { ...parsed, range: null, volume: Number.isFinite(vol) ? vol : null }, variation: v._label });
      }
      continue;
    }
    rows.push(base);
  }

  // Pre-order listings and duplicate-language listings of the same book: keep one (stock listing first).
  const isPre = (r) => r.parsed.flags.has('pre') || /^PRE-/i.test(r.sku);
  const baseSku = (r) => r.sku.replace(/^PRE-/i, '').replace(/-\d+$/, '').toUpperCase();
  const titleKey = (r) => `${normKey(r.parsed.stem)}|${r.parsed.volume ?? ''}|${r.parsed.range ?? ''}|${[...r.parsed.flags].filter((f) => !['pre', 'comic', 'brand'].includes(f)).sort().join(',')}|${r.variation ?? ''}`;
  const keep = new Map();
  const better = (a, b) => (isPre(a) !== isPre(b) ? !isPre(a) : /^PRE-/i.test(a.sku) !== /^PRE-/i.test(b.sku) ? !/^PRE-/i.test(a.sku) : a.p.id > b.p.id);
  for (const r of rows) {
    const k = titleKey(r);
    const cur = keep.get(k);
    if (!cur) keep.set(k, r);
    else {
      skip('pre-order / duplicate listing of a book listed again');
      if (better(r, cur)) keep.set(k, r);
    }
  }
  let books = [...keep.values()];
  // A pre-order listing whose SKU names a stock listing of the same series (title written differently).
  const stockBySku = new Map(books.filter((r) => !isPre(r) && r.sku).map((r) => [baseSku(r), r]));
  books = books.filter((r) => {
    if (!isPre(r) || !r.sku) return true;
    const stock = stockBySku.get(baseSku(r));
    if (stock && normKey(stock.parsed.stem) === normKey(r.parsed.stem)) {
      skip('pre-order / duplicate listing of a book listed again');
      return false;
    }
    return true;
  });
  // A pre-order listing with the very same synopsis as a stock listing (the volume number left out of the
  // pre-order name, e.g. "(PRE) … (ค่ำคืนเร่าร้อนที่โรงแรม)" = "… 7 (ค่ำคืนเร่าร้อนที่โรงแรม)").
  const synKey = (r) => (r.desc.synopsis ? r.desc.synopsis.replace(/\s+/g, ' ').slice(0, 300) : null);
  const editionFlags = (r) => [...r.parsed.flags].filter((f) => !['pre', 'comic', 'brand'].includes(f)).sort().join(',');
  const stockBySyn = new Map(books.filter((r) => !isPre(r) && synKey(r)).map((r) => [synKey(r), r]));
  books = books.filter((r) => {
    if (!isPre(r) || !synKey(r) || r.variation) return true;
    const stock = stockBySyn.get(synKey(r));
    // Same edition only: "Cranium (English Version)" and "Cranium (Revised) (English Version)" share a synopsis.
    if (stock && !stock.variation && editionFlags(stock) === editionFlags(r) && normKey(stock.parsed.stem).startsWith(normKey(r.parsed.stem).slice(0, 12))) {
      skip('pre-order / duplicate listing of a book listed again');
      return false;
    }
    return true;
  });

  // Types: comics; light novels; novels. A novel series is a light novel when the shop files it under Light
  // Novel, when the publisher's own text calls it one ("ไลท์โนเวล"), or when it is a translated Japanese novel
  // (author credited under a Japanese name; the list below is every Japanese author in the shop's credits).
  // Chinese web novels, Korean, Western and Thai novels stay "novel".
  for (const r of books) {
    const comic = r.parsed.flags.has('comic') || ['manga', 'comic-stock', 'comic-thai', 'webtoon', 'pre-order-manga'].some((s) => r.catSlugs.has(s));
    r.type = comic ? 'manga' : 'novel';
    const text = `${r.p.short_description ?? ''} ${r.p.description ?? ''}`;
    const people = [...r.desc.authors, ...r.desc.illustrators].join(' | ');
    r.lnHint = !comic && (r.catSlugs.has('light-novel') || /ไลท์โนเวล|light\s*novel/i.test(text) || JAPANESE_AUTHORS.test(people));
  }

  // A set / box set listed outside the comic categories takes the type of the plain-volume series with the same title.
  const typesByStem = new Map();
  for (const r of books) if (!['set', 'boxset', 'bigset'].some((f) => r.parsed.flags.has(f))) typesByStem.set(normKey(r.parsed.stem), new Set([...(typesByStem.get(normKey(r.parsed.stem)) ?? []), r.type]));
  for (const r of books) {
    const t = typesByStem.get(normKey(r.parsed.stem));
    if (['set', 'boxset', 'bigset'].some((f) => r.parsed.flags.has(f)) && t && t.size === 1 && !t.has(r.type)) {
      warn(`${KEY}:${r.p.id}: set listing filed as ${[...t][0]} (the series with the same title) instead of ${r.type}: ${r.name}`);
      r.type = [...t][0];
    }
  }

  // Series: type + language + normalised stem.
  const groups = new Map();
  for (const r of books) {
    const english = r.parsed.flags.has('english');
    const k = `${r.type}|${english ? 'en' : 'th'}|${normKey(r.parsed.stem)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const lnSeries = [];
  const seriesList = [];
  let trailingVolumes = 0;
  for (const members of groups.values()) {
    const english = members[0].parsed.flags.has('english');
    let type = members[0].type;
    if (type === 'novel' && members.some((r) => r.lnHint)) {
      type = 'light_novel';
      lnSeries.push(members[0].parsed.stem);
    }
    const stem = members.slice().sort((a, b) => a.parsed.stem.length - b.parsed.stem.length)[0].parsed.stem;
    const title = english ? `${stem} (English Version)` : stem;
    const genreCount = new Map();
    for (const r of members) for (const g of r.genres) genreCount.set(g, (genreCount.get(g) ?? 0) + 1);
    const genres = [...genreCount.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
    const regularVolumes = new Set(members.filter((r) => !r.parsed.range && r.parsed.volume != null && !['set', 'boxset', 'bigset', 'limited'].some((f) => r.parsed.flags.has(f))).map((r) => r.parsed.volume));
    const s = { ref: `${KEY}:series:${sha1(`${type}|${english}|${normKey(stem)}`).slice(0, 12)}`, title, original_title: null, series_type: type, genres: [...genres, "Girls' Love"], books: [], merchandise: [] };
    for (const r of members) {
      const { parsed, desc, p } = r;
      const v = r.v ?? null;
      const notes = [];
      let edition = 'regular';
      if (parsed.flags.has('limited')) {
        edition = 'limited';
        notes.push('Limited edition');
      }
      if (parsed.flags.has('set')) {
        if (edition === 'regular') edition = 'special';
        notes.push('Set');
      }
      if (parsed.flags.has('boxset') || parsed.flags.has('bigset')) {
        edition = 'boxset';
        notes.push(parsed.flags.has('bigset') ? 'Big Set' : 'Boxset');
      }
      if (parsed.omnibus) {
        if (edition === 'regular') edition = 'other';
        notes.push('ฉบับรวมเล่ม');
      }
      if (parsed.flags.has('revised')) {
        if (edition === 'regular') edition = 'other';
        notes.push('Revised');
      }
      if (english) notes.push('English edition');
      if (parsed.range) {
        notes.push(`เล่ม ${parsed.range}`);
        const [a, z] = parsed.range.split('-').map(Number);
        const covered = Array.from({ length: z - a + 1 }, (_, k) => a + k).every((x) => regularVolumes.has(x));
        if (edition === 'regular' && covered) {
          skip('set of volumes that are also sold one by one');
          continue;
        }
        if (edition === 'regular') edition = 'boxset';
      }
      if (parsed.subtitle && !parsed.range) notes.push(parsed.subtitle);
      const ref = `${KEY}:${v ? v.id : p.id}`;
      const coverNotes = [];
      const cover = coverOf(v?.images?.length ? v : p, coverNotes);
      let coverUrl = cover.url;
      if (coverUrl && edition !== 'regular' && edition !== 'other' && !/cover|ปก|front/i.test(decodeURIComponent(coverUrl))) {
        warn(`${ref}: cover_url null (${edition} edition, first image is likely a set photo) ${r.name}`);
        coverUrl = null;
      } else if (!coverUrl) warn(`${ref}: cover_url null (${cover.note}) ${r.name}`);
      for (const n of coverNotes) warn(`${ref}: ${n} ${r.name}`);
      if (parsed.volume != null && !/เล่ม/.test(r.name) && !parsed.omnibus && !v) trailingVolumes++;
      let displayTitle = clean(
        (v ? `${r.name.replace(/\s*\d+\s*[-–]\s*\d+\s*$/, '')} ${r.variation}` : r.name)
          .replace(/\(\s*pre-?\s*order\s*\)|\(\s*pre\s*\)/gi, ' ')
          .replace(/\(\s*comic\s*\)/gi, ' '),
      );
      // "(SET) X" / "(BOXSET) X" / "(Big Set) X" / "SET X": the edition is in edition_type; keep the label as a suffix.
      const lead = displayTitle.match(/^(?:\(\s*(set|box\s*-?\s*set|big\s*set)\s*\)|(set|box\s*-?\s*set)\s+)\s*/i);
      if (lead && displayTitle.length > lead[0].length) displayTitle = `${displayTitle.slice(lead[0].length)} (${(lead[1] ?? lead[2]).replace(/\s+/g, ' ')})`;
      s.books.push({
        ref,
        title: displayTitle,
        volume_number: parsed.range ? null : parsed.volume,
        item_type: type,
        edition_type: edition,
        edition_notes: notes.length ? [...new Set(notes)].join(' · ') : null,
        cover_url: coverUrl,
        synopsis: desc.synopsis,
        price: priceOf(v?.prices ?? p.prices),
        currency: 'THB',
        isbn: desc.isbn,
        product_url: p.permalink,
        publication_date: null,
        authors: desc.authors,
        illustrators: desc.illustrators,
        translators: desc.translators,
        bonus_items: desc.bonus,
      });
    }
    if (!s.books.length) continue;
    // The shop often leaves the number out of the first volume's name: one unnumbered book per edition in a series
    // whose numbered volumes start at 2 is volume 1.
    const numberedVols = s.books.filter((x) => x.volume_number != null && x.edition_type === 'regular').map((x) => x.volume_number);
    if (numberedVols.length && Math.min(...numberedVols) === 2) {
      for (const ed of ['regular', 'special']) {
        const un = s.books.filter((x) => x.edition_type === ed && x.volume_number == null && !/เล่ม\s*\d+\s*[-–]/.test(x.edition_notes ?? ''));
        if (un.length !== 1) continue;
        un[0].volume_number = 1;
        warn(`${un[0].ref}: no volume number in "${un[0].title}"; read as volume 1 (the series' other volumes start at 2)`);
      }
    }
    s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || (a.edition_type === 'regular' ? -1 : 1) - (b.edition_type === 'regular' ? -1 : 1) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
    seriesList.push(s);
  }

  // Goods: duplicate-language listings (same SKU) once; attach to the series the name mentions.
  const seenMerch = new Set();
  for (const r of merch.sort((a, b) => /[฀-๿]/.test(b.name) - /[฀-๿]/.test(a.name) || a.p.id - b.p.id)) {
    if (r.sku && seenMerch.has(r.sku.toUpperCase())) {
      skip('goods listed twice (Thai and English name, same SKU)');
      continue;
    }
    if (r.sku) seenMerch.add(r.sku.toUpperCase());
    const hay = normKey(r.name);
    let best = null;
    for (const s of seriesList) {
      const k = normKey(s.title.replace(/\s*\(English Version\)$/, ''));
      if (k.length >= 4 && hay.includes(k) && (!best || k.length > normKey(best.title).length)) best = s;
    }
    if (!best) {
      const title = clean(r.name.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')) || r.name;
      best = seriesList.find((s) => s.series_type === 'other' && normKey(s.title) === normKey(title));
      if (!best) {
        best = { ref: `${KEY}:series:goods-${r.p.id}`, title, original_title: null, series_type: 'other', genres: [], books: [], merchandise: [] };
        seriesList.push(best);
      }
    }
    const img = r.p.images?.[0]?.src ?? null;
    if (!img) warn(`${KEY}:${r.p.id}: goods without an image: ${r.name}`);
    best.merchandise.push({
      ref: `${KEY}:${r.p.id}`,
      title: r.name,
      merch_type: r.merchType,
      description: htmlToText(r.p.short_description || r.p.description) || null,
      image_url: img,
      price: priceOf(r.p.prices),
      currency: 'THB',
      product_url: r.p.permalink,
    });
  }
  const goodsOwn = seriesList.filter((s) => s.series_type === 'other').length;
  if (goodsOwn) warn(`${goodsOwn} goods without a matching book series kept as series of type "other" (brand goods: hats, bags, pins, book covers)`);

  // Owner (7 Dec 2026): these are Lily House's own; the Phoenix Next shop also sells them (codes LNLH… / MGLH…), and
  // the Phoenix Next importer now skips those codes. Both novels carry Lily House "LN" codes: light novels. (The
  // manga of กระจอกอย่างแกยังไงก็แพ้จอมมาร is Phoenix Next's own and stays there.)
  const OWN_LN = new Set(['กระจอกอย่างแกยังไงก็แพ้จอมมาร', 'โปรดรังแกฉันทีคุณนางร้าย'].map(normKey));
  for (const s of seriesList) {
    if (!OWN_LN.has(normKey(s.title)) || s.series_type === 'light_novel') continue;
    s.series_type = 'light_novel';
    for (const b of s.books) if (b.item_type === 'novel') b.item_type = 'light_novel';
    warn(`"${s.title}": light_novel (Lily House LN product code, owner 7 Dec)`);
  }

  seriesList.sort((a, b) => a.title.localeCompare(b.title, 'th'));
  if (lnSeries.length) warn(`light_novel (not novel) for ${lnSeries.length} series (shop Light Novel category, called ไลท์โนเวล by the publisher, or a translated Japanese novel); Chinese, Korean, Western and Thai novels are "novel": ${lnSeries.join(' | ')}`);
  if (trailingVolumes) warn(`${trailingVolumes} volume numbers read from a trailing number in the title ("ธาราคั่งแค้น ฉันท์แสนหมื่นชัง 4"), the shop's usual way of writing volumes`);
  warn(`genre "Girls' Love" added to every book series (yuri / GL publisher); the other genres are the shop's own Thai category labels`);
  warn(`English editions ("(English Version)", English translations of Thai GL novels) are their own series titled "<English title> (English Version)", edition_notes "English edition"`);
  warn(`publisher name "Lily House": the shop styles it "lily house." (logo / category name); descriptions write "Lilyhouse", "Lily house." and "ลิลลี่เฮ้าส์"`);

  // The same synopsis on books of different series is a copy-paste slip on the shop: flag it, keep both.
  const bySynopsis = new Map();
  for (const s of seriesList) for (const b of s.books) {
    if (!b.synopsis) continue;
    const k = b.synopsis.replace(/\s+/g, ' ').slice(0, 300);
    if (!bySynopsis.has(k)) bySynopsis.set(k, []);
    bySynopsis.get(k).push({ s, b });
  }
  for (const hits of bySynopsis.values()) {
    if (new Set(hits.map((h) => h.s.ref)).size < 2) continue;
    warn(`same synopsis on books of different series (likely copied by mistake on the shop; kept as written): ${hits.map((h) => `${h.b.ref} ${h.b.title}`).join(' | ')}`);
  }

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
      with_isbn: all.filter((b) => b.isbn).length,
      with_synopsis: all.filter((b) => b.synopsis).length,
      series_with_genres: seriesList.filter((s) => s.genres.length).length,
      english_edition_books: all.filter((b) => /English edition/.test(b.edition_notes ?? '')).length,
      skipped,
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
