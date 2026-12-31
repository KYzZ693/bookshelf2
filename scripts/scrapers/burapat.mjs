#!/usr/bin/env node
// Burapat Comics (burapatcomics.com) catalog scraper.
//
// Usage:
//   node scripts/scrapers/burapat.mjs             crawl (cached) and write scripts/data/burapat.json
//   node scripts/scrapers/burapat.mjs --offline   rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/burapat.mjs --max 20    stop after 20 products (quick test)
//
// Reads only public product pages (/productdetail/<id>) and the product images they link to.
// robots.txt: "Disallow:" is empty for all agents and no Crawl-delay is set.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'burapat';
const PUBLISHER = 'Burapat';
const SOURCE = 'https://www.burapatcomics.com';
const IMAGE_HOST = 'https://apimain.burapatcomics.com';
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const MIN_INTERVAL_MS = 3500;
const ID_CEILING = 1500; // hard upper bound for the id scan
const MISS_STOP = 60; // stop the id scan after this many consecutive misses following the last hit
const MIN_COVER_WIDTH = 300;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(HERE, '..');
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

const warnings = [];
const warn = (msg) => {
  warnings.push(msg);
  console.warn('WARN:', msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha1 = (s) => createHash('sha1').update(s).digest('hex');

// ---------- HTTP with on-disk cache and 1 request / 3.5 s throttle ----------

let lastRequestAt = 0;
async function throttle() {
  const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

// Returns { status, body: Buffer|null, finalUrl } or { status: null, body: null } when unavailable.
async function fetchCached(url) {
  const h = sha1(url);
  const metaPath = path.join(CACHE_DIR, `${h}.meta.json`);
  const bodyPath = path.join(CACHE_DIR, `${h}.body`);
  try {
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
    // The shop answers HTTP 500 for ids that do not exist. A 500 that survived the retries is cached for
    // MISS_TTL_DAYS, then fetched again (5xx can also be a temporary outage).
    const fresh = meta.status < 500 || OFFLINE || (meta.fetchedAt && Date.now() - Date.parse(meta.fetchedAt) < MISS_TTL_DAYS * 864e5);
    if (fresh) {
      const body = meta.status === 200 ? await fs.readFile(bodyPath) : null;
      return { status: meta.status, body, finalUrl: meta.finalUrl };
    }
  } catch {
    // not cached
  }
  if (OFFLINE || rateLimited) return { status: null, body: null, finalUrl: null };

  // Retry failures twice with backoff (3s, 6s). Only definite answers (2xx/3xx/4xx except 429) are cached:
  // HTTP 5xx and network errors are temporary and never cached. The shop also answers 500 for ids that do
  // not exist, so a 500 that survives the retries counts as a miss for this run only (re-tried next run).
  let lastStatus = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(3000 * 2 ** (attempt - 1));
    await throttle();
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'th,en;q=0.8' },
        redirect: 'follow',
        signal: AbortSignal.timeout(30000),
      });
    } catch (err) {
      if (attempt === 2) warn(`fetch failed after retries: ${url} (${err.message})`);
      continue;
    }
    if (res.status === 429) {
      // Too many requests: stop calling the shop for the rest of this run instead of retrying.
      rateLimited = true;
      await res.arrayBuffer().catch(() => null);
      warn(`HTTP 429 from the shop: stopping requests for this run (${url})`);
      return { status: 429, body: null, finalUrl: null };
    }
    if (res.status >= 500) {
      lastStatus = res.status;
      await res.arrayBuffer().catch(() => null);
      if (attempt === 2) {
        if (res.status === 500) {
          serverErrors500.push(url);
          await fs.mkdir(CACHE_DIR, { recursive: true });
          await fs.writeFile(metaPath, JSON.stringify({ status: 500, finalUrl: url, fetchedAt: new Date().toISOString() }));
        }
        else warn(`HTTP ${res.status} after retries: ${url}`);
      }
      continue;
    }
    const body = Buffer.from(await res.arrayBuffer());
    const meta = { status: res.status, finalUrl: res.url, fetchedAt: new Date().toISOString() };
    await fs.mkdir(CACHE_DIR, { recursive: true });
    if (res.status === 200) await fs.writeFile(bodyPath, body);
    await fs.writeFile(metaPath, JSON.stringify(meta));
    return { status: res.status, body: res.status === 200 ? body : null, finalUrl: res.url };
  }
  return { status: lastStatus, body: null, finalUrl: null };
}
const serverErrors500 = []; // URLs that still answered HTTP 500 after the retries (cached for MISS_TTL_DAYS)
const MISS_TTL_DAYS = 14;
let rateLimited = false;

async function fetchText(url) {
  const r = await fetchCached(url);
  return r.status === 200 && r.body ? r.body.toString('utf8') : null;
}

// ---------- text helpers ----------

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…' };
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED_ENTITIES[n.toLowerCase()] ?? m);
}

// HTML fragment -> plain text with \n line breaks.
function htmlToText(html) {
  const t = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(t)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== ''))
    .join('\n')
    .trim();
}

const clean = (s) => (s == null ? null : s.replace(/\s+/g, ' ').trim() || null);

// ---------- product page parsing ----------

function parseProduct(id, html, finalUrl) {
  if (finalUrl && !finalUrl.includes(`/productdetail/${id}`)) return null; // redirected elsewhere
  const h2 = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>\s*<h5[^>]*>\s*รหัสสินค้า/);
  if (!h2) return null;
  const title = clean(htmlToText(h2[1]));
  if (!title) return null;

  const cat = html.match(/หมวดหมู่สินค้า\s*([^<]*?)\s*<\/h5>/);
  const category = cat ? clean(decodeEntities(cat[1])) : null;

  const price = html.match(/ราคาปกติ:\s*([\d,]+(?:\.\d+)?)\s*บาท/);

  const descStart = html.indexOf('รายละเอียดสินค้า</h3>');
  let description = null;
  if (descStart >= 0) {
    let slice = html.slice(descStart + 'รายละเอียดสินค้า</h3>'.length, descStart + 6000);
    const end = slice.search(/สินค้าแนะนำ|<script/);
    if (end >= 0) slice = slice.slice(0, end);
    description = htmlToText(slice) || null;
  }

  // Product image URLs in page order (skip JS template placeholders that contain "${").
  const images = [];
  // Product photos are numeric timestamps (<digits>.jpg); the site logo lives in the same folder and is excluded.
  for (const m of html.matchAll(/https:\/\/apimain\.burapatcomics\.com\/images\/(\d+\.(?:jpe?g|png|webp))/gi)) {
    const u = `${IMAGE_HOST}/images/${m[1]}`;
    if (!images.includes(u)) images.push(u);
  }

  return {
    id,
    url: `${SOURCE}/productdetail/${id}`,
    title,
    category,
    price: price ? Number(price[1].replace(/,/g, '')) : null,
    description,
    images,
  };
}

// ---------- image header parsing (width/height without downloads of full decode) ----------

function imageSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 4 < buf.length) {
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
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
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

// ---------- classification ----------

const SKIP_RULES = [
  ['gift/shipping/wrapping service', /ค่าจัดส่ง|ค่าส่ง|ห่อของขวัญ|ของขวัญ|gift ?wrap|wrapping|shipping|ค่าบริการ|ค่าธรรมเนียม/i],
  ['empty box', /กล่องเปล่า|empty box/i],
  ['CD/Blu-ray/DVD', /\b(CD|Blu-?ray|DVD)\b/i],
  ['gunpla/model kit', /กันพลา|gunpla|model kit/i],
  ['stationery not tied to a series', /สมุด|ปากกา|สติกเกอร์|sticker|notebook|pen\b/i],
  ['magazine', /นิตยสาร|magazine/i],
];

// Merch: first match wins. Titles that also carry a volume marker are treated as books.
const MERCH_RULES = [
  ['acrylic_stand', /อะคริลิค|อะคริลิก|แอคคริลิค|แอคคริลิก|acrylic|standee/i],
  ['keychain', /พวงกุญแจ|keychain|key ?ring/i],
  ['poster', /โปสเตอร์|โปสเตอร์|poster/i],
  ['postcard', /โปสต์การ์ด|โปสการ์ด|postcard|post card/i],
  ['bookmark', /ที่คั่นหนังสือ|ที่คั่น|bookmark/i],
  ['tapestry', /ผ้าแขวน|tapestry|ผ้าทาเปสทรี/i],
  ['figure', /ฟิกเกอร์|ฟิกเกอร์|figure|nendoroid/i],
  ['art_print', /ภาพพิมพ์|art ?print/i],
  ['collectible', /badge|เข็มกลัด|แผ่นรองแก้ว|คอลเลกชัน|collectible/i],
];

const VOLUME_RE = /(?:เล่มที่|เล่ม|vol\.?|volume)\s*(\d+(?:\.\d+)?)/i;
const VOLUME_RANGE_RE = /(?:เล่ม|vol\.?|volume)\s*\d+\s*[-–~]\s*\d+/i;

function volumeOf(title) {
  const m = title.match(VOLUME_RE);
  return m ? Number(m[1]) : null;
}

function editionOf(text) {
  const notes = [];
  let type = 'regular';
  const rules = [
    ['boxset', /boxset|box set|บ็อกซ์เซ็ต|บ๊อกซ์เซ็ต|บ็อกเซ็ต|บ๊อกเซ็ต|กล่องเซ็ต/i],
    ['limited', /limited|ลิมิเต็ด|ลิมิเต็ท/i],
    ['exclusive', /exclusive|เอ็กซ์คลูซีฟ/i],
    ['special', /special|ฉบับพิเศษ|พิเศษ/i],
  ];
  for (const [t, re] of rules) {
    const m = text.match(re);
    if (m) {
      if (type === 'regular') type = t;
      notes.push(m[0]);
    }
  }
  return { type, notes: notes.length ? [...new Set(notes)].join(', ') : null };
}

// Strip volume numbers, edition words, shop prefixes, and the publisher name from a title.
function cleanSeriesTitle(raw) {
  let t = raw;
  t = t.replace(/\[[^\]]*\]/g, ' '); // [Pre-Order], [NOVEL], ...
  // shop prefixes, also repeated: "หนังสือการ์ตูน ชุดหนังสือการ์ตูน X", "หนังสือภาพ X ทั้งเล่ม", "รวมชุด X"
  t = t.replace(/^\s*(?:(?:ชุด|รวมชุด)?หนังสือ(?:การ์ตูน|ภาพ)?\s+|รวมชุด\s+)+/, '').replace(/ทั้งเล่ม/g, ' ');
  t = t.replace(/\(\s*(?:เล่มจบ|ตอนจบ|จบ|เล่มเดียว|limited|special|boxset|ฉบับ\s*reprint)[^)]*\)/gi, ' ');
  t = t.replace(/ฉบับ\s*reprint|ตอนจบ|แพ็คชุด.*$|ลด ?30%?.*$|เล่มจบ|ยังไม่จบ/gi, ' ');
  t = t.replace(/เล่ม(?=\s|$)/g, ' ').replace(/(?:^|\s)(?:รวม|จบ)(?=\s|$)/g, ' ');
  t = t.replace(/(?:เล่มที่|เล่ม|vol\.?|volume)\s*\d+(?:\.\d+)?\s*(?:[-–~]\s*\d+)?/gi, ' ');
  t = t.replace(/\b(?:limited edition|limited|special edition|boxset|box set|comic|novel)\b/gi, ' ');
  t = t.replace(/ฉบับพิเศษ|ฉบับลิมิเต็ด|ลิมิเต็ด|บ็อกซ์เซ็ต|บ๊อกซ์เซ็ต|จบ|นิยาย|การ์ตูน|มังงะ|มังฮวา/g, ' ');
  t = t.replace(new RegExp(PUBLISHER, 'gi'), ' ');
  t = t.replace(/\b\d+\s*[-–~]\s*\d+\b/g, ' '); // leftover volume ranges: "1-5", "1 - 8"
  t = t.replace(/(?<!ภาค)\s+\d+\s*$/, ' '); // trailing volume number ("สำนักพยัคฆ์มังกร 245"), but keep "ภาค 3"
  t = t.replace(/^[\s\-–:|/#+]+|[\s\-–:|/#+]+$/g, '');
  return t.replace(/\s+/g, ' ').trim();
}

const normKey = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function slugify(s) {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

function seriesTypeOf(text) {
  if (/artbook|art ?book|อาร์ตบุ๊ก|อาร์ตบุ๊ค|อาร์ทบุ๊ค/i.test(text)) return 'artbook';
  if (/\[novel\]|นิยาย|light ?novel/i.test(text)) return 'novel';
  return 'manga';
}

// Multi-volume sets sold as one product ("แพ็คชุด", "รวมเล่ม 1-5", "ชุด... 1-19"). Sets whose
// volumes are already listed individually in the shop are re-bundles and are skipped.
const BUNDLE_RE = /แพ็ค ?ชุด|รวมเล่ม|ชุดหนังสือ|ลด ?30|\d+ ?- ?\d+ ?เล่ม|เล่ม ?\d+ ?- ?\d+|\b1-\d+\b/i;
// Category labels that are shop-wide groupings, not a series name.
const GENERIC_CATEGORY_RE = /^(?:หนังสือชุด|หนังสือใหม่|ชุดหนังสือ|โปรโมชั่น|หนังสือการ์ตูน|การ์ตูน|นิยาย|หนังสือ)/;

function classify(p) {
  const head = `${p.title} ${p.category ?? ''}`;
  const full = `${head} ${p.description ?? ''}`;
  for (const [reason, re] of SKIP_RULES) {
    if (re.test(head)) return { kind: 'skip', reason };
  }
  const hasVolume = VOLUME_RE.test(p.title) || VOLUME_RANGE_RE.test(p.title);
  for (const [merchType, re] of MERCH_RULES) {
    if (re.test(head) && !hasVolume) return { kind: 'merch', merchType };
  }
  if (BUNDLE_RE.test(p.title)) return { kind: 'bundle' };
  return { kind: 'book' };
}

// Series title: the shop's category when it names a series, else the cleaned product title.
function seriesTitleOf(p) {
  const cat = p.category && !GENERIC_CATEGORY_RE.test(p.category) ? cleanSeriesTitle(p.category) : '';
  if (cat) return cat;
  const stripped = p.title.replace(/^(?:ชุด)?หนังสือ(?:การ์ตูน)?\s*/, '');
  return cleanSeriesTitle(stripped) || p.title;
}

// ---------- main ----------

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${MAX !== Infinity ? `, max ${MAX}` : ''}`);

  // 1. Scan product ids. Ids missing on the shop return 404/500; the scan stops after a long run of misses.
  const products = [];
  let lastHit = 0;
  let misses = 0;
  let notFound = 0;
  let fetchedPages = 0;
  for (let id = 1; id <= ID_CEILING; id++) {
    const r = await fetchCached(`${SOURCE}/productdetail/${id}`);
    if (r.status === 200 && r.body) {
      fetchedPages++;
      const p = parseProduct(id, r.body.toString('utf8'), r.finalUrl);
      if (p) {
        products.push(p);
        lastHit = id;
        misses = 0;
        if (products.length % 50 === 0) console.log(`  ${products.length} products (id ${id})`);
        if (products.length >= MAX) break;
        continue;
      }
    }
    if (r.status === null && OFFLINE) continue; // not cached, nothing to do
    notFound++;
    misses++;
    if (lastHit && misses >= MISS_STOP) break;
  }
  console.log(`Scanned up to id ${products.length ? lastHit : 0}; products: ${products.length}; non-product ids: ${notFound}`);

  // 2. Classify and build series.
  const skipped = {};
  const bookEntries = [];
  const bundleEntries = [];
  const merchEntries = [];
  for (const p of products) {
    const c = classify(p);
    if (c.kind === 'skip') {
      skipped[c.reason] = (skipped[c.reason] ?? 0) + 1;
    } else if (c.kind === 'merch') {
      merchEntries.push({ p, merchType: c.merchType });
    } else if (c.kind === 'bundle') {
      bundleEntries.push(p);
    } else {
      bookEntries.push(p);
    }
  }

  // 3. Covers for books: first portrait image in the gallery; fall back to the first image.
  // Single volumes are added first so that bundles can be checked against them.
  const seriesMap = new Map(); // key -> series object
  const seriesKeyOf = (title, type) => `${type}|${normKey(title)}`;
  for (const p of [...bookEntries, ...bundleEntries]) {
    const isBundle = bundleEntries.includes(p);
    const full = `${p.title} ${p.category ?? ''} ${p.description ?? ''}`;
    const seriesTitle = seriesTitleOf(p);
    if (isBundle) {
      const k = normKey(seriesTitle);
      const listed = [...seriesMap.values()].some((s) => normKey(s.title) === k && s.books.length > 0);
      if (listed) {
        skipped['bundle repackaging volumes already listed'] = (skipped['bundle repackaging volumes already listed'] ?? 0) + 1;
        continue;
      }
    }
    const type = seriesTypeOf(full);
    const volume = isBundle ? null : volumeOf(p.title);
    const isBoxset = isBundle || VOLUME_RANGE_RE.test(p.title);
    const edition = editionOf(p.title);
    const editionType = isBoxset && edition.type === 'regular' ? 'boxset' : edition.type;

    // cover
    let cover = null;
    let coverW = null;
    const sizes = [];
    for (const img of p.images) {
      const r = await fetchCached(img);
      const size = r.body ? imageSize(r.body) : null;
      sizes.push({ url: img, size });
    }
    // Only portrait images qualify. Square or landscape images are promo mock-ups (cover centred on a
    // promo background) and are not used as covers.
    const pick = sizes.find((s) => s.size && s.size.height >= s.size.width * 1.2);
    if (pick) {
      cover = pick.url;
      coverW = pick.size.width;
      if (coverW < MIN_COVER_WIDTH) warn(`product ${p.id}: cover only ${coverW}px wide`);
    } else {
      warn(`product ${p.id}: no flat front cover in gallery (only mock-ups); cover_url left null`);
    }

    const book = {
      ref: `${KEY}:${p.id}${volume !== null && !isBoxset ? `:${volume}` : ''}`,
      title: p.title,
      volume_number: isBoxset ? null : volume,
      item_type: type === 'artbook' ? 'artbook' : type === 'novel' ? 'novel' : 'manga',
      edition_type: editionType,
      edition_notes: edition.notes,
      cover_url: cover,
      synopsis: null,
      price: p.price,
      currency: 'THB',
      isbn: null,
      product_url: p.url,
      publication_date: null,
      authors: [],
      illustrators: [],
      translators: [],
      bonus_items: [],
    };
    // The shop's description opens with the product name and ends with a "follow it at" promo line; strip both.
    let syn = (p.description ?? '')
      .replace(/ติดตามได้ที่[\s\S]*$/, '')
      .replace(/^หนังสือการ์ตูน\s+.*?\s+เล่ม\s*\d+\s*/, '')
      .replace(/^หนังสือการ์ตูน\s+/, '')
      .trim();
    if (syn && normKey(syn) !== normKey(p.title) && syn.length >= 30) book.synopsis = syn;

    const key = seriesKeyOf(seriesTitle, type);
    if (!seriesMap.has(key)) {
      seriesMap.set(key, {
        ref: '',
        title: seriesTitle,
        original_title: null,
        series_type: type,
        genres: [],
        books: [],
        merchandise: [],
      });
    }
    seriesMap.get(key).books.push(book);
  }

  // 4. Attach merchandise to a series by title match, else create one.
  const seriesList = [...seriesMap.values()];
  for (const { p, merchType } of merchEntries) {
    const hay = normKey(`${p.category ?? ''} ${p.title}`);
    let best = null;
    for (const s of seriesList) {
      const k = normKey(s.title);
      if (k.length >= 3 && hay.includes(k) && (!best || k.length > normKey(best.title).length)) best = s;
    }
    if (!best) {
      const title = cleanSeriesTitle(p.category || p.title) || p.title;
      const key = seriesKeyOf(title, 'other');
      if (!seriesMap.has(key)) {
        best = { ref: '', title, original_title: null, series_type: 'other', genres: [], books: [], merchandise: [] };
        seriesMap.set(key, best);
        seriesList.push(best);
      } else {
        best = seriesMap.get(key);
      }
    }
    const image = p.images[0] ?? null;
    if (!image) warn(`product ${p.id}: merchandise without image`);
    best.merchandise.push({
      ref: `${KEY}:${p.id}`,
      title: p.title,
      merch_type: merchType,
      description: null,
      image_url: image,
      price: p.price ?? 0,
      currency: 'THB',
      product_url: p.url,
    });
  }

  // 5. Disambiguate a novel and a manga series with the same title; set refs.
  const byTitle = new Map();
  for (const s of seriesList) {
    if (!byTitle.has(normKey(s.title))) byTitle.set(normKey(s.title), []);
    byTitle.get(normKey(s.title)).push(s);
  }
  for (const group of byTitle.values()) {
    const types = new Set(group.map((s) => s.series_type));
    if (group.length > 1 && types.has('novel') && (types.has('manga') || types.has('artbook'))) {
      for (const s of group) if (s.series_type === 'novel') s.title = `${s.title} (นิยาย)`;
    }
  }
  const usedRefs = new Set();
  for (const s of seriesList) {
    let slug = slugify(s.title) || 'untitled';
    let ref = `${KEY}:series:${slug}`;
    if (usedRefs.has(ref)) ref = `${KEY}:series:${slug}-${s.series_type}`;
    usedRefs.add(ref);
    s.ref = ref;
  }

  // Genre: Hong Kong martial-arts manhua, judged from title keywords (the shop gives no genre data).
  const MANHUA_RE = /มังกร|พยัคฆ์|กังฟู|เทพมาร|ชุนชิว|ดาบเทวดา|ศึกเทพ|เฮ้งบ่อกี้|ยุทธภพ|ยอดยุทธ์/;
  for (const s of seriesList) {
    if (MANHUA_RE.test(s.title)) s.genres = ['Manhua'];
  }

  // 6. Sort for stable output.
  for (const s of seriesList) {
    s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
    s.merchandise.sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  }
  seriesList.sort((a, b) => a.ref.localeCompare(b.ref));

  const books = seriesList.reduce((n, s) => n + s.books.length, 0);
  const merchandise = seriesList.reduce((n, s) => n + s.merchandise.length, 0);
  const withSynopsis = seriesList.reduce((n, s) => n + s.books.filter((b) => b.synopsis).length, 0);
  if (serverErrors500.length) {
    const ids = serverErrors500.map((u) => u.match(/productdetail\/(\d+)/)?.[1] ?? u);
    warn(`${ids.length} URL(s) answered HTTP 500 three times (not cached; treated as missing ids for this run, fetched again next run): ${ids.slice(0, 30).join(', ')}${ids.length > 30 ? ' ...' : ''}`);
  }

  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: SOURCE,
    generated_at: new Date().toISOString(),
    summary: {
      series: seriesList.length,
      books,
      merchandise,
      with_isbn: 0,
      with_synopsis: withSynopsis,
      skipped,
    },
    warnings,
    series: seriesList,
  };

  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  await fs.writeFile(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${OUT_FILE}`);
  console.log(`series ${seriesList.length}, books ${books}, merchandise ${merchandise}, skipped ${JSON.stringify(skipped)}, warnings ${warnings.length}`);
  console.log(`Runtime ${((Date.now() - started) / 1000).toFixed(0)}s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
