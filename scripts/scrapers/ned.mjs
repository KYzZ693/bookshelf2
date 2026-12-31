#!/usr/bin/env node
// NED Comics (Nation International Edutainment PCL) catalog scraper: https://www.nejavu.com, NINE's own shop.
//
// Usage:
//   node scripts/scrapers/ned.mjs                    crawl (cache first) and write scripts/data/ned.json
//   node scripts/scrapers/ned.mjs --offline          rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/ned.mjs --max 20           stop after 20 product pages (quick test)
//   node scripts/scrapers/ned.mjs --status <agent>   write .pipeline/agents/<agent>.json while running
//
// Discovery:
//   1. the shop's publisher filter /filters/publisher/13 ("NED COMICS"; 24 cards a page, ?offset=<page>);
//   2. the /light-novel listing (a NED novel filed under another publisher id would show up there);
//   3. the "หนังสือที่อยู่ในซีรี่ส์เดียวกัน" strip of every NED product page (volumes no longer listed).
// nejavu also sells DEX, First Page Pro, Lily House, Bookato and others under <prefix>-<ISBN> codes: only
// product pages whose สำนักพิมพ์ row says NED COMICS are kept, everything else is counted and dropped.
// Product page: title, รหัสสินค้า, ISBN, ซีรี่ส์, หมวดหมู่ (genre), ผู้เขียน, price, synopsis tab and the
// gallery (first image = front cover, /media/products/<code>/<code>.jpg; width read from the file header).
//
// Politeness: robots.txt is read first and obeyed (User-agent * : Allow /; only AI-training bots are
// disallowed), one request per 4 s, user agent "BookShelfImporter/1.0 (catalog sync)". The site is behind
// Cloudflare: a challenge page, 401, 403 or 429 stops every request to the host and writes a question
// file for the coordinator; nothing works around it. Network errors and 5xx are retried and never cached.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'ned';
const PUBLISHER = 'NED Comics';
const SOURCE = 'https://www.nejavu.com';
const PUBLISHER_ID = 13; // /filters/publisher/13 = "NED COMICS"
const NED_PUBLISHER_RE = /^NED\s*COMICS?$/i;
// NED's own imprints, imported under NED Comics as their own series (coordinator, question cb-1); the imprint
// name goes to the series' `imprint` and to each book's edition_notes. เนชั่นบุ๊คส์ stays out.
const NED_IMPRINT_RE = /^NED\s*PASTELS(?:\s*BL)?$/i;
const imprintName = (name) => String(name).toUpperCase().replace(/\s+/g, ' ').trim();
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const MIN_INTERVAL_MS = 4000; // recon: keep >= 4 s on nejavu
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

// ---------- nejavu pages ----------

const productUrl = (code) => `${SOURCE}/product/${code}`;
/** Product code as the shop links it; a stray Thai mark in a link ("ฺBAO-001") is dropped for the ref. */
const cleanCode = (code) => String(code).normalize('NFC').replace(/[^A-Za-z0-9._-]/g, '');

/** Cards of a listing page: [{ code, title }] and the total ("จาก N รายการ"). */
function parseListing(html) {
  const total = Number((html.match(/จาก\s*([\d,]+)\s*รายการ/)?.[1] ?? '').replace(/,/g, '')) || null;
  const start = html.indexOf('book-list');
  const end = html.indexOf('ps-pagination', start);
  const part = start >= 0 ? html.slice(start, end > start ? end : undefined) : html;
  const items = [];
  const seen = new Set();
  for (const m of part.matchAll(/<a href="https:\/\/www\.nejavu\.com\/product\/([^"]+)" target="_self">\s*<h5 class="detail-title">([\s\S]*?)<\/h5>/g)) {
    let code = m[1];
    try {
      code = decodeURIComponent(code);
    } catch {}
    if (seen.has(code)) continue;
    seen.add(code);
    items.push({ code, title: clean(htmlToText(m[2])) });
  }
  return { total, items };
}

/** Label rows of the product tables: label -> { text, links: [{ href, text }] } (first occurrence wins). */
function detailRows(html) {
  const rows = new Map();
  for (const m of html.matchAll(/<p><strong>([^<]{1,40})<\/strong><\/p>\s*<\/div>\s*<div class="dim-8">\s*<p[^>]*>([\s\S]*?)<\/p>/g)) {
    const label = clean(decodeEntities(m[1]));
    if (rows.has(label)) continue;
    const links = [...m[2].matchAll(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((a) => ({ href: decodeEntities(a[1]), text: clean(htmlToText(a[2])) }));
    rows.set(label, { text: clean(htmlToText(m[2])), links });
  }
  return rows;
}

function parseProduct(html, url) {
  const rows = detailRows(html);
  const title = clean(htmlToText(html.match(/<h4><strong>([\s\S]*?)<\/strong>/)?.[1] ?? '')) || clean(decodeEntities(html.match(/<meta property="og:title" content="([^"]*)"/)?.[1] ?? ''));
  if (!title) return null;
  const cat = rows.get('หมวดหมู่');
  const topLink = cat?.links.find((l) => !/\/filters\/categories\//.test(l.href)) ?? null;
  const genres = (cat?.links ?? []).filter((l) => /\/filters\/categories\//.test(l.href)).map((l) => l.text).filter(Boolean);
  const seriesLink = rows.get('ซีรี่ส์')?.links[0] ?? null;
  const pub = rows.get('สำนักพิมพ์');
  const credits = (label) => (rows.get(label)?.links.length ? rows.get(label).links.map((l) => l.text) : rows.get(label)?.text ? [rows.get(label).text] : []).filter(Boolean);
  const synBlock = html.match(/<div class="tab-pane fade in active show" id="home">\s*<div class="p-2">\s*<div class="mt-4 content-container[^"]*">([\s\S]*?)<\/div>\s*<\/div>\s*<div class="tab-pane/);
  const images = [];
  const gallery = html.slice(html.indexOf('gallery-top'), html.indexOf('gallery-thumbs') > 0 ? html.indexOf('gallery-thumbs') : undefined);
  for (const m of gallery.matchAll(/data-background-image="([^"]+)"/g)) if (!images.includes(m[1])) images.push(decodeEntities(m[1]));
  const og = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
  if (!images.length && og) images.push(decodeEntities(og));
  // Same-series strip: other products of the series (codes only; each is checked on its own page).
  const strip = html.indexOf('หนังสือที่อยู่ในซีรี่ส์เดียวกัน');
  const siblings = [];
  if (strip >= 0) {
    const end = html.indexOf('related-product', strip);
    for (const m of html.slice(strip, end > strip ? end : strip + 200000).matchAll(/<a href="https:\/\/www\.nejavu\.com\/product\/([^"]+)"><\/a>/g)) {
      let code = m[1];
      try {
        code = decodeURIComponent(code);
      } catch {}
      if (!siblings.includes(code)) siblings.push(code);
    }
  }
  const coverPrice = html.match(/var cover_price = ([\d.]+);/)?.[1];
  const salePrice = html.match(/var sale_price = ([\d.]+);/)?.[1];
  const binding = clean(htmlToText(html.match(/<input[^>]*name="cover-radio"[^>]*checked>\s*<div class="type-dt">\s*<p>([^<]*)<\/p>/)?.[1] ?? '')) || null;
  const stock = clean(htmlToText(html.match(/สถานะสินค้า : &nbsp;<\/small>\s*<strong>([\s\S]*?)<\/strong>/)?.[1] ?? '')) || null;
  return {
    url,
    title,
    code: rows.get('รหัสสินค้า')?.text ?? null,
    type: rows.get('ประเภท')?.text ?? null,
    top: topLink ? { href: topLink.href, text: topLink.text } : null,
    genres,
    series: seriesLink ? { id: Number(seriesLink.href.match(/\/series\/(\d+)/)?.[1]) || null, name: seriesLink.text } : null,
    publisher: pub?.text ?? null,
    publisherId: Number(pub?.links[0]?.href.match(/\/publisher\/(\d+)/)?.[1]) || null,
    authors: credits('ผู้เขียน'),
    translators: credits('ผู้แปล'),
    illustrators: [...credits('ผู้วาด'), ...credits('ภาพประกอบ')],
    isbn: isbn13(rows.get('ISBN')?.text) ?? isbn13(rows.get('บาร์โค้ด')?.text),
    rawIsbn: rows.get('ISBN')?.text ?? null,
    price: coverPrice ? Number(coverPrice) : salePrice ? Number(salePrice) : null,
    binding,
    stock,
    synopsis: synBlock ? htmlToText(synBlock[1]) || null : null,
    images,
    siblings,
    labels: [...rows.keys()],
  };
}

// ---------- titles, volumes, editions ----------

const VOLUME_RE = /(?:เล่มที่|เล่ม|vol\.?|volume)\s*(\d+(?:\.\d+)?)(?!\s*[-–~]\s*\d)/i;
const RANGE_RE = /(?:เล่มที่|เล่ม|vol\.?|volume)\s*(\d+)\s*[-–~]\s*(\d+)/i;
// A set written without "เล่ม": "ชุด โบรุโตะ 1-20 (จบ)", "ชุด ปลามรณะ 1-2 (จบ)".
const BARE_RANGE_RE = /\s(\d{1,3})\s*[-–~]\s*(\d{1,3})\s*(?:\((?:จบ|เล่มจบ)\))?\s*$/;
// Book + T-shirt bundles: "ฝันดีนะ ปุนปุน เล่ม 6 + Black T-Shirt", "ชุด … พร้อม เสื้อยืด".
// Bonus bundled with a volume ("+ MASK KEEPER LIMITED EDITION", "+ Mobile Acrylic Stand"); the volume stays in its series.
const BONUS_RE = /\s+\+\s+(?!เล่ม)(?:MASK KEEPER|Mobile Acrylic Stand)[^()]*$/i;
// The shop spells one series two ways (fixed: same series, one title).
const STEM_ALIASES = new Map([
  [normKey('นินจาคาถา โอ้โฮเฮะ'), 'NARUTO นินจาคาถา โอ้โฮเฮะ'],
  [normKey('Dead Dead Demon Dededede Destruction'), 'Dead Dead Demons Dededede Destruction'],
]);
const SHIRT_RE = /\s*(?:\+|พร้อม)\s*((?:black|white|cream)\s*)?(?:t-?shirt|เสื้อยืด)\s*$/i;
const COMPLETE_IN_RE = /[[(]\s*(\d+)\s*เล่มจบ\s*[\])]/;
const EDITION_RULES = [
  ['boxset', /box\s*set|boxset|บ็อกซ์เซ็ต|บ๊อกซ์เซ็ต|บ็อกเซ็ต|บ๊อกเซ็ต/i],
  ['limited', /\blimited\b|ลิมิเต็ด|ฉบับจำกัด/i],
  ['special', /special\s*set|special\s*edition|ฉบับพิเศษ|ชุดพิเศษ|ปกพิเศษ|พิมพ์พิเศษ|premium|พรีเมี่ยม|พรีเมียม/i],
  ['exclusive', /\bexclusive\b|เอ็กซ์คลูซีฟ/i],
];

function editionOf(title) {
  const found = [];
  for (const [type, re] of EDITION_RULES) {
    const m = title.match(re);
    if (m) found.push({ type, word: m[0] });
  }
  return found;
}

/** Series stem: volume, edition words, set words, novel prefix and completion marks removed. */
function stemOf(title) {
  let t = ` ${title} `;
  t = t.replace(/\((?:BOXSET|BOX SET)\)/gi, ' ');
  t = t.replace(/BOXSET\s*No\.?\s*\d+\s*-?/gi, ' ');
  t = t.replace(/^\s*(?:ชุด|นิยาย|การ์ตูน)\s+/, ' ');
  t = t.replace(/\((?:เล่มเดียวจบ|เล่มจบ|จบ|จบภาค|ยังไม่จบ)\)/g, ' ');
  t = t.replace(new RegExp(COMPLETE_IN_RE.source, 'g'), ' ').replace(SHIRT_RE, ' ');
  t = t.replace(/^\s*4\s*สี\s+/, ' '); // "การ์ตูน 4 สี …": the full-colour edition of the same comic
  t = t.replace(/(?:เล่มที่|เล่ม|vol\.?|volume)\s*\d+(?:\.\d+)?(?:\s*[-–~]\s*\d+)?/gi, ' ');
  if (/^\s*(?:ชุด|box\s*set|boxset)/i.test(title) || /box\s*set|boxset/i.test(title)) t = ` ${t.trim()} `.replace(BARE_RANGE_RE, ' ');
  for (const [, re] of EDITION_RULES) t = t.replace(new RegExp(re.source, 'gi'), ' ');
  t = t.replace(/\s(?:edition|set)\b/gi, ' ');
  t = t.replace(/\(\s*\)|\[\s*\]/g, ' ');
  t = t.replace(BONUS_RE, ' '); // "สงครามเลือดอสูร เล่ม 5 + Mobile Acrylic Stand": the volume's own series
  t = t.replace(/\[\s*SET\s*[A-Z]\s*\]/gi, ' ');
  t = t.replace(/^[\s\-–:|/#+,]+|[\s\-–:|/#+,]+$/g, '');
  t = t.replace(/\s+จบ$/, ''); // "นินจาคาถา โอ้โฮเฮะ เล่ม 72 จบ" (no brackets)
  t = t.replace(/\s+/g, ' ').trim();
  return STEM_ALIASES.get(normKey(t)) ?? t;
}

// ---------- main ----------

async function discover() {
  const found = new Map(); // code -> { code, listedTitle, via }
  const add = (code, title, via) => {
    if (!found.has(code)) found.set(code, { code, listedTitle: title ?? null, via });
  };
  // 1. NED COMICS publisher listing.
  status({ doing: 'Reading listing pages', series: null }, true);
  const first = await fetchText(`${SOURCE}/filters/publisher/${PUBLISHER_ID}`);
  if (!first) throw new Error('publisher listing not readable');
  const p1 = parseListing(first);
  p1.items.forEach((it) => add(it.code, it.title, 'publisher'));
  const pages = Math.ceil((p1.total ?? 0) / 24);
  console.log(`publisher ${PUBLISHER_ID}: ${p1.total} listings, ${pages} pages`);
  for (let pg = 2; pg <= pages && found.size < MAX; pg++) {
    const html = await fetchText(`${SOURCE}/filters/publisher/${PUBLISHER_ID}?offset=${pg}&limit=&max=&sort=`);
    if (!html) {
      warn(`publisher listing page ${pg} not readable`);
      continue;
    }
    parseListing(html).items.forEach((it) => add(it.code, it.title, 'publisher'));
    status({ done: pg, total: pages });
  }
  const listed = found.size;
  // 2. Light-novel listing: anything that is not a partner <prefix>-<ISBN> code is a candidate.
  let lnTotal = 0;
  if (found.size < MAX) {
    const ln1 = await fetchText(`${SOURCE}/light-novel`);
    const l1 = ln1 ? parseListing(ln1) : { total: 0, items: [] };
    lnTotal = l1.total ?? 0;
    const lnPages = Math.ceil(lnTotal / 24);
    const lnItems = [...l1.items];
    for (let pg = 2; pg <= lnPages; pg++) {
      const html = await fetchText(`${SOURCE}/light-novel?categories=&cat1=&subcategories=&categories-tab-1=&promotions=&publishers=&series=&authors=&offset=${pg}&limit=&max=&sort=`);
      if (html) lnItems.push(...parseListing(html).items);
      else warn(`light-novel listing page ${pg} not readable`);
    }
    for (const it of lnItems) if (!/^[A-Z]{2,4}-97[89]\d{10}/.test(it.code)) add(it.code, it.title, 'light-novel listing');
  }
  console.log(`discovered ${found.size} codes (${listed} from the publisher listing, light-novel listing ${lnTotal})`);
  return found;
}

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${MAX !== Infinity ? `, max ${MAX}` : ''}`);
  status({ doing: 'Crawling', done: 0, total: 0 }, true);
  const found = await discover();

  // Product pages; the same-series strip adds codes while we go (NED pages only).
  const queue = [...found.keys()];
  const products = new Map(); // code -> parsed page
  const dropped = {}; // publisher name -> count
  const droppedSample = {};
  const unavailable = [];
  let read = 0;
  status({ doing: 'Reading product pages', done: 0, total: queue.length }, true);
  for (let i = 0; i < queue.length && read < MAX; i++) {
    const code = queue[i];
    const url = productUrl(code);
    const r = await fetchCached(url);
    read++;
    if (!(r.status === 200 && r.body)) {
      if (r.status === 404 || r.status === 410) unavailable.push(`${code} (HTTP ${r.status})`);
      else if (!OFFLINE) unavailable.push(`${code} (not fetched)`);
      status({ done: read, total: queue.length });
      continue;
    }
    const finalUrl = r.finalUrl ?? url;
    if (!/\/product\//.test(finalUrl)) {
      unavailable.push(`${code} (redirected to ${finalUrl})`);
      continue;
    }
    const p = parseProduct(r.body.toString('utf8'), url);
    if (!p) {
      unavailable.push(`${code} (no product on page)`);
      continue;
    }
    p.listedCode = code;
    p.via = found.get(code)?.via ?? 'series strip';
    if (NED_IMPRINT_RE.test(p.publisher ?? '')) p.imprint = imprintName(p.publisher);
    else if (!(p.publisherId === PUBLISHER_ID || NED_PUBLISHER_RE.test(p.publisher ?? ''))) {
      const k = p.publisher ?? '(none)';
      dropped[k] = (dropped[k] ?? 0) + 1;
      (droppedSample[k] ??= []).length < 3 && droppedSample[k].push(code);
      status({ done: read, total: queue.length });
      continue;
    }
    products.set(code, p);
    for (const s of p.siblings) {
      if (!found.has(s) && !/^[A-Z]{2,4}-97[89]\d{10}/.test(s)) {
        found.set(s, { code: s, listedTitle: null, via: 'series strip' });
        queue.push(s);
      }
    }
    status({ doing: 'Reading product pages', series: p.series?.name ?? stemOf(p.title), done: read, total: queue.length });
    if (read % 50 === 0) console.log(`  ${read}/${queue.length} product pages, ${products.size} NED`);
  }
  console.log(`product pages read ${read}, NED ${products.size}, other publishers ${JSON.stringify(dropped)}`);
  for (const [name, n] of Object.entries(dropped)) {
    if (/NED|เนชั่น|nation/i.test(name)) warn(`publisher "${name}" (${n} products, e.g. ${droppedSample[name].join(', ')}) is not NED COMICS or a NED imprint: dropped (coordinator, cb-1)`);
  }
  const imprintCount = {};
  for (const p of products.values()) if (p.imprint) imprintCount[p.imprint] = (imprintCount[p.imprint] ?? 0) + 1;
  for (const [name, n] of Object.entries(imprintCount)) warn(`${n} products of the NED imprint "${name}" kept under NED Comics as their own series (coordinator, cb-1): series.imprint and edition_notes name the imprint`);
  if (unavailable.length) warn(`${unavailable.length} listed products not available: ${unavailable.slice(0, 20).join('; ')}${unavailable.length > 20 ? ' ...' : ''}`);

  // ---- covers: first gallery image, flat front cover >= 300 px, cover-like aspect ratio
  status({ doing: 'Checking covers', series: null, done: 0, total: products.size }, true);
  let n = 0;
  for (const p of products.values()) {
    n++;
    p.cover = null;
    const img = p.images[0];
    if (!img) {
      p.coverNote = 'no image';
      continue;
    }
    const size = await imageInfo(img);
    p.coverSize = size;
    if (!size) p.coverNote = 'image size unknown';
    else if (size.width < MIN_COVER_WIDTH) p.coverNote = `only ${size.width}x${size.height}`;
    else if (size.height / size.width < 1.25 || size.height / size.width > 1.9) p.coverNote = `aspect ${size.width}x${size.height} is not a single flat cover (mock-up / set photo?)`;
    else p.cover = img;
    status({ done: n, total: products.size });
  }

  const doc = build(products);
  status({ doing: 'Writing output', series: null }, true);
  let lastCrawl = null;
  try {
    lastCrawl = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')).summary?.crawl_seconds ?? null;
  } catch {
    // no earlier output
  }
  // An --offline rebuild keeps the crawl time of the last online run.
  doc.summary.crawl_seconds = OFFLINE && lastCrawl > 0 ? lastCrawl : Math.round((Date.now() - started) / 1000);
  doc.summary.other_publishers_dropped = dropped;
  writeJsonAtomic(OUT_FILE, doc);
  console.log(`Wrote ${OUT_FILE}`);
  console.log(JSON.stringify(doc.summary, null, 1));
  console.log(`warnings ${warnings.length}; runtime ${((Date.now() - started) / 1000).toFixed(0)}s`);
  status({ doing: 'Done', done: products.size, total: products.size, state: 'done' }, true);
}

function build(products) {
  const skipped = {};
  const skip = (why) => (skipped[why] = (skipped[why] ?? 0) + 1);
  const entries = [];
  const merch = [];
  for (const p of products.values()) {
    const top = p.top?.text ?? '';
    if (p.type === 'MERCH') {
      merch.push(p);
      continue;
    }
    // A volume with a Thai ISBN is a book whatever the type field says (PTB-003 "เล่ม 3" is typed "บัตร").
    if (p.type && p.type !== 'หนังสือ' && p.isbn && /^978(?:616|974|611)/.test(p.isbn) && VOLUME_RE.test(p.title)) {
      warn(`${p.code ?? p.listedCode}: ประเภท "${p.type}" on the shop, but a numbered volume with ISBN ${p.isbn}: kept as a book (${p.title})`);
    } else if (p.type && p.type !== 'หนังสือ') {
      skip(`not a book (ประเภท ${p.type})`);
      warn(`${p.code ?? p.listedCode}: ประเภท "${p.type}" is not หนังสือ; skipped (${p.title})`);
      continue;
    }
    let itemType;
    if (/นิยาย|light\s*novel|ไลท์โนเวล/i.test(top) || /^นิยาย\s/.test(p.title) || /\/light-novel/.test(p.top?.href ?? '')) itemType = 'light_novel';
    else if (/การ์ตูน/.test(top) || /\/cartoon/.test(p.top?.href ?? '')) itemType = 'manga';
    else if (/artbook|อาร์ตบุ๊ก|อาร์ตบุ๊ค|art\s*book/i.test(`${top} ${p.title}`)) itemType = 'artbook';
    else {
      itemType = 'manga';
      warn(`${p.code ?? p.listedCode}: top category "${top || '(none)'}" unknown; treated as manga (${p.title})`);
    }
    entries.push({ p, itemType });
  }

  const seriesMap = new Map();
  const shopBarcodes = [];
  for (const { p, itemType } of entries) {
    const title = p.title;
    const looksSet = /^\s*ชุด\s/.test(title) || /box\s*set|boxset/i.test(title);
    const range = title.match(RANGE_RE) ?? (looksSet ? title.match(BARE_RANGE_RE) : null);
    const vol = range ? null : title.match(VOLUME_RE);
    const editions = editionOf(title);
    const shirt = title.match(SHIRT_RE);
    // Set codes: <series>-S01 (box), <series>-P01 (pack of volumes).
    const isSet = Boolean(range) || (/^\s*ชุด\s/.test(title) && !shirt) || /-[SP]\d+/i.test(p.code ?? '');
    let editionType = editions[0]?.type ?? 'regular';
    if (isSet && (editionType === 'regular' || editionType === 'special')) editionType = 'boxset';
    if (shirt && editionType === 'regular') editionType = 'special';
    const bonus = title.match(BONUS_RE);
    if (bonus && editionType === 'regular') editionType = 'special';
    // A reprint printing carries its own ISBN beside the first printing of the same volume.
    if (/^reprint$/i.test(p.binding ?? '') && editionType === 'regular') editionType = 'other';
    const notes = [...new Set([...(range ? [`เล่ม ${range[1]}-${range[2]}`] : []), ...editions.map((e) => e.word)])];
    if (bonus) notes.push(bonus[0].replace(/^\s*\+\s*/, 'with '));
    if (shirt) notes.push(`with ${shirt[1] ? `${shirt[1].trim().toLowerCase()} ` : ''}T-shirt`);
    if (/^\s*(?:การ์ตูน\s+)?4\s*สี\s/.test(title)) notes.push('4 สี (full colour)');
    const completeIn = title.match(COMPLETE_IN_RE);
    if (completeIn && isSet) notes.push(`${completeIn[1]} เล่มจบ`);
    // Binding option: hardcover etc. ("PACKSET" and edition words already said by the title add nothing).
    if (p.binding && p.binding !== 'ปกอ่อน' && !/^pack\s*set$/i.test(p.binding)) notes.push(p.binding);
    for (let i = notes.length - 1; i >= 0; i--) if (notes.findIndex((x) => x.toLowerCase().replace(/\s+/g, '') === notes[i].toLowerCase().replace(/\s+/g, '')) < i) notes.splice(i, 1);
    if (p.imprint) notes.unshift(p.imprint); // NED imprint (NED PASTELS / NED PASTELS BL)
    let stem = stemOf(title) || title;
    const seriesKey = `${itemType}|${p.imprint ?? ''}|${normKey(stem)}`;
    if (!seriesMap.has(seriesKey)) seriesMap.set(seriesKey, { stem, itemType, imprint: p.imprint ?? null, siteSeries: new Map(), books: [], genres: new Map() });
    const s = seriesMap.get(seriesKey);
    if (p.series?.id) s.siteSeries.set(p.series.id, p.series.name);
    for (const g of p.genres) s.genres.set(g, (s.genres.get(g) ?? 0) + 1);
    let synopsis = p.synopsis;
    if (synopsis && (synopsis.length < 20 || normKey(synopsis) === normKey(title))) synopsis = null;
    const ref = `${KEY}:${cleanCode(p.code || p.listedCode)}`;
    // Sets and boxes show a promo picture (box, books + extras: BAF-S01-000.jpg, NRA-S07-2.jpg) even when its
    // shape is cover-like. A book's own cover file is <code><letter?>.jpg (BLE-019R.jpg for BLE-019B); a
    // "-<digits>" suffix (DNC-002XVT-0.jpg) marks an extra promo picture.
    let cover = p.cover;
    const file = cover ? decodeURIComponent(cover.split('/').pop().split('?')[0]) : '';
    const code = String(p.code || p.listedCode || '');
    const rest = code && file.toUpperCase().startsWith(code.toUpperCase()) ? file.slice(code.length) : '';
    const promoFile = /^[A-Z]{0,3}-\d+\.(?:jpe?g|png|webp)$/i.test(rest);
    if (cover && (isSet || promoFile)) {
      cover = null;
      warn(`${ref}: cover_url null (${isSet ? 'set / box: the image is a promo picture of the set' : `image "${file}" is a promo picture, not the flat cover`}) ${title}`);
    } else if (p.coverNote) warn(`${ref}: cover_url null (${p.coverNote}) ${title}`);
    // Sets carry a shop barcode in the ISBN field (978-0-…, one per set), not an ISBN.
    let isbn = p.isbn;
    if (isbn && /^9780/.test(isbn)) {
      isbn = null;
      shopBarcodes.push(ref);
    } else if (isbn && !/^978(?:616|974|611)/.test(isbn)) warn(`${ref}: ISBN ${isbn} is not a Thai ISBN (978-616 / 978-974 / 978-611); kept as the shop writes it (${title})`);
    s.books.push({
      ref,
      title,
      volume_number: vol ? Number(vol[1]) : null,
      item_type: itemType,
      edition_type: editionType,
      edition_notes: notes.length ? notes.join(' · ') : null,
      cover_url: cover,
      synopsis,
      price: p.price,
      currency: 'THB',
      isbn,
      product_url: productUrl(p.listedCode),
      publication_date: null,
      authors: [...new Set(p.authors)],
      illustrators: [...new Set(p.illustrators)],
      translators: [...new Set(p.translators)],
      bonus_items: [],
    });
    if (!vol && !range && !/\((?:เล่มเดียวจบ)\)/.test(title)) s.noVolume = (s.noVolume ?? 0) + 1;
  }

  // The shop labels a few books of an imprint series "NED COMICS" (DYD-009XVT, TES-003): they join the imprint's
  // series and carry its name too.
  for (const [k, s] of [...seriesMap]) {
    if (s.imprint) continue;
    const target = [...seriesMap.values()].find((t) => t.imprint && t.itemType === s.itemType && normKey(t.stem) === normKey(s.stem));
    if (!target) continue;
    for (const b of s.books) b.edition_notes = b.edition_notes ? `${target.imprint} · ${b.edition_notes}` : target.imprint;
    target.books.push(...s.books);
    for (const [g, n] of s.genres) target.genres.set(g, (target.genres.get(g) ?? 0) + n);
    for (const [id, name] of s.siteSeries) target.siteSeries.set(id, name);
    seriesMap.delete(k);
    warn(`${s.books.map((b) => b.ref).join(', ')}: labelled NED COMICS on the shop but part of the ${target.imprint} series "${target.stem}": joined to it`);
  }

  // A group of sets only, named differently from the volumes it holds ("ชุด Pokemon Special เล่ม 1-20" next to
  // "โปเกมอน สเปเชียล เล่ม 57"): join the one group of the same type that the shop files under the same series.
  for (const [k, s] of [...seriesMap]) {
    if (s.books.some((b) => b.edition_type === 'regular') || !s.siteSeries.size) continue;
    // Target: a numbered series (not a one-off filed under the same franchise, e.g. a Slam Dunk artbook).
    const targets = [...seriesMap].filter(([k2, t]) => k2 !== k && t.itemType === s.itemType && t.imprint === s.imprint && t.books.some((b) => b.edition_type === 'regular' && b.volume_number != null) && [...s.siteSeries.keys()].some((id) => t.siteSeries.has(id)));
    if (targets.length !== 1) continue;
    const [, t] = targets[0];
    t.books.push(...s.books);
    for (const [g, n] of s.genres) t.genres.set(g, (t.genres.get(g) ?? 0) + n);
    for (const [id, name] of s.siteSeries) t.siteSeries.set(id, name);
    seriesMap.delete(k);
    warn(`sets "${s.stem}" joined to series "${t.stem}" (the shop files both under series "${[...s.siteSeries.values()][0]}")`);
  }

  if (shopBarcodes.length) warn(`isbn null on ${shopBarcodes.length} sets / boxes whose "ISBN" is a shop barcode (978-0-…, not an ISBN): ${shopBarcodes.join(', ')}`);

  // Refs, titles, genres, original title (the shop's series name when it is Latin script and names only this series).
  const bySiteSeries = new Map();
  for (const s of seriesMap.values()) for (const id of s.siteSeries.keys()) bySiteSeries.set(id, (bySiteSeries.get(id) ?? 0) + 1);
  const seriesList = [];
  const usedRefs = new Set();
  const stemTypes = new Map();
  for (const s of seriesMap.values()) stemTypes.set(normKey(s.stem), new Set([...(stemTypes.get(normKey(s.stem)) ?? []), s.itemType]));
  for (const s of seriesMap.values()) {
    let title = s.stem;
    if (s.itemType === 'light_novel' && stemTypes.get(normKey(s.stem)).has('manga')) title = `${title} (นิยาย)`;
    const codes = s.books.map((b) => b.ref.slice(KEY.length + 1));
    const prefix = codes.map((c) => c.split('-')[0]).sort((a, b) => codes.filter((c) => c.startsWith(b)).length - codes.filter((c) => c.startsWith(a)).length)[0];
    let ref = `${KEY}:series:${s.itemType === 'manga' ? '' : `${s.itemType}-`}${prefix.toLowerCase()}`;
    if (usedRefs.has(ref)) ref = `${ref}-${sha1(normKey(s.stem)).slice(0, 8)}`;
    usedRefs.add(ref);
    let original = null;
    if (s.siteSeries.size === 1) {
      const [[id, name]] = [...s.siteSeries.entries()];
      if (bySiteSeries.get(id) === 1 && name && /^[\x20-\x7e’]+$/.test(name) && normKey(name) !== normKey(title) && !normKey(title).includes(normKey(name))) original = name;
    }
    const genres = [...s.genres.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
    // NED PASTELS BL is NED's Boys' Love line; the shop's genre labels do not say so.
    if (s.imprint === 'NED PASTELS BL' && !genres.includes("Boys' Love")) {
      genres.push("Boys' Love");
      warn(`series "${s.stem}": genre "Boys' Love" added (imprint NED PASTELS BL, NED's BL line)`);
    }
    // A reprint printing is "other" only beside a first printing of the same volume; alone it is the volume.
    for (const b of s.books) {
      if (b.edition_type === 'other' && /REPRINT/i.test(b.edition_notes ?? '') && !s.books.some((x) => x !== b && x.edition_type === 'regular' && x.volume_number === b.volume_number)) b.edition_type = 'regular';
    }
    // A leading shop tag ("(BOXSET) …", "[Special Set] …") goes to the end of the book title, as with the other publishers.
    for (const b of s.books) {
      const m = b.title.match(/^\s*[[(]\s*((?:boxset|special set)[^\])]*)[\])]\s*(.+)$/i);
      if (m) b.title = `${m[2].trim()} (${m[1].trim().replace(/^boxset/i, 'Boxset')})`;
    }
    s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || (a.edition_type === 'regular' ? -1 : 1) - (b.edition_type === 'regular' ? -1 : 1) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
    seriesList.push({ ref, title, original_title: original, series_type: s.itemType, ...(s.imprint ? { imprint: s.imprint } : {}), genres, books: s.books, merchandise: [] });
  }
  // Goods (ประเภท MERCH, "Acrylic Standee - สงครามเลือดอสูร Official Merchandise …"): on the series they name.
  const MERCH_RULES = [
    ['acrylic_stand', /acrylic\s*stand|standee|แสตนดี้|อะคริลิค/i],
    ['keychain', /keychain|key\s*ring|พวงกุญแจ/i],
    ['poster', /poster|โปสเตอร์/i],
    ['postcard', /postcard|โปสการ์ด/i],
    ['bookmark', /bookmark|ที่คั่น/i],
    ['figure', /figure|ฟิกเกอร์/i],
    ['tapestry', /tapestry/i],
    ['art_print', /art\s*print/i],
    ['character_goods', /t-?shirt|เสื้อ|tote|bag|กระเป๋า|mug|แก้ว/i],
  ];
  for (const p of merch) {
    const hay = normKey(p.title);
    let best = null;
    for (const s of seriesList) {
      const k = normKey(s.title.replace(/\s*\(นิยาย\)$/, ''));
      if (k.length >= 4 && hay.includes(k) && (!best || k.length > normKey(best.title).length)) best = s;
    }
    const ref = `${KEY}:${cleanCode(p.code || p.listedCode)}`;
    if (!best) {
      skip('goods not tied to a series in this catalog');
      warn(`${ref}: goods "${p.title}" name no series of this catalog; skipped`);
      continue;
    }
    const type = MERCH_RULES.find(([, re]) => re.test(p.title))?.[0] ?? 'other';
    const img = p.images[0] ?? null;
    best.merchandise.push({ ref, title: p.title, merch_type: type, description: p.synopsis && p.synopsis.length >= 20 ? p.synopsis : null, image_url: img, price: p.price, currency: 'THB', product_url: productUrl(p.listedCode) });
  }

  seriesList.sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));

  const books = seriesList.flatMap((s) => s.books);
  return {
    publisher: PUBLISHER,
    key: KEY,
    source: SOURCE,
    generated_at: new Date().toISOString(),
    summary: {
      series: seriesList.length,
      books: books.length,
      merchandise: seriesList.reduce((k, s) => k + s.merchandise.length, 0),
      with_cover: books.filter((b) => b.cover_url).length,
      with_isbn: books.filter((b) => b.isbn).length,
      with_synopsis: books.filter((b) => b.synopsis).length,
      series_with_genres: seriesList.filter((s) => s.genres.length).length,
      imprint_series: Object.fromEntries([...new Set(seriesList.map((s) => s.imprint).filter(Boolean))].map((i) => [i, seriesList.filter((s) => s.imprint === i).length])),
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
