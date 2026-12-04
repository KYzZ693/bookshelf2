#!/usr/bin/env node
/*
 * Jamsai (https://www.jamsai.com) catalog scraper for Book Shelf.
 *
 * Usage:
 *   node scripts/scrapers/jamsai.mjs              full crawl (cache first, then network)
 *   node scripts/scrapers/jamsai.mjs --offline    rebuild the JSON from the on-disk cache only
 *   node scripts/scrapers/jamsai.mjs --max 50     only the first 50 product URLs (quick test)
 *
 * Output: scripts/data/jamsai.json (see SCRAPER_SPEC.md for the shape).
 * Only brands everY, Enter Books, JLS, Glow and overgraY are imported.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'jamsai';
const PUBLISHER = 'Jamsai';
const SHOP = 'https://www.jamsai.com';
const IMG_BASE = 'https://images.www.jamsai.com/';
const UA = 'BookShelfImporter/1.0 (catalog sync)';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(HERE, '..');
const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', KEY);
const OUT_FILE = path.join(SCRIPTS_DIR, 'data', `${KEY}.json`);

const argv = process.argv.slice(2);
const OFFLINE = argv.includes('--offline');
const maxIdx = argv.indexOf('--max');
const MAX = maxIdx >= 0 ? Number(argv[maxIdx + 1]) : Infinity;

const started = Date.now();
const warnings = [];
const warn = (msg) => {
  warnings.push(msg);
  console.warn(`WARN ${msg}`);
};

/* ------------------------------------------------------------------ fetching */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let crawlDelayMs = 1000; // never faster than 1 request per second
let lastRequestAt = 0;
let disallowedPrefixes = [];
let requests = 0;

function cacheFile(url) {
  const h = createHash('sha1').update(url).digest('hex');
  return path.join(CACHE_DIR, h.slice(0, 2), `${h}.bin`);
}

async function throttle() {
  const wait = lastRequestAt + crawlDelayMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

function isDisallowed(url) {
  const p = new URL(url).pathname;
  return disallowedPrefixes.some((d) => p.startsWith(d));
}

/** Returns a Buffer, or null when the page does not exist / cannot be fetched. Cached by URL. */
async function get(url, { allowDisallowed = false } = {}) {
  const file = cacheFile(url);
  if (existsSync(file)) {
    const buf = await readFile(file);
    return buf.length ? buf : null; // empty file = cached 404
  }
  if (OFFLINE) return null;
  if (!allowDisallowed && isDisallowed(url)) {
    warn(`robots.txt disallows ${url}, skipped`);
    return null;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    await throttle();
    requests++;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' } });
      if (res.status === 404) {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, Buffer.alloc(0));
        return null;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, buf);
      return buf;
    } catch (err) {
      if (attempt === 3) {
        warn(`fetch failed after 3 attempts: ${url} (${err.message})`);
        return null;
      }
      await sleep(2000 * attempt);
    }
  }
  return null;
}

async function loadRobots() {
  const buf = await get(`${SHOP}/robots.txt`, { allowDisallowed: true });
  if (!buf) {
    warn('robots.txt not available; using the 1 request/second default');
    return;
  }
  let inStar = false;
  for (const raw of buf.toString('utf8').split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') inStar = value === '*';
    else if (inStar && field === 'disallow' && value) disallowedPrefixes.push(value);
    else if (inStar && field === 'crawl-delay') {
      const secs = Number(value);
      if (secs > 0) crawlDelayMs = Math.max(crawlDelayMs, secs * 1000);
    }
  }
}

/* ------------------------------------------------------------------ parsing helpers */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

/** HTML product description -> plain text with \n line breaks. */
function htmlToText(html) {
  if (!html) return null;
  const text = decodeEntities(
    html
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h\d)\s*>/gi, '\n')
      .replace(/<li[^>]*>/gi, '- ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/ /g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l) => !/^[━─═_-]{3,}$/.test(l)) // decorative rules
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text || null;
}

function cleanText(s) {
  return typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '';
}

/** Splits a credit string into names; drops role words. */
const ROLE_WORDS = /^(เรื่อง|ภาพ|แปล|ผู้แต่ง|ผู้วาด|ผู้แปล|ผู้เขียน|นักแปล|นักเขียน|วาดภาพ|เขียนโดย|แปลโดย|original|story|art|illustration|translation)\s*[:：]?\s*/i;
function splitCredits(list) {
  const out = [];
  for (const entry of list ?? []) {
    const raw = typeof entry === 'string' ? entry : entry?.name;
    for (const part of cleanText(raw).split(/\s*[\/,]\s*|\s+และ\s+/)) {
      const name = cleanText(part.replace(ROLE_WORDS, ''));
      if (name && !/^[-–—.?]+$/.test(name) && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

/** Bangkok-time calendar date from a UTC ISO timestamp (Jamsai stores midnight Bangkok as 17:00Z). */
function bangkokDate(iso) {
  if (!iso) return null;
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** Image pixel size from PNG / JPEG / WebP header bytes. */
function imageSize(buf) {
  if (!buf || buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = buf.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ Next.js data */

function parseNextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

let buildId = null;

/** pageProps.product for a product-details URL, via the _next/data JSON or the HTML fallback. */
async function loadProduct(pageUrl) {
  if (buildId) {
    const u = new URL(pageUrl);
    const jsonUrl = `${SHOP}/_next/data/${buildId}${u.pathname.replace(/\/$/, '')}.json`;
    const buf = await get(jsonUrl);
    if (buf) {
      try {
        return JSON.parse(buf.toString('utf8')).pageProps?.product ?? null;
      } catch {
        /* fall through to HTML */
      }
    }
  }
  const html = await get(pageUrl);
  if (!html) return null;
  const nd = parseNextData(html.toString('utf8'));
  return nd?.props?.pageProps?.product ?? null;
}

/* ------------------------------------------------------------------ brand / type rules */

// Only these publisher brands are imported. Keys are letters-only lowercase brand names.
const BRANDS = {
  every: { label: 'everY', type: 'light_novel' }, // translated light novels / BL novels
  enterbooks: { label: 'Enter Books', type: 'novel' }, // Chinese web novels
  jls: { label: 'JLS+', type: 'novel' }, // Thai romance novels
  glow: { label: 'Glow', type: 'novel' }, // translated short-story / literary novels
  overgray: { label: 'overGraY', type: 'novel' }, // Thai BL novels
};
const brandKey = (name) => String(name ?? '').toLowerCase().replace(/[^a-z]/g, '');

function includedBrand(product) {
  for (const b of product.brands ?? []) {
    const hit = BRANDS[brandKey(b?.name)];
    if (hit) return { ...hit, name: b.name };
  }
  return null;
}

/* ------------------------------------------------------------------ title rules */

const EDITION_RULES = [
  { re: /value\s*box|box\s*set|boxset|special\s*set|special\s*edition\s*set|บ็อกซ์เซ็ต|บ็อกซ์เซต|บ็อกเซ็ต|\+\s*box\b|แพ็กคู่|แพ็คคู่|\(\s*\d+\s*เล่มจบ\s*\)/i, edition: 'boxset' },
  { re: /limited\s*edition|ลิมิเต็ด|ลิมิเต็ท|limited/i, edition: 'limited' },
  { re: /exclusive|เอ็กซ์คลูซีฟ|เอ็กคลูซีฟ/i, edition: 'exclusive' },
  { re: /special\s*edition|ฉบับพิเศษ|special/i, edition: 'special' },
];
const EDITION_NOTE_ONLY = /new\s*edition|ฉบับพิมพ์ใหม่/i;

/** Removes volume numbers, edition words, shop prefixes and brackets from a title. */
function seriesTitleFrom(title) {
  let t = cleanText(title);
  t = t.replace(/\[[^\]]*\]/g, ' '); // [Pre-Order], [NOVEL], [Special Set], [Chuan Shu] ...
  t = t.replace(/\((?:[^()]*\+\s*box|[^()]*เล่มจบ|[^()]*จบแล้ว|[^()]*new\s*edition|[^()]*ฉบับพิมพ์ใหม่|[^()]*special\s*edition[^()]*)\)/gi, ' ');
  t = t.replace(/\(\s*\)/g, ' ');
  t = t.replace(/^\s*(?:value\s*box|box\s*set|boxset|special\s*set)\b/i, ' ');
  t = t.replace(/\bvalue\s*box\b|\bbox\s*set\b|\bspecial\s*edition\s*set\b|\bspecial\s*set\b/gi, ' ');
  t = t.replace(/\+\s*box\b/gi, ' ');
  t = t.replace(/เล่ม(?:ที่)?\s*\d+(?:\.\d+)?(?:\s*-\s*\d+)?/g, ' ');
  t = t.replace(/\b(?:vol|volume)\.?\s*\d+(?:\.\d+)?/gi, ' ');
  t = t.replace(/\b(?:limited edition|special edition|exclusive edition|new edition)\b/gi, ' ');
  t = t.replace(/ฉบับพิเศษ|ฉบับจำกัด|ฉบับพิมพ์ใหม่|บ็อกซ์เซ็ต|บ็อกซ์เซต|บ็อกเซ็ต|แพ็กคู่|แพ็คคู่/g, ' ');
  t = t.replace(/\bComic\b(?=\s)/gi, ' ');
  t = t.replace(/\bJamsai\b|จำศีล|แจมซาย/gi, ' ');
  // "Series : subtitle" -> the part before the colon is the series
  const colon = t.match(/^(.{4,}?)\s+:\s+\S/);
  if (colon) t = colon[1];
  t = t.replace(/\s*\(\s*\d+\s*\)\s*$/g, ' '); // trailing "(2)"
  t = t.replace(/\s+\d{1,2}\s*-\s*\d{1,2}\s*$/, ' '); // trailing volume range "1-2"
  t = t.replace(/\s+\d{1,2}(?:\.\d+)?\s*$/, ' '); // trailing bare volume number
  t = t.replace(/\s*[-–|:]\s*$/g, ' ');
  t = t.replace(/^\s*[-–|:]\s*/g, ' ');
  return cleanText(t);
}

/** Volume number from "เล่ม N", "Vol N", or a trailing bare number ("ตรารักสายเลือดบาป 3"). */
function volumeFrom(title) {
  const t = cleanText(title);
  const m =
    t.match(/เล่ม(?:ที่)?\s*(\d+(?:\.\d+)?)(?!\s*-)/) ||
    t.match(/\bvol(?:ume)?\.?\s*(\d+(?:\.\d+)?)/i);
  if (m) return Number(m[1]);
  if (/\d\s*เล่มจบ|\+\s*box|value\s*box|box\s*set|special\s*set|แพ็ก|\d+\s*-\s*\d+/i.test(t)) return null;
  const trailing = t.match(/\s(\d{1,2}(?:\.\d+)?)\s*(?:\([^)]*\))?\s*$/);
  return trailing ? Number(trailing[1]) : null;
}

function editionFrom(title) {
  const found = [];
  for (const rule of EDITION_RULES) {
    const m = title.match(rule.re);
    if (m) found.push({ edition: rule.edition, text: m[0] });
  }
  const notes = [];
  for (const f of found) if (!notes.includes(f.text.trim())) notes.push(f.text.trim());
  const extra = title.match(EDITION_NOTE_ONLY);
  if (extra && !notes.includes(extra[0])) notes.push(extra[0]);
  if (!found.length) return { edition_type: 'regular', edition_notes: notes.length ? notes.join(', ') : null };
  return { edition_type: found[0].edition, edition_notes: notes.join(', ') };
}

/* ------------------------------------------------------------------ genres */

const GENRE_RULES = [
  [/นิยายวาย|วาย\s*\(Y\)|นิยายวาย/, "Boys' Love"],
  [/นิยายรัก|โรแมนติก/, 'Romance'],
  [/แฟนตาซี/, 'Fantasy'],
  [/สืบสวน/, 'Mystery'],
  [/ผจญภัย/, 'Adventure'],
  [/ดราม่า/, 'Drama'],
  [/Sci-?fi/i, 'Sci-Fi'],
  [/กำลังภายใน|บู๊/, 'Wuxia'],
  [/เรื่องสั้น/, 'Short Stories'],
  [/วรรณกรรม/, 'Literary Fiction'],
];

function genresFrom(product) {
  const out = [];
  for (const c of product.categories2 ?? []) {
    for (const [re, g] of GENRE_RULES) if (re.test(c.name ?? '') && !out.includes(g)) out.push(g);
  }
  return out;
}

/* ------------------------------------------------------------------ merch */

function merchTypeFrom(title) {
  const t = title.toLowerCase();
  if (/อะคริลิก|acrylic|standee|สแตนดี้|สแตนดี/.test(t)) return 'acrylic_stand';
  if (/พวงกุญแจ|keychain|key ring|charm/.test(t)) return 'keychain';
  if (/โปสการ์ด|postcard/.test(t)) return 'postcard';
  if (/โปสเตอร์|poster/.test(t)) return 'poster';
  if (/ที่คั่น|bookmark/.test(t)) return 'bookmark';
  if (/ผ้าแขวน|tapestry/.test(t)) return 'tapestry';
  if (/ฟิกเกอร์|figure/.test(t)) return 'figure';
  if (/การ์ด|card|ticket|เซ็ต/.test(t)) return 'character_goods';
  return 'other';
}

/* ------------------------------------------------------------------ main */

async function main() {
  console.log(`Jamsai scraper ${OFFLINE ? '(offline, cache only)' : '(network, cache first)'}`);
  await mkdir(CACHE_DIR, { recursive: true });
  await loadRobots();

  // 1. sitemap -> product URLs
  const sitemap = await get(`${SHOP}/sitemap.xml`);
  if (!sitemap) throw new Error('sitemap.xml unavailable');
  const productUrls = [];
  const seenUrl = new Set();
  for (const m of sitemap.toString('utf8').matchAll(/<loc>\s*([^<\s]+?)\s*<\/loc>/g)) {
    const url = decodeEntities(m[1]);
    if (!/\/product-details\/[^/]+\/[^/]+\/?$/.test(new URL(url).pathname)) continue;
    const norm = url.endsWith('/') ? url : `${url}/`;
    if (seenUrl.has(norm)) continue;
    seenUrl.add(norm);
    productUrls.push(norm);
  }
  console.log(`sitemap: ${productUrls.length} product URLs`);

  // 2. buildId (changes per deploy) from the first product page
  const firstHtml = await get(productUrls[0]);
  buildId = firstHtml ? parseNextData(firstHtml.toString('utf8'))?.buildId ?? null : null;
  if (!buildId) warn('could not read Next.js buildId; using HTML pages only');

  // 3. product JSON
  const urls = productUrls.slice(0, MAX);
  const products = new Map(); // product id -> product
  let n = 0;
  for (const url of urls) {
    n++;
    if (n % 200 === 0) console.log(`  fetched ${n}/${urls.length} (network requests so far: ${requests})`);
    const p = await loadProduct(url);
    if (!p) {
      warn(`no product data: ${url}`);
      continue;
    }
    if (!products.has(p.id)) products.set(p.id, { ...p, _url: url });
  }
  console.log(`products loaded: ${products.size} (network requests: ${requests})`);

  // 4. classify, group, check covers
  const data = await build([...products.values()]);
  await mkdir(path.dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`wrote ${OUT_FILE} in ${secs}s`);
  console.log(JSON.stringify(data.summary, null, 2));
}

/* ------------------------------------------------------------------ build */

async function build(products) {
  const skipped = {};
  const skip = (reason) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  const series = new Map(); // seriesKey -> series object
  const merchCandidates = [];
  const bookRows = []; // { s, book } for cover checks

  for (const p of products) {
    const type = p.product_type?.name;
    if (type === 'Lifestyle') {
      merchCandidates.push(p); // merch is only kept when tied to an included series
      continue;
    }
    const brand = includedBrand(p);
    if (!brand) {
      const names = (p.brands ?? []).map((b) => b?.name).filter(Boolean);
      skip(names.length ? `other brand: ${names.join(', ')}` : 'no brand');
      continue;
    }
    if (!['Book', 'ValueBox', 'BoxSet'].includes(type)) {
      skip(`product type: ${type ?? 'unknown'}`);
      continue;
    }
    addBook(p, brand);
  }

  function addBook(p, brand) {
    const rawTitle = cleanText(p.original_name || p.display_name);
    const baseTitle = seriesTitleFrom(rawTitle) || rawTitle;
    const isComic = /\bcomic\b|การ์ตูน|มังงะ|มังฮวา/i.test(rawTitle);
    const itemType = isComic ? 'manga' : brand.type ?? 'other';
    const key = `${baseTitle}|${itemType}`;
    let s = series.get(key);
    if (!s) {
      s = {
        ref: '',
        title: baseTitle,
        original_title: null,
        series_type: itemType,
        genres: [],
        books: [],
        merchandise: [],
        _romaji: p.original_name_en && p.original_name_en !== '-' ? p.original_name_en : null,
      };
      series.set(key, s);
    }
    for (const g of genresFrom(p)) if (!s.genres.includes(g)) s.genres.push(g);
    const ed = editionFrom(rawTitle);
    const sku = String(p.skuid ?? '').trim();
    const volume = volumeFrom(rawTitle);
    const book = {
      ref: `${KEY}:${p.id}`,
      title: rawTitle,
      volume_number: volume,
      item_type: itemType,
      edition_type: ed.edition_type,
      edition_notes: ed.edition_notes,
      cover_url: coverUrl(p),
      synopsis: htmlToText(p.short_description) ?? htmlToText(p.long_description),
      price: Number(p.price) || 0,
      currency: 'THB',
      isbn: /^97[89]\d{10}$/.test(sku) && !sku.startsWith('9780000') ? sku : null, // 9780000… = internal codes
      product_url: p._url,
      publication_date: bangkokDate(p.published_date),
      authors: splitCredits(p.writers),
      illustrators: splitCredits(p.illustrators),
      translators: splitCredits(p.translators),
      bonus_items: [],
    };
    s.books.push(book);
    bookRows.push({ s, book, p });
  }

  // novel and manga of the same work stay separate; the novel gets " (นิยาย)" when both exist
  const byBase = new Map();
  for (const s of series.values()) {
    if (!byBase.has(s.title)) byBase.set(s.title, []);
    byBase.get(s.title).push(s);
  }
  for (const group of byBase.values()) {
    const types = new Set(group.map((s) => s.series_type));
    if (group.length > 1 && types.has('manga')) {
      for (const s of group) if (s.series_type !== 'manga') s.title = `${s.title} (นิยาย)`;
    }
  }

  // unique, stable series refs
  const usedRefs = new Map();
  for (const s of series.values()) {
    const base = `${KEY}:series:${slug(s.title.replace(/\s*\(นิยาย\)$/, ''))}-${s.series_type}`;
    const n = (usedRefs.get(base) ?? 0) + 1;
    usedRefs.set(base, n);
    s.ref = n === 1 ? base : `${base}-${n}`;
    if (s._romaji) {
      const r = cleanText(s._romaji.replace(/\s*\d+\s*$/, ''));
      s.original_title = r && r !== s.title ? r : null;
    }
    delete s._romaji;
  }

  // merchandise: attach to the included series whose title appears in the merch title (longest match)
  const norm = (x) => String(x).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const seriesNorm = [...series.values()].map((s) => ({ s, n: norm(s.title.replace(/\s*\(นิยาย\)$/, '')) }))
    .filter((x) => x.n.length >= 4);
  let merchCount = 0;
  for (const p of merchCandidates) {
    const title = cleanText(p.original_name || p.display_name);
    const nt = norm(title);
    let best = null;
    for (const x of seriesNorm) {
      if (nt.includes(x.n) && (!best || x.n.length > best.n.length)) best = x;
    }
    if (!best) {
      skip('lifestyle goods not tied to an included series');
      continue;
    }
    const img = [p.image_path, ...(p.product_images ?? []).map((i) => i.image_path)].find((x) => typeof x === 'string');
    best.s.merchandise.push({
      ref: `${KEY}:${p.id}`,
      title,
      merch_type: merchTypeFrom(title),
      description: htmlToText(p.short_description),
      image_url: img ? encodeURI(IMG_BASE + img) : null,
      price: Number(p.price) || 0,
      currency: 'THB',
      product_url: p._url,
    });
    merchCount++;
  }

  // covers: flat front only, checked for pixel width
  const coverCache = new Map();
  for (const { book, p } of bookRows) {
    if (!book.cover_url) {
      warn(`no flat front cover (cover_F) in product data: ${book.product_url}`);
      continue;
    }
    if (!coverCache.has(book.cover_url)) {
      const buf = await get(book.cover_url);
      const size = imageSize(buf);
      if (!buf) warn(`cover not available: ${book.cover_url}`);
      else if (!size) warn(`cover is not a readable image: ${book.cover_url}`);
      else if (size.width < 300) warn(`low-res cover (${size.width}px wide): ${book.cover_url}`);
      coverCache.set(book.cover_url, size);
    }
  }

  for (const s of series.values()) {
    s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9));
  }
  const seriesList = [...series.values()].filter((s) => s.books.length || s.merchandise.length);
  const booksCount = seriesList.reduce((a, s) => a + s.books.length, 0);
  const withIsbn = seriesList.reduce((a, s) => a + s.books.filter((b) => b.isbn).length, 0);
  const withSyn = seriesList.reduce((a, s) => a + s.books.filter((b) => b.synopsis).length, 0);
  return {
    publisher: PUBLISHER,
    key: KEY,
    source: SHOP,
    generated_at: new Date().toISOString(),
    summary: {
      series: seriesList.length,
      books: booksCount,
      merchandise: merchCount,
      with_isbn: withIsbn,
      with_synopsis: withSyn,
      skipped,
    },
    warnings,
    series: seriesList,
  };
}

function slug(s) {
  return cleanText(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
}

const NOT_FRONT = /back|cover[ _-]?b|_b\.|mock|banner|poster|promo|bookmark|postcard|tapestry|acrylic|standee|keychain/i;

/**
 * Flat front cover URL (percent-encoded). The product's main image (the page's imageUrl) is the front cover
 * on this shop; back covers, mock-ups and promo images are skipped. Null when none qualifies.
 */
function coverUrl(p) {
  const main = typeof p.image_path === 'string' ? p.image_path : '';
  if (main && !NOT_FRONT.test(main.split('/').pop())) {
    return encodeURI(IMG_BASE + main);
  }
  const front = (p.product_images ?? []).map((i) => i.image_path).find(
    (x) => typeof x === 'string' && /front|cover[ _-]?f/i.test(x.split('/').pop()) && !NOT_FRONT.test(x.split('/').pop()),
  );
  return front ? encodeURI(IMG_BASE + front) : null;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
