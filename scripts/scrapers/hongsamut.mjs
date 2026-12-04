// Hongsamut (hongsamut.com) catalog scraper.
// Usage:
//   node scripts/scrapers/hongsamut.mjs            full crawl (network, cached)
//   node scripts/scrapers/hongsamut.mjs --offline  rebuild only from scripts/.cache/hongsamut
//   node scripts/scrapers/hongsamut.mjs --max 50   stop after 50 products (quick test)
// Output: scripts/data/hongsamut.json

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'hongsamut';
const PUBLISHER = 'Hongsamut';
const BASE = 'https://www.hongsamut.com';
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const LISTING_PATHS = ['/book/ready-for-sale', '/book/pre-order', '/book/episode', '/book/ebook'];
const ID_MARGIN = 60; // ids to probe above the highest id seen in listings
const MIN_COVER_PX = 300;
const COVER_SAMPLE = 60;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const CACHE_DIR = path.join(REPO, 'scripts', '.cache', KEY);
const OUT_FILE = path.join(REPO, 'scripts', 'data', `${KEY}.json`);

const argv = process.argv.slice(2);
const OFFLINE = argv.includes('--offline');
const MAX = argv.includes('--max') ? Number(argv[argv.indexOf('--max') + 1]) : Infinity;

const warnings = [];
const warn = (msg) => {
  warnings.push(msg);
  console.warn('WARN', msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- HTTP with cache, throttle, retries ----------

const cacheFile = (url) => path.join(CACHE_DIR, createHash('sha1').update(url).digest('hex') + '.json');
let lastRequestAt = 0;
let minGapMs = 1000;

async function fetchRecord(url, headers = {}) {
  const file = cacheFile(url);
  if (existsSync(file)) return JSON.parse(await readFile(file, 'utf8'));
  if (OFFLINE) return null;

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(1000 * 2 ** attempt); // backoff 2s, 4s
    const wait = lastRequestAt + minGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    try {
      const res = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA, ...headers } });
      if (res.status >= 500 || res.status === 429) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      const body = res.status === 200 ? await res.text() : '';
      const rec = { url, status: res.status, location: res.headers.get('location'), body };
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(file, JSON.stringify(rec));
      return rec;
    } catch (e) {
      lastErr = e;
    }
  }
  warn(`request failed after 3 attempts, skipped: ${url} (${lastErr?.message})`);
  return null;
}

// robots.txt: Disallow list and Crawl-delay for User-agent: *
async function loadRobots() {
  const rec = await fetchRecord(`${BASE}/robots.txt`);
  const rules = { disallow: [], delayMs: 1000 };
  if (!rec || rec.status !== 200) {
    warn('robots.txt not readable; assuming no disallow rules');
    return rules;
  }
  let applies = false;
  for (const raw of rec.body.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === 'user-agent') applies = val === '*';
    else if (applies && key === 'disallow' && val) rules.disallow.push(val);
    else if (applies && key === 'crawl-delay' && Number(val) > 0) rules.delayMs = Math.max(rules.delayMs, Math.ceil(Number(val) * 1000));
  }
  minGapMs = rules.delayMs;
  return rules;
}

// ---------- text helpers ----------

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…' };
function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m);
}
const stripTags = (s) => decode(s.replace(/<[^>]+>/g, ' '));
const clean = (s) => stripTags(s).replace(/\s+/g, ' ').trim();

function htmlToText(s) {
  const t = decode(
    s
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>|<\/div>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  );
  return t
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const thaiDigits = (s) => s.replace(/[๐-๙]/g, (d) => '๐๑๒๓๔๕๖๗๘๙'.indexOf(d));
const sha8 = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

// ---------- listing pages (prices, product ids) ----------

function parseCards(html) {
  const out = [];
  for (const chunk of html.split('<div class="group grid content-start').slice(1)) {
    const id = chunk.match(/book\/detail\/(\d+)/)?.[1];
    if (!id) continue;
    const title = clean(chunk.match(/<div class="text-base text-center font-semibold[^"]*">([\s\S]*?)<\/div>/)?.[1] ?? '');
    const strike = chunk.match(/line-through[^"]*">\s*฿\s*([\d,]+(?:\.\d+)?)/)?.[1];
    const all = [...chunk.matchAll(/฿\s*([\d,]+(?:\.\d+)?)/g)].map((m) => Number(m[1].replace(/,/g, '')));
    // regular price: the struck-through one when a sale price is shown
    const regular = strike ? Number(strike.replace(/,/g, '')) : all[0];
    out.push({ id, title, price: regular ?? null });
  }
  return out;
}

async function harvestListings() {
  const found = new Map();
  for (const p of LISTING_PATHS) {
    for (let page = 1; page < 500; page++) {
      const rec = await fetchRecord(`${BASE}${p}?page=${page}`, {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      });
      if (!rec || rec.status !== 200) break;
      let html = '';
      try {
        html = JSON.parse(rec.body).html ?? '';
      } catch {
        warn(`listing page is not JSON: ${p}?page=${page}`);
        break;
      }
      if (!html.trim()) break;
      let added = 0;
      for (const card of parseCards(html)) {
        if (!found.has(card.id)) {
          found.set(card.id, { ...card, section: p });
          added++;
        }
      }
      if (added === 0) break;
    }
  }
  return found;
}

// ---------- product detail pages ----------

function parseDetail(id, html, url) {
  const h2 = html.match(/<h2 class="mt-4 text-2xl[^"]*">([\s\S]*?)<\/h2>/)?.[1];
  const title = clean(h2 ?? html.match(/<meta property="og:title" content="([^"]*)"/)?.[1] ?? '');
  const bookId = html.match(/<input type="hidden" id="book_id" value="(\d+)"/)?.[1];
  const coverSrc =
    html.match(/<img class="w-80 max-w-full[^"]*" src="([^"]+)"/)?.[1] ??
    html.match(/<meta property="og:image" content="([^"]+)"/)?.[1] ??
    null;

  const fields = {};
  for (const m of html.matchAll(/<span class="text-gray-400">([^<]*)<\/span>\s*<span class="font-semibold">([\s\S]*?)<\/span>/g)) {
    const label = clean(m[1]);
    if (label && !(label in fields)) fields[label] = clean(m[2]);
  }

  const intro = html.match(/<h2 class="text-2xl font-semibold">บทนำ<\/h2>\s*<div[^>]*>([\s\S]*?)<\/div>\s*<\/div>/)?.[1];
  const teaser = html.match(/<div id="textContent"[^>]*>([\s\S]*?)<button id="toggleBtn"/)?.[1];
  const metaDesc = clean(html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '');
  const synopsis = (intro && htmlToText(intro)) || (teaser && htmlToText(teaser)) || metaDesc || null;

  const isbnText = html.match(/ISBN[^0-9]{0,40}((?:97[89][\s-]?)?\d[\d\s-]{8,16}\d)/i)?.[1] ?? null;

  return {
    id,
    url,
    book_id_ok: bookId === id,
    title,
    cover: coverSrc ? decode(coverSrc) : null,
    fields,
    synopsis: synopsis && synopsis.length ? synopsis : null,
    isbn_text: isbnText,
  };
}

// ---------- classification helpers ----------

const EDITION_WORDS_RE = /Limited\s*Edition|ลิมิเต็ด\s*เอดิชั่น|ลิมิเต็ด|ฉบับพิเศษ|ฉบับจำกัด|Special\s*Edition|Boxset|บ็อกซ์\s*เซ็ต|บ็อกซ์เซ็ต|บ็อกซ์เซต|Hongsamut|หงสามุต/gi;

function parseVolume(title) {
  const t = thaiDigits(title);
  let m = t.match(/เล่ม\s*(?:ที่\s*)?(\d+(?:\.\d+)?)\s*(?:[-–~]\s*(\d+))?/);
  if (m) {
    if (m[2]) return { volume: null, range: [Number(m[1]), Number(m[2])], match: m[0] };
    return { volume: Number(m[1]), range: null, match: m[0] };
  }
  m = t.match(/\bVol\.?\s*(\d+(?:\.\d+)?)\b/i);
  if (m) return { volume: Number(m[1]), range: null, match: m[0] };
  // "<series> 3 ตอนชื่อตอน": number before "ตอน" is the volume; the rest of the title is a subtitle.
  m = t.match(/\s(\d+)\s+ตอน/);
  if (m) return { volume: Number(m[1]), range: null, match: title.slice(m.index + 1) };
  return { volume: null, range: null, match: null };
}

// Series title: drop volume words, edition words, shop prefixes and tags.
function seriesTitleOf(title, volMatch) {
  let t = title;
  if (volMatch) t = t.replace(volMatch, ' ');
  t = t
    .replace(/\((?:เล่มจบ|จบ|จบแล้ว)\)|\[(?:เล่มจบ|จบ)\]/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(EDITION_WORDS_RE, ' ')
    .replace(/^\s*(?:นิยาย|การ์ตูน|COMIC|NOVEL|Pre-?Order|พรีออเดอร์|จองล่วงหน้า)\s*[:：\-|]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s\-|:/,]+$/g, '')
    .replace(/^[\s\-|:/,]+/g, '')
    .trim();
  return t;
}

const normKey = (s) => s.toLowerCase().replace(/\(นิยาย\)/g, '').replace(/[\s\p{P}\p{S}]+/gu, '');

function editionOf(title) {
  const found = title.match(EDITION_WORDS_RE)?.map((x) => x.trim()) ?? [];
  let type = 'regular';
  if (/boxset|บ็อกซ์|บ็อกซ์เซ็ต|บ็อกซ์เซต/i.test(title)) type = 'boxset';
  else if (/limited|ลิมิเต็ด|ฉบับจำกัด/i.test(title)) type = 'limited';
  else if (/special|ฉบับพิเศษ/i.test(title)) type = 'special';
  return { type, notes: found.length ? found.join(', ') : null };
}

function splitCredits(v) {
  if (!v) return [];
  return v
    .split(/\s*[\/,]\s*|\s+และ\s+/)
    .map((s) => s.replace(/^(?:เรื่อง|ภาพ|แปล|ผู้แต่ง|ผู้แปล|ผู้วาด|วาดโดย|เขียนโดย|แปลโดย|ต้นฉบับ)\s*[:：]?\s*/, '').trim())
    .filter((s) => s && s !== '-' && !/^ไม่(ระบุ|มี)$/.test(s));
}

const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const ENG_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function parseDate(v) {
  if (!v) return null;
  const t = thaiDigits(v);
  const fixYear = (y) => (y > 2400 ? y - 543 : y);
  const iso = (y, mo, d) => `${String(fixYear(y)).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  let m = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = t.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return iso(+m[3], +m[2], +m[1]);
  m = t.match(/(\d{1,2})\s*([ก-๙]+|[A-Za-z]{3,})\.?\s*(\d{4})/);
  if (m) {
    const mi = THAI_MONTHS.findIndex((x) => m[2].startsWith(x.slice(0, 3)) || x === m[2]);
    const ei = ENG_MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    const idx = mi >= 0 ? mi : ei;
    if (idx >= 0) return iso(+m[3], idx + 1, +m[1]);
  }
  m = t.match(/([ก-๙]+|[A-Za-z]{3,})\.?\s*(\d{4})/);
  if (m) {
    const mi = THAI_MONTHS.findIndex((x) => m[1] === x);
    const ei = ENG_MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    const idx = mi >= 0 ? mi : ei;
    if (idx >= 0) return iso(+m[2], idx + 1, 1);
  }
  return null;
}

const MERCH_RULES = [
  ['acrylic_stand', /อะคริลิก|acrylic|สแตนด์|\bstand\b/i],
  ['poster', /โปสเตอร์|poster/i],
  ['postcard', /โปสการ์ด|postcard/i],
  ['keychain', /พวงกุญแจ|keychain|key\s*ring/i],
  ['bookmark', /ที่คั่นหนังสือ|ที่คั่น|bookmark/i],
  ['tapestry', /ผ้าแขวน|tapestry/i],
  ['art_print', /art\s*print|อาร์ตพริ้นท์|อาร์ตปริ้นท์/i],
  ['figure', /ฟิกเกอร์|ฟิกเกอร์|figure|figma|nendoroid/i],
  ['art_collection', /art\s*collection|อาร์ตคอลเลกชัน/i],
  ['collectible', /ของสะสม|collectible|การ์ดสะสม|card\s*set|\bcard\b/i],
  ['character_goods', /clear\s*file|เคลียร์ไฟล์|แฟ้ม|badge|เข็มกลัด|สติกเกอร์|sticker|กระเป๋า|เสื้อ|mug|แก้ว|ปากกา|ของที่ระลึก|cushion|หมอน/i],
];
const MERCH_RE = new RegExp(MERCH_RULES.map(([, r]) => r.source).join('|'), 'i');
const SKIP_RULES = [
  ['gift/shipping/wrapping service', /ห่อของขวัญ|ของขวัญ|gift\s*wrap|ค่าจัดส่ง|ค่าส่ง|shipping|ค่าบริการ/i],
  ['empty box', /กล่องเปล่า|empty\s*box/i],
  ['non-book goods (CD/Blu-ray/Gunpla/magazine)', /\bCD\b|blu-?ray|บลูเรย์|กันพลา|gunpla|นิตยสาร|magazine/i],
  ['free reading sample (ตัวอย่างทดลองอ่าน)', /ตัวอย่างทดลองอ่าน/],
];
// Genre checks run on the page's ประเภท value (not the title).
const SKIP_GENRE_RULES = [
  ['kids picture book (นิทาน)', (g) => /นิทาน/.test(g)],
  ['non-fiction (วิชาการ) without a volume number', (g, t) => /วิชาการ/.test(g) && !/เล่ม\s*\d/.test(thaiDigits(t))],
];

// Chinese original title printed after the Thai title, e.g. "ช่างร้ายเหลือ 宦妃天下".
function originalTitleOf(title) {
  const m = title.match(/[㐀-鿿]/);
  if (!m) return null;
  const rest = title.slice(m.index).replace(/^[\s()（）]+|[\s()（）]+$/g, '').trim();
  return rest || null;
}
function thaiPartOf(title) {
  const m = title.match(/[㐀-鿿]/);
  return m ? title.slice(0, m.index).trim() : title;
}

function merchTypeOf(title) {
  for (const [type, re] of MERCH_RULES) if (re.test(title)) return type;
  return 'other';
}

function bookTypeOf(genre, title) {
  const g = `${genre} ${title}`;
  if (/การ์ตูน|มังงะ|มังฮวา|มังวา|manga|manhwa|manhua|comic|มังหวา/i.test(genre)) return 'manga';
  if (/ไลท์\s*โนเวล|light\s*novel|\bLN\b/i.test(g)) return 'light_novel';
  if (/อาร์ตบุ๊ก|artbook|art\s*book|ภาพวาด|ภาพประกอบ/i.test(g)) return 'artbook';
  if (/การ์ตูน|มังงะ|มังฮวา|manga|manhwa|manhua|comic/i.test(g)) return 'manga';
  if (/นิยาย|novel|วรรณกรรม/i.test(g)) return 'novel';
  return null;
}

// ---------- cover size check (sample only; covers are not cached on disk) ----------

function imageSize(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const m = buf[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    if (buf.toString('ascii', 12, 16) === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
  }
  return null;
}

async function coverSize(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return imageSize(buf);
  } catch {
    return null;
  }
}

// ---------- main ----------

async function main() {
  const started = Date.now();
  await mkdir(CACHE_DIR, { recursive: true });
  const robots = await loadRobots();
  const allowed = (u) => !robots.disallow.some((p) => new URL(u).pathname.startsWith(p));

  console.log('Harvesting listing pages for prices and max id...');
  const listed = await harvestListings();
  const maxListed = Math.max(0, ...[...listed.keys()].map(Number));
  const maxId = maxListed + ID_MARGIN;
  console.log(`listing ids: ${listed.size}, highest listed id: ${maxListed}, probing ids 1..${maxId}`);

  const details = [];
  let probed = 0;
  for (let n = 1; n <= maxId && details.length < MAX; n++) {
    const url = `${BASE}/book/detail/${n}`;
    if (!allowed(url)) {
      warn(`robots.txt disallows ${url}`);
      continue;
    }
    probed++;
    const rec = await fetchRecord(url);
    if (!rec || rec.status !== 200) continue; // 302 to home = no such product
    const d = parseDetail(String(n), rec.body, url);
    if (!d.title) {
      warn(`no title on ${url}`);
      continue;
    }
    d.listed = listed.get(String(n)) ?? null;
    details.push(d);
    if (details.length % 100 === 0) console.log(`  ${details.length} products (probed ${probed} ids)`);
  }
  console.log(`products fetched: ${details.length} from ${probed} ids in ${Math.round((Date.now() - started) / 1000)}s`);

  // ---------- classify ----------
  const skipped = {};
  const skip = (reason) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
  const labelCounts = {};
  const seriesMap = new Map(); // normKey -> series
  const merchQueue = [];
  const sampleCovers = [];

  for (const [idx, d] of details.entries()) {
    for (const k of Object.keys(d.fields)) labelCounts[k] = (labelCounts[k] ?? 0) + 1;
    const title = d.title;
    const genre = d.fields['ประเภท'] ?? '';
    const skipReason =
      SKIP_RULES.find(([, re]) => re.test(title))?.[0] ?? SKIP_GENRE_RULES.find(([, fn]) => fn(genre, title))?.[0];
    if (skipReason) {
      skip(skipReason);
      continue;
    }

    const volInfo = parseVolume(title);
    const bookType = bookTypeOf(genre, title);
    // Merch: goods wording in the title, no volume number, and no book genre on the page.
    const isMerch = MERCH_RE.test(title) && !volInfo.match && !/นิยาย|การ์ตูน|มังงะ|มังฮวา|manga|manhwa|novel/i.test(genre);
    if (isMerch) {
      merchQueue.push({ d, mtype: merchTypeOf(title) });
      continue;
    }

    // Empty genre on this shop is used for the untagged translated Chinese web novels (all titled with a CJK name).
    // Genre tagged วิชาการ on numbered volumes is a mis-tag on this shop (e.g. "ลั่นกลองรบ เล่ม 1" is a novel).
    const itemType = bookType ?? (genre === '' || (/วิชาการ/.test(genre) && volInfo.match) ? 'novel' : 'other');
    if (!bookType) warn(`item type guessed as novel (empty or mis-tagged genre): ${d.url} "${title}"`);
    if (itemType === 'other') warn(`unknown item type, kept as other: ${d.url} "${title}" (genre "${genre}")`);
    const seriesType = itemType;
    const sTitle = seriesTitleOf(thaiPartOf(title), volInfo.match) || thaiPartOf(title) || title;
    const ed = editionOf(title);
    const section = d.listed?.section ?? '';
    const digital = section === '/book/ebook' ? 'e-book' : section === '/book/episode' ? 'episode (digital chapter)' : null;
    let edition_type = volInfo.range ? 'boxset' : ed.type;
    let edition_notes = volInfo.range ? `ครอบคลุม เล่ม ${volInfo.range[0]}-${volInfo.range[1]}` + (ed.notes ? `; ${ed.notes}` : '') : ed.notes;
    if (digital) {
      edition_type = 'other';
      edition_notes = [digital, edition_notes].filter(Boolean).join('; ');
    }

    const translators = splitCredits(d.fields['ผู้แปล']).filter((t) => t.toLowerCase() !== PUBLISHER.toLowerCase());
    const book = {
      ref: `${KEY}:${d.id}${volInfo.volume !== null && !volInfo.range ? `:${volInfo.volume}` : ''}`,
      title,
      volume_number: volInfo.range ? null : volInfo.volume,
      item_type: itemType,
      edition_type,
      edition_notes,
      cover_url: d.cover,
      synopsis: d.synopsis,
      price: d.listed?.price ?? null,
      currency: 'THB',
      isbn: null,
      product_url: d.url,
      publication_date: parseDate(d.fields['วันที่วางจำหน่าย'] ?? d.fields['วันที่'] ?? d.fields['วันที่พิมพ์'] ?? null),
      authors: splitCredits(d.fields['ผู้แต่ง']),
      illustrators: splitCredits(d.fields['ผู้วาด'] ?? d.fields['นักวาด'] ?? ''),
      translators,
      bonus_items: [],
      _genre: genre,
      _seriesType: seriesType,
      _seriesTitle: sTitle,
      _origTitle: originalTitleOf(title),
      _isbnText: d.isbn_text,
    };
    if (d.cover && idx % Math.max(1, Math.ceil(details.length / COVER_SAMPLE)) === 0) sampleCovers.push(d.cover);

    const key = normKey(sTitle);
    if (!seriesMap.has(key)) {
      seriesMap.set(key, { title: sTitle, original_title: null, series_type: seriesType, genres: genre ? genre.split(/\s*[\/,]\s*/).filter(Boolean) : [], books: [], merchandise: [], _key: key });
    }
    const s = seriesMap.get(key);
    if (!s.original_title && book._origTitle) s.original_title = book._origTitle;
    if (!s.genres.length && genre) s.genres = genre.split(/\s*[\/,]\s*/).filter(Boolean);
    s.books.push(book);
  }

  // Attach merchandise to the series whose title is the longest substring of the merch title.
  const seriesList = [...seriesMap.values()];
  for (const { d, mtype } of merchQueue) {
    const hay = normKey(d.title);
    let best = null;
    for (const s of seriesList) {
      if (s._key.length < 3) continue;
      if (hay.includes(s._key) && (!best || s._key.length > best._key.length)) best = s;
    }
    const merch = {
      ref: `${KEY}:${d.id}`,
      title: d.title,
      merch_type: mtype,
      description: d.synopsis,
      image_url: d.cover,
      price: d.listed?.price ?? null,
      currency: 'THB',
      product_url: d.url,
    };
    if (best) {
      best.merchandise.push(merch);
    } else {
      const sTitle = seriesTitleOf(d.title, null) || d.title;
      const key = normKey(sTitle);
      let s = seriesMap.get(key);
      if (!s) {
        s = { title: sTitle, series_type: 'other', genres: [], books: [], merchandise: [], _key: key };
        seriesMap.set(key, s);
        seriesList.push(s);
      }
      s.merchandise.push(merch);
    }
  }

  // Novel and manga of the same work: suffix the novel series.
  const byBase = new Map();
  for (const s of seriesList) {
    const k = normKey(s.title);
    if (!byBase.has(k)) byBase.set(k, []);
    byBase.get(k).push(s);
  }
  for (const group of byBase.values()) {
    const types = new Set(group.map((s) => s.series_type));
    if (group.length > 1 && types.has('novel') && (types.has('manga') || types.has('light_novel'))) {
      for (const s of group) if (s.series_type === 'novel') s.title = `${s.title} (นิยาย)`;
    }
  }

  // Build final output with stable refs.
  const series = [];
  for (const s of seriesList) {
    if (!s.books.length && !s.merchandise.length) continue;
    // drop helper fields from books
    const books = s.books
      .sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.ref.localeCompare(b.ref))
      .map(({ _genre, _seriesType, _seriesTitle, _origTitle, _isbnText, ...rest }) => rest);
    const seriesRef = `${KEY}:series:${sha8(normKey(s.title.replace(/ \(นิยาย\)$/, '')) + '|' + s.series_type)}`;
    series.push({
      ref: seriesRef,
      title: s.title,
      original_title: s.original_title,
      series_type: s.series_type,
      genres: s.genres,
      books,
      merchandise: s.merchandise,
    });
  }

  // Warnings for shapes the reviewer should see.
  for (const s of series) {
    const nums = s.books.map((b) => b.volume_number).filter((v) => v !== null);
    const dup = nums.filter((v, i) => nums.indexOf(v) !== i);
    if (dup.length) warn(`duplicate volume numbers in "${s.title}": ${[...new Set(dup)].join(', ')}`);
    for (const b of s.books) if (b.price === null) warn(`no listing price for ${b.product_url}`);
  }

  // Cover sample check.
  const coverSizes = [];
  for (const url of sampleCovers) {
    const size = await coverSize(url);
    if (!size) continue;
    coverSizes.push(size);
    if (size.w < MIN_COVER_PX) warn(`low-res cover (${size.w}px wide): ${url}`);
  }
  if (coverSizes.length) console.log(`cover sample: ${coverSizes.length} checked, sizes ${[...new Set(coverSizes.map((s) => `${s.w}x${s.h}`))].join(', ')}`);

  // Labels seen, for the report.
  console.log('detail labels seen:', labelCounts);

  const allBooks = series.flatMap((s) => s.books);
  const allMerch = series.flatMap((s) => s.merchandise);
  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: BASE,
    generated_at: new Date().toISOString(),
    summary: {
      series: series.length,
      books: allBooks.length,
      merchandise: allMerch.length,
      with_isbn: allBooks.filter((b) => b.isbn).length,
      with_synopsis: allBooks.filter((b) => b.synopsis).length,
      skipped,
    },
    warnings,
    series,
  };
  await mkdir(path.dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`wrote ${OUT_FILE}`);
  console.log(JSON.stringify(out.summary, null, 2));
  console.log(`warnings: ${warnings.length}; runtime ${Math.round((Date.now() - started) / 1000)}s`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
