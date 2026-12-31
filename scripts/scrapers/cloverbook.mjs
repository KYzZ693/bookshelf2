#!/usr/bin/env node
// Clover Book (โคลเวอร์บุ๊ก, www.cloverbookpublishing.com, own LnwShop store) catalog scraper.
//
// Usage:
//   node scripts/scrapers/cloverbook.mjs                 crawl (cache first) and write scripts/data/cloverbook.json
//   node scripts/scrapers/cloverbook.mjs --offline       rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/cloverbook.mjs --max 20        stop after 20 product pages (quick test)
//   node scripts/scrapers/cloverbook.mjs --status AGENT  write progress to .pipeline/agents/AGENT.json
//   node scripts/scrapers/cloverbook.mjs --progress FILE write the same progress object to FILE instead
//
// Source: sitemap.xml -> category sitemaps (/category/<id>/sitemap.xml) -> /product/<id>/<slug> pages; the
// LnwShop product payload (name, price, old price, images, category, tags, author attribute) and the
// "รายละเอียดสินค้า" description are parsed by scripts/scrapers/lib/lnwshop.mjs (shared LnwShop helpers,
// imported read-only). robots.txt: Allow / except /api/ for "*"; no Crawl-delay. 1 request / 3.5 s per host.
//
// Scope: Clover Book's own novels and comics. Skipped and counted in summary.skipped: defective-stock
// re-listings ("มีตำหนิ") of books the shop also lists clean, bundles / sets that repackage volumes the shop
// also lists on their own, and second listings of the same volume (new print-run pre-orders). A defective
// listing that is the only listing of a volume / set is kept (warning). "Special set / PREMIUM SET ... เล่ม N"
// is a special edition of that volume. Goods (acrylic stands, cards, empty boxes ...) become merchandise of
// their series (matched by title, else by product tag).
// Covers: the shop photos are square 3D mock-ups; only a portrait image >= 300 px is used (2 books).

import { createHash } from 'node:crypto';
import { promises as fs, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover, parseProduct as parseLnwProduct } from './lib/lnwshop.mjs';

const KEY = 'cloverbook';
const PUBLISHER = 'Clover Book';
const SOURCE = 'https://www.cloverbookpublishing.com';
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

// Entities the shared decoder leaves in LnwShop descriptions (kaomoji such as "(⁄ ⁄ ⁄ω⁄ ⁄ ⁄)").
const MORE_ENTITIES = { frasl: '⁄', ang: '∠', omega: 'ω', alpha: 'α', beta: 'β', hearts: '♥', spades: '♠', clubs: '♣', diams: '♦', deg: '°', infin: '∞', rarr: '→', larr: '←', uarr: '↑', darr: '↓', star: '☆', minus: '−', sup2: '²', middot: '·', bull: '•', hellip: '…', prime: '′', Prime: '″', lowast: '∗', sim: '∼', le: '≤', ge: '≥', ne: '≠' };
const decodeMore = (s) => (s == null ? s : String(s).replace(/&([A-Za-z][A-Za-z0-9]*);/g, (m, n) => MORE_ENTITIES[n] ?? MORE_ENTITIES[n.toLowerCase()] ?? m));

// ---------- classification ----------

// Root categories of the store (category/sitemap.xml).
const COMIC_CATEGORIES = new Set([8, 11]); // หนังสือการ์ตูนประเภท ชายรักชาย (BL) / หญิงรักหญิง (GL)
const GOODS_CATEGORY = 16; // goods / premium set / exclusive set
const GENRES_OF_CATEGORY = new Map([
  [2, ["Boys' Love"]], // นิยายรักประเภท ชายรักชาย
  [8, ["Boys' Love"]], // หนังสือการ์ตูนประเภท ชายรักชาย (BL)
  [11, ['Yuri']], // หนังสือการ์ตูนประเภท หญิงรักหญิง (GL)
  [1, ['Romance']], // นวนิยายรัก ประเภทชายหญิง
  [3, ['Fantasy']], // แฟนตาซี
]);
// Shop tags that name a genre our catalog already has (others are kept in series.source_tags only).
const GENRE_OF_TAG = new Map(
  [
    ['ม่านฮวา', 'Manhua'],
    ['ม่านฮวาจีน', 'Manhua'],
    ['ม่านฮวาวาย', 'Manhua'],
    ['การ์ตูนแปลจีน', 'Manhua'],
    ['นิยายวาย', "Boys' Love"],
    ['การ์ตูนวาย', "Boys' Love"],
    ['ยูริ', 'Yuri'],
    ['นิยายยูริ', 'Yuri'],
    ['แฟนตาซี', 'Fantasy'],
    ['สืบสวน', 'Mystery'],
    ['สยองขวัญ', 'Horror'],
    ['ตลก', 'Comedy'],
    ['ดราม่า', 'Drama'],
    ['จีนโบราณ', 'Chinese Novel'],
    ['นิยายจีนโบราณ', 'Chinese Novel'],
    ['นิยายแปลจีน', 'Chinese Novel'],
  ].map(([k, v]) => [k.toLowerCase(), v]),
);

// Covers checked by eye (2026-12-07): flat print art, but the left ~20 % is the spine.
const COVER_NOTES = {
  417: 'is the flat print art with the spine strip on the left (not cropped to the front; checked by eye)',
  418: 'is the flat print art with the spine strip on the left (not cropped to the front; checked by eye)',
};
const DEFECT_RE = /ตำหนิ/;
// A listing of several volumes. "(5 เล่มจบ)" after "เล่ม 1" only says how long the series is: it marks a set only
// when no single volume is named. "Special set ... เล่ม 1" is one volume with goods (a special edition), not a set.
const SET_RE = /ชุดหนังสือ|box\s*set|boxset|บ็อกซ์เซ็ต|บ๊อกซ์เซ็ต|premium\s*set|exclusive\s*set|เซ็ต|เซต|\bset\b|เล่ม\s*\d+\s*[-–~]\s*\d+|ครบชุด|แพ็ค/i;
/** Drops shop-state words from a name: "[PRE ORDER]", "Pre-order", "รอบผลิตใหม่", "สินค้าเหลือน้อย" ... */
const shopClean = (s) =>
  String(s ?? '')
    .replace(/\[\s*pre[\s-]*order\s*\]|\bpre[\s-]*order\b|รอบผลิตใหม่|รอบสินค้าหมด|สินค้าเหลือน้อย|สินค้าหมด/gi, ' ')
    .replace(/\s+/g, ' ');
// Goods. Matched against the cleaned title (shop promos such as "(ได้สุ่มการ์ด 1 ใบ)" removed first).
const MERCH_RULES = [
  ['other', /ปกแจ็กเก็ต|ปกแจ็คเก็ต|jacket|box\s*เปล่า|บ็อกซ์เปล่า|บ็อกซ์แม่เหล็ก|กล่องเปล่า|magnetic\s*box/i],
  ['character_goods', /ถุงเท้า|เสื้อ|sock|shirt|quicksand|หมอน|pillow|ผ้าห่ม|ร่ม|umbrella/i],
  ['acrylic_stand', /อะคริลิค|อะคริลิก|แอคคริลิค|แอคริลิค|acrylic|arcrylic|standee|สแตนดี้/i],
  ['keychain', /พวงกุญแจ|keychain|key ?ring/i],
  ['poster', /โปสเตอร์|poster/i],
  ['postcard', /โปสการ์ด|โปสต์การ์ด|postcard/i],
  ['bookmark', /ที่คั่น|bookmark/i],
  ['tapestry', /ผ้าแขวน|tapestry/i],
  ['art_print', /ภาพพิมพ์|art ?print/i],
  ['collectible', /เข็มกลัด|badge|การ์ด|card|สติ๊กเกอร์|สติกเกอร์|sticker|กระเป๋า|\bbag\b|แก้วน้ำ|แก้วมัค|\bmug\b/i],
];
const BOOK_WORD_RE = /เล่ม|นิยาย|การ์ตูน|คอมิก|คอมิค|ม่านฮวา|มังฮวา|หนังสือ/;

/** Product name -> { stem, volume, range, notes, prefixComic, original, defect, special, setLike } */
function parseName(raw) {
  let t = ` ${decodeMore(raw)} `;
  const defect = DEFECT_RE.test(t);
  t = t.replace(/\[\s*มีตำหนิ[^\]]*\]/g, ' ');
  // Shop promotions in the name ("*ซื้อเล่ม 1-3 ได้สุ่มการ์ด 1 ใบ", "(ได้สุ่มการ์ด 1 ใบ)", "(สติ๊กเกอร์แถมจนกว่าจะหมด)"):
  // not part of the title and not a bonus of the edition.
  t = t.replace(/\*\s*ซื้อ.*$/, ' ').replace(/\([^()]*(?:แถม|สุ่ม)[^()]*\)/g, ' ');
  t = shopClean(t);
  let prefixComic = false;
  t = t.replace(/\[\s*(?:หนังสือการ์ตูน|คอมิก|คอมิค|การ์ตูน)[^\]]*\]/g, () => {
    prefixComic = true;
    return ' ';
  });
  const notes = [];
  let special = false;
  // "Special set / PREMIUM SET / Exclusive set ... เล่ม 1": one volume sold with goods = a special edition
  t = t.replace(/\b(special|premium|exclusive)\s*set\b|ชุดพิเศษ/gi, (m, kind) => {
    if (!special) notes.push(kind ? `${kind[0].toUpperCase()}${kind.slice(1).toLowerCase()} set` : 'Special set');
    special = true;
    return ' ';
  });
  t = t.replace(/^\s*ชุด\s+[A-Z]\s+/, ' '); // "ชุด A" ... "ชุด G": option letters of one pre-order
  // Leading format labels: "ม่านฮวา (การ์ตูนแปลจีน)", "หนังสือการ์ตูน", "นิยายวาย", "นิยายแปลจีน" ...
  const pre = t.match(/^\s*(?:(?:ม่านฮวา|มันฮวา|มังฮวา|มังงะ|เว็บตูน)\s*(?:\([^)]*\))?|หนังสือการ์ตูน|การ์ตูน(?:แปล\S*)?|(?:\(การ์ตูน[^)]*\)))\s*/);
  if (pre) {
    prefixComic = true;
    t = t.slice(pre[0].length);
  }
  t = t.replace(/^\s*(?:นิยาย(?:วาย|แปล(?:จีน|เกาหลี|ญี่ปุ่น)?)?\s+|หนังสือ(?:นิยาย)?\s*)/, ' ').replace(/\((?:การ์ตูน|นิยาย)[^)]*\)/g, ' ');
  // Original (Chinese / Korean / Japanese) title in brackets or inline: "(Boss作死指南)"
  let original = null;
  const cjk = t.match(/[A-Za-z0-9]*[぀-ヿ㐀-鿿가-힯][぀-ヿ㐀-鿿가-힯A-Za-z0-9·・ ]*/);
  if (cjk) {
    original = clean(cjk[0]);
    t = t.replace(new RegExp(`\\(?\\s*${cjk[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\)?`), ' ');
  }
  for (const re of [/\[?\(?\s*special\s*edition\s*\)?\]?/i, /\[?\(?\s*limited(?:\s*edition)?\s*\)?\]?/i, /ฉบับพิเศษ/, /เล่มพิเศษ/, /\(?\s*พิมพ์ครั้งที่\s*\d+\s*\)?/, /พิมพ์\s*\d+(?!\d)/, /รอบ\s*(?:รีปริ้นท์|รีพริ้นท์|reprint)/i, /\(?\s*ปกใหม่\s*\)?/, /\(?\s*ปกแข็ง\s*\)?/, /\(?\s*ปกอ่อน\s*\)?/]) {
    const m = t.match(re);
    if (m) {
      notes.push(clean(m[0].replace(/[[\]()]/g, ' ')));
      t = t.replace(m[0], ' ');
    }
  }
  const setWords = SET_RE.test(t);
  let volume = null;
  const v = t.match(/(?:เล่มที่|เล่ม|vol\.?)\s*0*(\d{1,3})(?!\s*[-–~]\s*\d)/i);
  if (v) {
    volume = Number(v[1]);
    t = t.replace(v[0], ' ');
  }
  let range = null;
  const rm = t.match(/เล่ม\s*(\d+)\s*[-–~]\s*(\d+)/) ?? (setWords ? t.match(/(?:^|\s)(\d{1,3})\s*[-–~]\s*(\d{1,3})(?=\s|\(|$)/) : null);
  if (rm) {
    range = `${Number(rm[1])}-${Number(rm[2])}`;
    if (!/เล่ม/.test(rm[0])) t = t.replace(rm[0], ' ');
  }
  const setLike = setWords || (/\d+\s*เล่มจบ/.test(t) && volume == null);
  // An English title in brackets ("[Be a light in the dark sea vol.7]") is not part of the Thai title.
  t = t.replace(/\[\s*[A-Za-z][^\]฀-๿]*\]/g, ' ');
  t = t
    .replace(/\([^()]*(?:เล่มจบ|ครบชุด|จบ)[^()]*\)/g, ' ')
    .replace(/\(?\s*\d+\s*เล่มจบ\s*\)?|\(?\s*เล่ม\s*\d+\s*[-–~]\s*\d+\s*\)?|\(?\s*(?:เล่มเดียวจบ|เล่มจบ|จบในเล่ม)\s*\)?|\(\s*จบ\s*\)/g, ' ')
    .replace(/BOXSET\s*และ|ชุดหนังสือ(?:นิยาย)?|box\s*set|boxset|premium\s*set|exclusive\s*set|ครบชุด/gi, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ');
  const stem = clean(t.replace(/^[\s\-–:|/+]+|[\s\-–:|/+]+$/g, '')) ?? clean(raw);
  return { stem, volume, range, notes: notes.length ? notes.join(', ') : null, prefixComic, original, defect, special, setLike };
}

/** "เขียนโดย มู่หั่วหราน, วาดโดย อวิ๋นจง", "ลาเต้ 42องศา ภาพ ชวี่ปิงเซียนเฉ่าตัง", "เนื้อเรื่อง : X วาด : Y",
 *  "ต้นฉบับนิยาย X เรื่องและภาพ Y" -> credits. Production studios ("จัดทำโดย ...") are dropped. */
const CREDIT_MARK_RE = /(?:^|[\s,|]|🍀)(เรื่องและภาพ|เนื้อเรื่อง|เขียนโดย|เรื่องโดย|ผู้เขียน|ผู้แต่ง|ต้นฉบับนิยาย|ต้นฉบับ|ภาพประกอบโดย|ภาพประกอบ|ภาพโดย|วาดโดย|ผู้วาด|นักวาด|แปลโดย|ผู้แปล|จัดทำโดย|(?:เรื่อง|ภาพ|วาด|แปล|โดย|บท)(?=[\s:]))\s*:?\s*/gu;
const ROLES_OF_MARK = (m) =>
  /^เรื่องและภาพ$/.test(m) ? ['authors', 'illustrators']
  : /^(?:เนื้อเรื่อง|เขียนโดย|เรื่องโดย|ผู้เขียน|ผู้แต่ง|ต้นฉบับนิยาย|ต้นฉบับ|เรื่อง|โดย|บท)$/.test(m) ? ['authors']
  : /^(?:ภาพประกอบโดย|ภาพประกอบ|ภาพโดย|วาดโดย|ผู้วาด|นักวาด|ภาพ|วาด)$/.test(m) ? ['illustrators']
  : /^(?:แปลโดย|ผู้แปล|แปล)$/.test(m) ? ['translators']
  : [];
const NOT_A_NAME_RE = /ในเล่ม|ขนาด|หน้า|ขาวดำ|\d+\s*ภาพ|ภาพสี|e-?book|นิยายแปล|ช-ช|ญ-ญ/i;

function creditsOf(text) {
  const out = { authors: [], illustrators: [], translators: [] };
  if (!text) return out;
  const s = decodeMore(text).replace(/\n+/g, ' , ');
  const marks = [...s.matchAll(CREDIT_MARK_RE)];
  const segs = [];
  let roles = ['authors'];
  let pos = 0;
  for (const m of marks) {
    segs.push([roles, s.slice(pos, m.index)]);
    roles = ROLES_OF_MARK(m[1]);
    pos = m.index + m[0].length;
  }
  segs.push([roles, s.slice(pos)]);
  for (const [rs, seg] of segs) {
    for (const n of seg.split(/\s*(?:,|、|\s&\s|\sและ\s|\/)\s*/)) {
      const name = clean(n.replace(/^[\s:–-]+|[\s:–-]+$/g, '').replace(/^และ\s*/, ''));
      if (!name || name.length > 60 || NOT_A_NAME_RE.test(name)) continue;
      for (const r of rs) if (!out[r].includes(name)) out[r].push(name);
    }
  }
  return out;
}

// Lines that end the synopsis (or are skipped before it starts).
const STOP_LINE_RE = /^(?:ทดลองอ่าน|อ่านตัวอย่าง|อ่านทดลอง|รายละเอียด(?:สินค้า|หนังสือ)?\s*:?|ข้อมูลหนังสือ|ขนาด(?:หนังสือ|เล่ม)?\s*:?\s*\d|จำนวน(?:หน้า)?\s*:?\s*\d|เล่มละ\s*\d|ISBN|ราคา(?:ปก)?\s*:?\s*\d|หมายเหตุ|เงื่อนไข|รอบพรี|พรีออเดอร์|pre-?order|กำหนดส่ง|กำหนดการ|จัดส่ง|การจัดส่ง|ของแถม|แถมฟรี|สิ่งที่จะได้รับ|ประกอบด้วย|ภายในชุด|ในชุด(?:ประกอบ|มี)|สั่งซื้อ|หากสั่งซื้อ|ภาพสีทุกหน้า|มีเนื้อหา\s*\d|ราคาเล่มละ|ช่องทาง|วิธีสั่ง|โปรดอ่าน|มี\s*e-?book|ปัจจุบันต้นฉบับ|ต้นฉบับ\S*ยังไม่จบ|ไม่มีของแถม|https?:\/\/|หมวดหมู่\s*:|-{3,}|>|\*{2,}\s*warning|tw\s*:|#|นโยบาย|สภาพ\s*:|สถานะสินค้า|ระยะเวลา|ข้อมูลเบื้องต้น|เปิดรอบ|ผลงานเรื่อง|ชื่อไทย|ชื่อเรื่อง\s*:|ภาพสีทั้งเล่ม|ฉาก\s*:|สี\s*:|ลงสี|ดูแลการผลิต|ดำเนินการผลิต|กำกับศิลป์|จัดทำ|คาแรกเตอร์|ติดตามเพิ่มเติม)/i;
// Shop text anywhere in a line (return policy, price offers, links): ends the synopsis.
const STOP_ANY_RE = /สามารถเปลี่ยนหนังสือ|เปลี่ยนสินค้า|สั่งผ่านเว็บไซต์|ราคาเต็ม|shorturl|\bRAW\s*:|https?:\/\/|เขียนซาวด์|สตอรี่?บอร์ด|รอบสต็อก|รอบพรีออเดอร์|ของแถมพรีเมี่ยม|ติดตามเพิ่มเติม/i;
// Credit lines ("🍀เขียนโดย ...", "🍀ผู้แปล ...", "เนื้อเรื่อง : X ภาพ : Y"): read for credits, never part of the synopsis.
const CREDIT_LINE_RE = /^(?:เขียนโดย|ผู้เขียน|ผู้แต่ง|เรื่องโดย|วาดโดย|ภาพโดย|ภาพประกอบ|ผู้วาด|นักวาด|แปลโดย|ผู้แปล|บรรณาธิการ|ออกแบบปก|ปกโดย|ภาพปก|พิสูจน์อักษร|จัดรูปเล่ม|ศิลปกรรม|เนื้อเรื่อง\s*:|(?:แปล|ภาพ|วาด)(?=[\s:]))/;
const SYNOPSIS_MARK_RE = /^[-–=*~\s]*(?:เนื้อเรื่องย่อ|เรื่องย่อ|คำโปรย|เรื่องราว)[-–=*~\s]*:?\s*/;
const LEAD_SYMBOLS_RE = /^(?:\p{Extended_Pictographic}|[️‍•·*►▶♦◆])+\s*/u;
const LIST_HEAD_RE = /^(?:ในชุดประกอบด้วย|ประกอบด้วย|ของแถม\S*|แถมฟรี|สิ่งที่จะได้รับ|ภายในชุด\S*|ในชุด\S*)\s*:?\s*/;

/** Bonus list text -> items, without the book itself and shop-round notes. */
function bonusItems(text) {
  return String(text ?? '')
    .split(/\s*-\s+|\s*\n\s*/)
    .map((x) => clean(x.replace(LEAD_SYMBOLS_RE, '').replace(/^\d+\.\s*/, '').replace(LEAD_SYMBOLS_RE, '').replace(/\*[^*]*\*/g, ' ')))
    .filter((x) => x && x.length <= 160 && /[\p{L}\p{N}]{2}/u.test(x) && !/^(?:ชุด)?หนังสือ|^นิยาย|^(?:เล่ม\s*)?\d+$|^\(?รอบ|แถมจนกว่า|ไม่มีของแถม|จำนวนจำกัด|^-{2,}/.test(x));
}

/** Description -> { synopsis, isbn, bonus, credits } (name = product name, to drop the header line that repeats it) */
function splitDescription(desc, name = '') {
  if (!desc) return { synopsis: null, isbn: null, bonus: [], credits: null };
  // The shop text often runs "header🍀เขียนโดย X🍀แปลโดย Y" and "🐋เรื่องย่อ<story>" on one line: split them.
  const text = decodeMore(desc)
    .replace(/\s*((?:🍀|🎨|📌|❌|✅|⚠️?|🎁)+)/gu, '\n$1')
    .replace(/(\p{Extended_Pictographic}️?)\s*(?=เนื้อเรื่องย่อ|เรื่องย่อ|คำโปรย)/gu, '\n$1');
  const isbnM = text.match(/ISBN\s*:?\s*((?:97[89])[\d\s-]{10,16})/i);
  const isbn = isbnM ? isbn13(isbnM[1]) : null;
  const nameKey = normKey(parseName(name).stem);
  const story = [];
  const bonus = [];
  const credits = [];
  let marked = false;
  let started = false;
  let stopped = false;
  let inList = false;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    const bare = l.replace(LEAD_SYMBOLS_RE, '').trim();
    if (bare === '') {
      if (started && !stopped) story.push('');
      continue;
    }
    if (CREDIT_LINE_RE.test(bare)) {
      credits.push(bare);
      continue;
    }
    if (LIST_HEAD_RE.test(bare)) {
      inList = true;
      bonus.push(...bonusItems(bare.replace(LIST_HEAD_RE, '')));
      if (started) stopped = true;
      continue;
    }
    if (inList && (l !== bare || /^(?:[-–•]|\d+\.)/.test(bare))) {
      const item = bare.replace(/^(?:[-–•]\s*|\d+\.\s*)/, '').replace(LEAD_SYMBOLS_RE, '');
      if (item.length <= 160 || /^[-–•]/.test(bare)) {
        bonus.push(...bonusItems(item));
        continue;
      }
      // a long numbered "item" is the story itself ("3. "หัวเมืองฝ่ายเหนือแตกพ่าย ...")
      inList = false;
      started = true;
      stopped = false;
      story.length = 0;
      story.push(item);
      continue;
    }
    inList = false;
    if (SYNOPSIS_MARK_RE.test(bare)) {
      // an explicit "เรื่องย่อ" / "คำโปรย" marker: the synopsis starts here (drop anything kept before it)
      marked = true;
      started = true;
      stopped = false;
      story.length = 0;
      const rest = bare.replace(SYNOPSIS_MARK_RE, '').trim();
      if (rest) story.push(rest);
      continue;
    }
    if (STOP_LINE_RE.test(bare) || STOP_LINE_RE.test(l) || STOP_ANY_RE.test(bare)) {
      if (started) stopped = true;
      continue;
    }
    if (stopped) continue;
    // a lone "เล่ม 1" heading before the story
    if (/^เล่ม\s*\d+$/.test(bare) && !story.some(Boolean)) continue;
    if (!started) {
      // the header line that repeats the product name, a genre label ("🍀นิยายแปลจีน ช-ช"), a bracket label
      if (nameKey.length >= 3 && normKey(bare).includes(nameKey) && bare.length < 160) continue;
      if (/^\[[^\]]*\]$/.test(bare)) continue;
      if (/^(?:นิยาย|การ์ตูน|ม่านฮวา|ม่านฮว่า|มังฮวา|มังงะ|คอมิก)/.test(bare) && (bare.length < 40 || (bare.length < 120 && /แนว|แปล|ช-ช|ญ-ญ/.test(bare)))) continue;
      // a contents list without a header ("หนังสือเล่ม 9" / "- ที่คั่น ...")
      if (/^(?:ชุด)?หนังสือ\s*เล่ม\s*\d+/.test(bare) || /^[-–•]\s*\S/.test(bare)) {
        inList = true;
        if (/^[-–•]/.test(bare)) bonus.push(...bonusItems(bare.replace(/^[-–•]\s*/, '')));
        continue;
      }
    }
    started = true;
    story.push(l);
  }
  const s = story.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const synopsis = s.length >= (marked ? 30 : 60) ? s : null;
  return { synopsis, isbn, bonus: [...new Set(bonus)], credits: credits.length ? credits.join('\n') : null };
}

// ---------- main ----------

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${MAX !== Infinity ? `, max ${MAX}` : ''}`);
  const kitLike = { getText, status, warn };
  const { categories, products } = await discover(kitLike, SOURCE);
  const list = [...products.values()].sort((a, b) => a.id - b.id);
  const todo = list.slice(0, MAX === Infinity ? list.length : MAX);
  console.log(`sitemaps: ${categories.size} categories, ${list.length} products; reading ${todo.length}`);
  const rootOf = (catId) => {
    let c = categories.get(catId);
    let guard = 0;
    while (c && c.parent != null && guard++ < 10) c = categories.get(c.parent);
    return c ? c.id : catId;
  };

  const parsed = [];
  for (const [i, it] of todo.entries()) {
    status({ doing: 'Reading product pages', done: i + 1, total: todo.length });
    const html = await getText(it.url);
    if (!html) {
      warn(`product ${it.id}: page not available (${it.url})`);
      continue;
    }
    const p = parseLnwProduct(html);
    if (!p) {
      const t = html.match(/<title>([^<]*)/)?.[1];
      warn(`product ${it.id}${t ? ` "${clean(decodeMore(t).replace(/\s*-\s*สำนักพิมพ์ Clover Book\s*$/, ''))}"` : ''}: page has no LnwShop product payload (variant / option product?); left out`);
      continue;
    }
    p.name = decodeMore(p.name);
    p.description = decodeMore(p.description);
    p.sitemapCategories = [...it.categories].map(rootOf);
    if (p.category?.id) p.sitemapCategories.push(rootOf(p.category.id));
    p.sitemapCategories = [...new Set(p.sitemapCategories)];
    p.pageUrl = it.url;
    status({ series: p.name });
    parsed.push(p);
  }

  // Classify.
  const skipped = {};
  const skip = (reason, p) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
    console.log(`  skip ${p.id} ${p.name} — ${reason}`);
  };
  const books = [];
  const sets = [];
  const merch = [];
  const defective = [];
  for (const p of parsed) {
    const n = parseName(p.name);
    const cats = p.sitemapCategories;
    const comic = n.prefixComic || cats.some((c) => COMIC_CATEGORIES.has(c)) || /การ์ตูน|ม่านฮวา|มังฮวา|มังงะ|คอมิค|คอมิก|comic/i.test(p.name);
    const entry = { p, n, type: comic ? 'manga' : 'novel' };
    if (n.defect) {
      defective.push(entry);
      continue;
    }
    // Goods: matched on the cleaned title, so a book whose name only mentions a promo bonus stays a book.
    const merchRule = MERCH_RULES.find(([, re]) => re.test(n.stem));
    if (merchRule) {
      merch.push({ ...entry, merchType: merchRule[0] });
      continue;
    }
    if (n.setLike || (cats.includes(GOODS_CATEGORY) && !n.special)) sets.push(entry);
    else books.push(entry);
  }

  // Series of the single volumes.
  const seriesMap = new Map();
  const seriesKey = (type, title) => `${type}|${normKey(title)}`;
  const seriesFor = (type, title, original) => {
    const k = seriesKey(type, title);
    if (!seriesMap.has(k)) seriesMap.set(k, { ref: '', title, original_title: original ?? null, series_type: type, genres: [], source_categories: [], source_tags: [], books: [], merchandise: [] });
    const s = seriesMap.get(k);
    if (!s.original_title && original) s.original_title = original;
    return s;
  };
  /** The series named by a stem: the same type first, else any type (merchandise). */
  const findSeries = (stem, type = null) => {
    const k = normKey(stem);
    let best = null;
    for (const s of seriesMap.values()) {
      if (type && s.series_type !== type) continue;
      const sk = normKey(s.title);
      if (sk.length < 3) continue;
      if (k === sk || k.includes(sk) || (sk.includes(k) && k.length >= 4)) if (!best || sk.length > normKey(best.title).length) best = s;
    }
    return best;
  };
  const addSource = (s, p) => {
    for (const c of p.sitemapCategories) {
      const name = categories.get(c)?.segs?.at(-1) ?? String(c);
      if (!s.source_categories.includes(name)) s.source_categories.push(name);
      for (const g of GENRES_OF_CATEGORY.get(c) ?? []) if (!s.genres.includes(g)) s.genres.push(g);
    }
    for (const t of p.tags ?? []) {
      if (!s.source_tags.includes(t)) s.source_tags.push(t);
      const g = GENRE_OF_TAG.get(t.toLowerCase());
      if (g && !s.genres.includes(g)) s.genres.push(g);
    }
  };

  const makeBook = (e, { volume, editionType, editionNotes }) => {
    const { p } = e;
    const d = splitDescription(p.description, p.name);
    const credits = creditsOf(p.author ?? p.attrs?.find((a) => /ผู้แต่ง|ผู้เขียน|author/i.test(a.name))?.value ?? null);
    // Translators / illustrators are named only in the description ("🍀แปลโดย ...", "🍀ผู้แปล ...").
    const fromDesc = creditsOf(d.credits?.split('\n').filter((l) => !/^(?:บรรณาธิการ|ออกแบบปก|ปกโดย|ภาพปก|พิสูจน์อักษร|จัดรูปเล่ม|ศิลปกรรม)/.test(l)).join('\n') ?? null);
    for (const role of ['authors', 'illustrators', 'translators']) if (!credits[role].length) credits[role] = fromDesc[role];
    const isbnAttr = p.attrs?.find((a) => /isbn/i.test(a.name))?.value;
    const isbn = isbn13(isbnAttr) ?? isbn13(p.barcode) ?? d.isbn;
    // "<series> เล่ม N (notes)"; a set: "<series> เล่ม 1-5 (ชุด)". The raw shop name keeps shop prefixes and notes.
    const volPart = volume != null ? `เล่ม ${volume}` : editionType === 'boxset' && e.n.range ? `เล่ม ${e.n.range}` : null;
    const tail = [volPart, editionNotes ? `(${editionNotes})` : null, editionType === 'boxset' ? '(ชุด)' : null].filter(Boolean);
    const title = [e.n.stem, ...tail].join(' '); // rebuilt from the series title at the end
    return {
      ref: `${KEY}:${p.id}${volume != null && editionType === 'regular' ? `:${volume}` : ''}`,
      title,
      volume_number: volume,
      item_type: e.type,
      edition_type: editionType,
      edition_notes: editionNotes,
      cover_url: null,
      synopsis: d.synopsis,
      price: p.priceOld && p.priceOld > (p.price ?? 0) ? p.priceOld : p.price ?? null,
      currency: 'THB',
      isbn,
      product_url: p.url ?? p.pageUrl,
      publication_date: null,
      authors: credits.authors,
      illustrators: credits.illustrators,
      translators: credits.translators,
      bonus_items: d.bonus,
      _images: p.images ?? [],
      _id: p.id,
      _tail: tail,
      _stem: e.n.stem,
    };
  };
  const editionOf = (n) => (n.notes && /limited/i.test(n.notes) ? 'limited' : n.special || (n.notes && /special|พิเศษ/i.test(n.notes)) ? 'special' : 'regular');

  for (const e of books) {
    const { n } = e;
    const s = seriesFor(e.type, n.stem, n.original);
    addSource(s, e.p);
    // A second listing of the same volume and edition (a "[PRE ORDER] ... รอบผลิตใหม่" new print run): one book.
    const same = n.volume != null && s.books.find((b) => b.volume_number === n.volume && b.edition_type === editionOf(n) && (b.edition_notes ?? null) === (n.notes ?? null));
    if (same) {
      skip('re-listing of a volume already listed (new print run / pre-order)', e.p);
      warn(`product ${e.p.id} "${e.p.name}": same volume and edition as product ${same._id}; left out as a re-listing`);
      continue;
    }
    if (n.volume == null) {
      // a single-volume work ("... เล่มเดียวจบ") or a volume number the name does not give
      if (!/เล่มเดียวจบ|จบในเล่ม/.test(e.p.name)) warn(`product ${e.p.id} "${e.p.name}": no volume number in the name; volume left empty (one-shot or extra volume)`);
    }
    s.books.push(makeBook(e, { volume: n.volume, editionType: editionOf(n), editionNotes: n.notes }));
  }

  // Sets / premium bundles: skipped when the series has single volumes in the shop, else kept as a box set.
  for (const e of sets) {
    const s = findSeries(e.n.stem, e.type);
    if (s && s.books.some((b) => b.edition_type === 'regular' || b.edition_type === 'boxset')) {
      skip('set / bundle repackaging volumes already listed', e.p);
      addSource(s, e.p);
      continue;
    }
    const ns = s ?? seriesFor(e.type, e.n.stem, e.n.original);
    addSource(ns, e.p);
    warn(`product ${e.p.id} "${e.p.name}": set / bundle whose volumes are not listed on their own; kept as one boxset book`);
    ns.books.push(makeBook(e, { volume: null, editionType: 'boxset', editionNotes: e.n.notes }));
  }

  // Defective-stock listings ("มีตำหนิ"): skipped, except when they are the only listing of a book (the clean
  // listing sold out): a single volume the series does not list otherwise, or a set of a series with no other
  // regular volume / set. Kept with a warning; the cheaper plain set wins over a BOXSET of the same volumes.
  defective.sort((a, b) => Number(/box/i.test(a.p.name)) - Number(/box/i.test(b.p.name)) || a.p.id - b.p.id);
  for (const e of defective) {
    const { n } = e;
    const s = findSeries(n.stem, e.type);
    const hasRegular = s && s.books.some((b) => b.edition_type === 'regular' || b.edition_type === 'boxset');
    if (!n.setLike && n.volume != null && !(s && s.books.some((b) => b.edition_type === 'regular' && b.volume_number === n.volume))) {
      const ts = s ?? seriesFor(e.type, n.stem, n.original);
      addSource(ts, e.p);
      ts.books.push({ ...makeBook(e, { volume: n.volume, editionType: 'regular', editionNotes: n.notes }), price: null, _defect: true });
      warn(`product ${e.p.id} "${e.p.name}": defective-stock listing kept: the only listing of volume ${n.volume} (price left null: the listed price is the defect-stock price)`);
      continue;
    }
    if (n.setLike && n.range && !hasRegular) {
      const ts = s ?? seriesFor(e.type, n.stem, n.original);
      addSource(ts, e.p);
      ts.books.push({ ...makeBook(e, { volume: null, editionType: 'boxset', editionNotes: n.notes }), price: null, _defect: true });
      warn(`product ${e.p.id} "${e.p.name}": defective-stock set kept as one boxset book: the only listing of these volumes (price left null: the listed price is the defect-stock price)`);
      continue;
    }
    skip('defective-stock listing (มีตำหนิ)', e.p);
  }

  // Merchandise: attach to the series named in the product title, else a series of type "other".
  for (const e of merch) {
    let s = findSeries(e.n.stem);
    if (!s) {
      for (const cand of seriesMap.values()) if (normKey(e.p.name).includes(normKey(cand.title)) && normKey(cand.title).length >= 4) s = cand;
    }
    if (!s) {
      // the product tags name the series ("อโยธยาเอยาวดี" on character goods such as "ถุงเท้าเจ้าพี่")
      const tagged = [...seriesMap.values()].filter((c) => c.series_type !== 'other' && (e.p.tags ?? []).some((t) => normKey(t) === normKey(c.title)));
      if (tagged.length === 1) {
        s = tagged[0];
        warn(`product ${e.p.id} "${clean(shopClean(e.p.name))}": goods attached to series "${s.title}" by the product tag`);
      }
    }
    if (!s) {
      s = seriesFor('other', e.n.stem, null);
      warn(`product ${e.p.id} "${e.p.name}": merchandise without a matching book series; put in its own series (type other)`);
    }
    s.merchandise.push({
      ref: `${KEY}:${e.p.id}`,
      title: clean(shopClean(e.p.name)),
      merch_type: e.merchType,
      description: splitDescription(e.p.description, e.p.name).synopsis,
      image_url: e.p.images?.[0] ?? null,
      price: e.p.price ?? null,
      currency: 'THB',
      product_url: e.p.url ?? e.p.pageUrl,
    });
  }

  // Covers.
  const allBooks = [...seriesMap.values()].flatMap((s) => s.books);
  let checked = 0;
  for (const [i, b] of allBooks.entries()) {
    status({ doing: 'Checking covers', series: b.title, done: i + 1, total: allBooks.length });
    if (b._defect) {
      // the photos of a defective-stock listing show the damaged copies (product 124: a hand holding the books)
      warn(`product ${b._id} "${b.title}": defective-stock listing; its photos show the stock copies, not a flat cover; cover_url left null`);
      continue;
    }
    for (const [k, img] of b._images.slice(0, 3).entries()) {
      const size = await imageInfo(img);
      checked++;
      if (!size) {
        warn(`product ${b._id}: image size unknown (${img})`);
        continue;
      }
      if (size.height >= size.width * 1.2 && size.width >= MIN_COVER_WIDTH) {
        b.cover_url = img;
        if (k > 0) warn(`product ${b._id}: first image is not a flat portrait cover; used image #${k + 1} (${size.width}x${size.height})`);
        if (COVER_NOTES[b._id]) warn(`product ${b._id} "${b.title}": cover ${COVER_NOTES[b._id]}`);
        break;
      }
      if (size.height >= size.width * 1.2) warn(`product ${b._id}: cover candidate only ${size.width}px wide; not used`);
    }
    if (!b.cover_url) warn(`product ${b._id} "${b.title}": no flat portrait cover >= ${MIN_COVER_WIDTH}px (the shop photos are square 3D mock-ups / promo images); cover_url left null`);
  }

  // Series title: the listings spell it differently ("Vampire company" / "Vampire Company"); take the variant with
  // the most capitals. Book titles: "<series> เล่ม N (notes)".
  for (const s of seriesMap.values()) {
    const variants = [...new Set(s.books.map((b) => b._stem).filter((x) => x && normKey(x) === normKey(s.title)))];
    const caps = (x) => (x.match(/[A-Z]/g) ?? []).length;
    if (variants.length > 1) s.title = variants.sort((a, b) => caps(b) - caps(a))[0];
    for (const b of s.books) b.title = [s.title, ...(b._tail ?? [])].join(' ');
  }
  // Authors: the shop's author field drifts between volumes ("ซุกอิม (숙임)" / "Sookym", one volume of a manhua
  // credited to another series' writer, empty fields). The list most volumes share is used for every volume.
  for (const s of seriesMap.values()) {
    const counts = new Map();
    for (const b of s.books) if (b.authors.length) counts.set(JSON.stringify(b.authors), (counts.get(JSON.stringify(b.authors)) ?? 0) + 1);
    if (!counts.size) continue;
    const [bestKey, bestN] = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (bestN < 2 && s.books.length > 1) continue; // no majority
    const best = JSON.parse(bestKey);
    const changed = s.books.filter((b) => JSON.stringify(b.authors) !== bestKey);
    for (const b of changed) {
      warn(`product ${b._id} "${b.title}": authors ${b.authors.length ? JSON.stringify(b.authors) : '(none)'} set to the series majority ${bestKey}`);
      b.authors = [...best];
    }
  }

  // A synopsis found in two different series is a copy-paste slip in the shop (Vampire Company 4-6 carry the
  // text of หลังจากสุดยอดเพลเยอร์วางมือ 3); which one it belongs to cannot be told safely, so it is dropped from both.
  const seriesOfSynopsis = new Map();
  for (const s of seriesMap.values()) for (const b of s.books) if (b.synopsis) seriesOfSynopsis.set(b.synopsis, new Set([...(seriesOfSynopsis.get(b.synopsis) ?? []), s]));
  for (const [text, set] of seriesOfSynopsis) {
    if (set.size < 2) continue;
    const hit = [...set].flatMap((s) => s.books.filter((b) => b.synopsis === text));
    warn(`the same synopsis is listed for ${[...set].map((s) => `"${s.title}"`).join(' and ')} (products ${hit.map((b) => b._id).join(', ')}): a shop copy-paste slip; synopsis left null on all of them`);
    for (const b of hit) b.synopsis = null;
  }

  // Refs, sort, duplicate checks.
  const seriesList = [...seriesMap.values()].filter((s) => s.books.length || s.merchandise.length);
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
    const dupes = vols.filter((v, i) => vols.indexOf(v) !== i);
    if (dupes.length) warn(`series "${s.title}": regular volume(s) ${[...new Set(dupes)].join(', ')} listed more than once (re-listing / reprint?)`);
    for (const b of s.books) for (const k of Object.keys(b)) if (k.startsWith('_')) delete b[k];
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
      merchandise: seriesList.reduce((n, s) => n + s.merchandise.length, 0),
      with_cover: all.filter((b) => b.cover_url).length,
      with_isbn: all.filter((b) => b.isbn).length,
      with_synopsis: all.filter((b) => b.synopsis).length,
      series_with_genres: seriesList.filter((s) => s.genres.length).length,
      with_authors: all.filter((b) => b.authors.length).length,
      products_in_sitemaps: list.length,
      products_read: parsed.length,
      images_checked: checked,
      skipped,
      notes: [
        'price = the shop old (list) price when higher than the current price, else the current price',
        'genres from the shop root category (BL / GL / ชายหญิง / แฟนตาซี) and genre-like tags; all categories and tags are kept in series.source_categories / source_tags',
        'series_type manga = the comic categories (8 BL, 11 GL) or a comic prefix in the name (ม่านฮวา / หนังสือการ์ตูน / [คอมิก] ...); everything else is novel',
        'cover_url is null throughout when the shop photo is a square 3D mock-up / promo image (the store has no flat front covers)',
        'the store lists no ISBN; publication dates are not given',
        'defective-stock ("มีตำหนิ") listings are skipped unless they are the only listing of a volume or set (then kept as a book with price null, with a warning)',
        'sets / bundles are skipped when the series has its own single volumes; otherwise kept as one boxset book (title "<series> เล่ม 1-N (ชุด)")',
        '"Special set / PREMIUM SET ... เล่ม N" = one volume sold with goods: edition_type special; goods listings are series merchandise',
        'authors: the list most volumes of a series share is used for every volume (the shop field drifts); synopsis texts shared by two series are dropped',
      ],
    },
    warnings,
    series: seriesList,
  };
  if (MAX !== Infinity) out.summary.partial = `--max ${MAX}: only the first ${todo.length} of ${list.length} products`;
  status({ doing: 'Writing data file', series: null });
  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  const tmp = OUT_FILE.replace(/\.json$/, '.tmp');
  await fs.writeFile(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, OUT_FILE);
  console.log(`Wrote ${OUT_FILE}`);
  console.log(`series ${seriesList.length}, books ${all.length}, merch ${out.summary.merchandise}, covers ${out.summary.with_cover}, synopsis ${out.summary.with_synopsis}, isbn ${out.summary.with_isbn}, skipped ${JSON.stringify(skipped)}, warnings ${warnings.length}`);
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
