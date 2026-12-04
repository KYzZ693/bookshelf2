#!/usr/bin/env node
/*
 * Bongkoch (bongkoch.com, OpenCart shop) -> Book Shelf catalog JSON.
 *
 *   node scripts/scrapers/bongkoch.mjs                   full crawl (network; responses cached)
 *   node scripts/scrapers/bongkoch.mjs --offline         rebuild only from scripts/.cache/bongkoch
 *   node scripts/scrapers/bongkoch.mjs --max 50          only the 50 newest products (quick test)
 *   node scripts/scrapers/bongkoch.mjs --budget-hours 4  stop product fetching after N hours (default 4)
 *
 * Products are fetched newest-release-first, so a budget stop leaves the oldest titles out and
 * the warnings say how far back the run got. Re-running resumes from the cache.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const KEY = 'bongkoch';
const PUBLISHER = 'Bongkoch';
const ORIGIN = 'https://www.bongkoch.com';
const SHOP = `${ORIGIN}/shop/`;
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(HERE, '..');
const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', KEY);
const OUT_FILE = path.join(SCRIPTS_DIR, 'data', `${KEY}.json`);
const PLACEHOLDER_DATE = '2006-08-01'; // the shop's bulk-import default, not a release date

const argv = process.argv.slice(2);
const OFFLINE = argv.includes('--offline');
const argOf = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const MAX = argOf('--max') ? Number(argOf('--max')) : Infinity;
const ONLY = argOf('--only'); // 'comic' or 'book' (test runs only)
const BUDGET_MS = (argOf('--budget-hours') ? Number(argOf('--budget-hours')) : 4) * 3600 * 1000;
let MIN_GAP_MS = 1000; // 1 request per second; robots.txt Crawl-delay can raise it

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const warnings = [];
const warn = (msg) => warnings.push(msg);
const log = (msg) => process.stderr.write(`[${new Date().toISOString().slice(11, 19)}] ${msg}\n`);

/* ---------- robots.txt ---------- */

let DISALLOW = [];

function ruleToRegex(rule) {
  const body = rule
    .split('*')
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp('^' + body.replace(/\\\$$/, '$'));
}

function parseRobots(text) {
  const rules = [];
  let current = null;
  let prevField = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const val = m[2].trim();
    if (field === 'user-agent') {
      if (prevField !== 'user-agent') current = new Set();
      current.add(val.toLowerCase());
    } else if (current && current.has('*')) {
      if (field === 'disallow' && val) rules.push(val);
      if (field === 'crawl-delay' && Number(val) > 0) MIN_GAP_MS = Math.max(MIN_GAP_MS, Number(val) * 1000);
    }
    prevField = field;
  }
  return rules.map(ruleToRegex);
}

function allowed(url) {
  const u = new URL(url);
  const target = u.pathname + u.search;
  return !DISALLOW.some((rx) => rx.test(target));
}

/* ---------- HTTP with cache ---------- */

let lastRequestAt = 0;
let networkRequests = 0;

const cacheFile = (url, kind) =>
  path.join(CACHE_DIR, crypto.createHash('sha1').update(url).digest('hex') + '.' + kind);

// Returns a Buffer, or null when unavailable. Cached responses never touch the network.
async function getBody(url, { binary = false } = {}) {
  const file = cacheFile(url, binary ? 'bin' : 'html');
  if (fs.existsSync(file)) return fs.readFileSync(file);
  if (fs.existsSync(file + '.gone')) return null;
  if (OFFLINE) return null;
  if (!allowed(url)) {
    warn(`robots.txt disallows, not fetched: ${url}`);
    return null;
  }
  let why = 'unknown';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(attempt * 2000); // backoff 2s, 4s
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    networkRequests++;
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Accept: binary ? 'image/*' : 'text/html,application/xhtml+xml',
          'Accept-Language': 'th,en;q=0.5',
        },
        redirect: 'follow',
      });
      if (res.status === 403 || res.status === 404 || res.status === 410) {
        // Terminal: the shop refuses or the page is gone. Do not retry; remember it.
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        fs.writeFileSync(file + '.gone', String(res.status));
        return null;
      }
      if (!res.ok) {
        why = `HTTP ${res.status}`;
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(file, buf);
      return buf;
    } catch (err) {
      why = err.message;
    }
  }
  warn(`request failed after retries (${why}): ${url}`);
  return null;
}

const decodeUtf8 = (buf) => new TextDecoder('utf-8').decode(buf);

/* ---------- text helpers ---------- */

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return String.fromCodePoint(code);
    }
    return NAMED[e] ?? m;
  });
}

function htmlToText(html) {
  const s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(s)
    .replace(/\r/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const oneLine = (html) => htmlToText(html).replace(/\s+/g, ' ').trim();

const titleCase = (v) =>
  v
    .trim()
    .toLowerCase()
    .replace(/(^|[\s'-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

const normKey = (s) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

const slugify = (s) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'series';

const normGenre = (g) => (/^(boy'?s?\s*love|bl)$/i.test(g.trim()) ? "Boys' Love" : titleCase(g));

function toIsoDate(d, m, y) {
  let year = Number(y);
  if (year >= 2400) year -= 543; // Buddhist era
  const iso = `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(dt.getTime()) || dt.getUTCDate() !== Number(d) ? null : iso;
}

// Splits credit text on / , และ and drops role words.
function splitCredits(text) {
  return text
    .split(/\s*(?:\/|,|、|\band\b|และ)\s*/i)
    .map((s) => s.replace(/^(?:เรื่อง|ภาพ|แปล|ผู้แต่ง|ผู้เขียน|นักเขียน|ผู้วาด|วาดภาพ|ผู้แปล|บท)\s*[:：]?\s*/, '').trim())
    .filter(Boolean);
}

/* ---------- listing pages (categories) ---------- */

const catUrl = (p) => (page) =>
  `${SHOP}index.php?route=product/category&path=${p}&limit=100&page=${page}&sort=p.date_added&order=DESC`;

// code: the shop's listing id, kept per product (used for typing). group: 'comic' -> manga family, 'book' -> novel family.
const LISTING_SOURCES = [
  { code: 'comics-root', name: 'comics (root)', url: (p) => `${SHOP}bongkochcomics?limit=100&page=${p}&sort=p.date_added&order=DESC`, group: 'comic', bl: false },
  { code: '22_26', name: 'Boy Comics', url: catUrl('22_26'), group: 'comic', bl: false },
  { code: '22_27', name: 'Girl Comics', url: catUrl('22_27'), group: 'comic', bl: false },
  { code: '22_48', name: 'BLY Comics', url: catUrl('22_48'), group: 'comic', bl: true },
  { code: 'books-root', name: 'books (root)', url: (p) => `${SHOP}bongkochbooks?limit=100&page=${p}&sort=p.date_added&order=DESC`, group: 'book', bl: false },
  { code: '21_60', name: 'BLY Novel', url: catUrl('21_60'), group: 'book', bl: true },
  ...['21_61', '21_70', '21_71', '21_72', '21_73', '21_74'].map((p) => ({
    code: p,
    name: `Books ${p}`,
    url: catUrl(p),
    group: 'book',
    bl: false,
  })),
];

function parseListing(html) {
  const items = [];
  for (const part of html.split(/class="caption"/).slice(1)) {
    const nm = part.match(/<div class="name">\s*<a href="[^"]*?product_id=(\d+)[^"]*">([\s\S]*?)<\/a>/);
    if (!nm) continue;
    const dm = part.match(/date_available">\s*วันที่ออก\s*(?:(\d{1,2})\/)?(\d{1,2})\/(\d{4})/);
    items.push({
      id: Number(nm[1]),
      title: oneLine(nm[2]),
      date: dm ? toIsoDate(dm[1] ?? 1, dm[2], dm[3]) : null,
    });
  }
  return items;
}

async function crawlListing(src) {
  const found = [];
  let page = 1;
  let maxPage = 1;
  while (page <= maxPage) {
    const url = src.url(page);
    const buf = await getBody(url);
    if (!buf) {
      warn(`listing page unavailable: ${url}`);
      break;
    }
    const html = decodeUtf8(buf);
    const sel = html.match(/<select[^>]*name="page"[\s\S]*?<\/select>/);
    if (sel) {
      for (const m of sel[0].matchAll(/value=["']?(\d+)/g)) maxPage = Math.max(maxPage, Number(m[1]));
    }
    const items = parseListing(html);
    if (!items.length) break;
    found.push(...items);
    page++;
  }
  return found;
}

/* ---------- product pages ---------- */

const productUrl = (id) => `${SHOP}index.php?route=product/product&product_id=${id}`;

// Shop tags that are notes, not part of the title. The rest is handled in splitTitle.
const TAG_NOTE_RE = /\[(?:จำนวนหน้าหนา[^\]]*|ขนาดรูปเล่มใหญ่กว่าปกติ)\]/g;

// Strips the shop's sale prefixes, condition notes and purchase-rule tags from a product title.
// Returns the cleaned title and the bracket notes that go to edition_notes.
function stripTitleTags(raw) {
  const notes = [...raw.matchAll(TAG_NOTE_RE)].map((m) => m[0].slice(1, -1).trim());
  const title = raw
    .replace(TAG_NOTE_RE, ' ')
    .replace(/^SPECIAL PRICE!\s*/i, '')
    .replace(/^[A-Z]{1,3}\d{0,4}_/, '')
    .replace(/\s*\*{1,2}\s*รบกวน[^*]*\*{0,2}/g, '')
    .replace(/\s*\((?:สินค้ามีสติ๊กเกอร์ติดหลังปก|ขายแพ็กเซต)\)/g, '')
    .replace(/\s*[[(](?:ไม่ร่วมโปร|เฉพาะลูกค้าซื้อครบ|ซื้อครบ)[^\])]*[\])]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[!~\s]+/, '')
    .trim();
  return { title, notes };
}

// The shop's series search term ("คลิกเพื่อค้นVOLอื่นๆ") -> key that groups one work's volumes.
function seriesKeyOf(term) {
  const s = term
    .trim()
    .replace(/^[A-Z]{1,3}\d*_/, '')
    .replace(/(?<!ภาค\s*)(?:\s+(?:เล่ม\s*)?|\s*เล่ม\s*)\d+(?:\.\d+)?$/, '') // a separate number only: "ROCKMAN7" keeps its 7; "ภาค 1" kept
    .replace(/เล่ม$/, '');
  return normKey(s) || null;
}

function parseProduct(html, id) {
  const tm = html.match(/<h1 class="product-title">([\s\S]*?)<\/h1>/);
  if (!tm) return null;
  const { title, notes: tagNotes } = stripTitleTags(oneLine(tm[1]));
  const descStart = html.indexOf('id="tab-description"', tm.index);
  const mainRaw = html.slice(tm.index, descStart > 0 ? descStart : tm.index + 20000);
  const main = mainRaw.replace(/<!--[\s\S]*?-->/g, ''); // drop commented-out <li> rows

  // Icon-keyed rows: author (pencil), barcode/ISBN (barcode). Publisher (copyright) is not in the schema.
  const authors = [];
  const barcodes = [];
  const ul = main.match(/<ul class="list-unstyled product-section">([\s\S]*?)<\/ul>/);
  if (ul) {
    for (const li of ul[1].split(/<li\b[^>]*>/).slice(1)) {
      const value = htmlToText(li.split('</strong>').pop());
      if (/la-pencil-square/.test(li)) {
        const v = value.replace(/\s*\(คลิกที่ชื่อนักเขียนเพื่อดูผลงานเรื่องอื่น\)/g, '');
        for (const part of v.split(/\s+\.\s+/)) authors.push(...splitCredits(part));
      } else if (/la-barcode/.test(li)) barcodes.push(value.replace(/\D/g, ''));
    }
  }

  // Series search link: the shop's own name for the series (used to group volumes).
  let seriesTerm = null;
  const sm = html.match(/href="[^"]*route=product\/search(?:&amp;|&)search=([^"]*)"[^>]*>\s*คลิกเพื่อค้นVOL/);
  if (sm) {
    let term = decodeEntities(sm[1]);
    if (/%[0-9A-Fa-f]{2}/.test(term)) {
      try {
        term = decodeURIComponent(term);
      } catch {
        // keep the raw term
      }
    }
    seriesTerm = term.replace(/\s+/g, ' ').trim() || null;
  }

  // Release date: the first "วางจำหน่ายเมื่อ" / "วันที่ออก" in the product block (often in an HTML comment).
  let publicationDate = null;
  const dm = mainRaw.match(/(?:วางจำหน่ายเมื่อ|วันที่ออก)\s*:?\s*(?:(\d{1,2})\/)?(\d{1,2})\/(\d{4})/);
  if (dm) publicationDate = toIsoDate(dm[1] ?? 1, dm[2], dm[3]);

  // Regular (full) price first, then the web price.
  let price = null;
  const ps = main.indexOf('price-section');
  if (ps >= 0) {
    const block = htmlToText(main.slice(ps, ps + 800));
    const pm = block.match(/([\d,]+(?:\.\d+)?)\s*฿/);
    if (pm) price = Number(pm[1].replace(/,/g, ''));
  }

  // Flat front cover: the 850x850 zoom image of the main product photo.
  let coverUrl = null;
  const zm = html.match(/id="productZoom"[^>]*?data-zoom-image="([^"]+)"/);
  if (zm) coverUrl = new URL(decodeEntities(zm[1]), SHOP).href;

  // Synopsis: the description tab, cut at the first tag that starts the next block (spec table,
  // comments, related products), minus its "เรื่องย่อ:" label.
  let description = null;
  if (descStart > 0) {
    const stops = [
      html.indexOf('id="tab-specification"', descStart),
      html.indexOf('class="tab-pane', descStart + 1),
      html.indexOf('สินค้าที่คล้ายกัน', descStart),
      html.indexOf('Trending Now', descStart),
    ].filter((i) => i > descStart);
    let end = stops.length ? Math.min(...stops) : Math.min(descStart + 20000, html.length);
    if (stops.length) {
      const lt = html.lastIndexOf('<', end); // cut at the '<' that opens that tag, not inside it
      if (lt > descStart) end = lt;
    }
    const raw = html.slice(descStart, end).replace(/^[^>]*>/, '').replace(/<[^>]*$/, '');
    const lines = htmlToText(raw).split('\n').map((l) => l.trim());
    while (lines.length) {
      const l = lines[0];
      const label = /^(เรื่องย่อ|รายละเอียด|เนื้อเรื่อง)\s*:?$/.test(l);
      const shipping = /^\*/.test(l) && /พัสดุ|จำกัดจำนวน|ไม่ร่วมโปร/.test(l);
      if (l === '' || label || shipping) lines.shift();
      else break;
    }
    const text = lines.join('\n').replace(/\n{2,}/g, '\n').trim();
    description = text || null;
  }

  // Specification table rows "ประเภท | FANTASY" are genres.
  const genres = [...html.matchAll(/<td>ประเภท<\/td>\s*<td>([^<]*)<\/td>/g)]
    .map((m) => decodeEntities(m[1]).trim())
    .filter(Boolean);

  const isbns = barcodes.filter((b) => /^97[89]\d{10}$/.test(b));

  return {
    id,
    title,
    tagNotes,
    seriesTerm,
    price,
    isbn: isbns[0] ?? null,
    authors,
    description,
    genres,
    coverUrl,
    publicationDate,
    productUrl: productUrl(id),
  };
}

/* ---------- title parsing ---------- */

const EDITION_PATTERNS = [
  ['limited', /limited(?:\s*edition)?|ลิมิเต็ด|ฉบับจำกัด|จำนวนจำกัด/i],
  ['boxset', /box\s*set|pack\s*set|บ็อกซ์\s*เซ็ต|บ็อกซ์|ชุดกล่อง/i],
  ['exclusive', /exclusive|เอ็กซ์คลูซีฟ/i],
  ['special', /special(?:\s*edition)?|ฉบับพิเศษ|พิเศษ/i],
];

const EDITION_WORDS_RE =
  /limited\s*edition|special\s*edition|exclusive\s*edition|box\s*set|pre-?order|ฉบับพิเศษ|ฉบับจำกัด|ลิมิเต็ด\s*อิดิชั่น|ลิมิเต็ด|บ็อกซ์\s*เซ็ต|บ็อกซ์เซ็ต|ชุดกล่อง/gi;

const PREFIX_RE = /^(?:(?:การ์ตูน|นิยาย|ไลท์\s?โนเวล|light\s?novel|comics?|novel|ln|bly\s*(?:comics?|novel))(?=[\s:\-–|[]|$)\s*[:\-–|]?\s*)+/i;

const MARKER_RE = /เล่มจบ|จบ|limited|special|box|บ็อกซ์|ฉบับ|ลิมิเต็ด|พิเศษ|นิยาย|การ์ตูน|comic|novel|edition|order|exclusive|เอ็กซ์/i;

// Shop tags in [brackets] that are not part of the work's name.
const TAG_BRACKET_RE = /pre-?order|novel|comic|นิยาย|การ์ตูน|จำนวนหน้า|ไม่ร่วม|รอบจัดส่ง|ซื้อครบ|เฉพาะลูกค้า|ขนาดรูปเล่ม/i;

// "<work> <volume> <per-volume subtitle>": the work is before the number, the subtitle is not part of the series.
const SUBTITLE_RE = /^(.*?)\s+(?:เล่ม\s*)?(\d+(?:\.\d+)?)\s*(?:\((?:เล่มจบ|จบ)\))?\s+(?:ตอน\s|~|[-–]\s?\S|:\s|ภาค\s(?!\d)|["“])(.*)$/;
// "(<work> เล่ม N)": the work name in parentheses.
const PAREN_VOL_RE = /\(([^()]+?)\s*เล่ม\s*(\d+(?:\.\d+)?)\)/;
// "<n> <romanised title> <n>": the volume number repeated around the romanised title.
const REPEAT_NUM_RE = /^(.*?)\s+(\d+(?:\.\d+)?)\s+([A-Za-z][^()]*?)\s+\2\s*(?=\(|$)/;
const PAREN_NOVEL_RE = /^\s*(?:นิยาย|การ์ตูน|ไลท์\s?โนเวล)\s*$/;

// Cleans the text that is left as a series base: shop tags, subtitles, edition words, prefixes.
function cleanBase(text, packed) {
  let s = text
    .replace(/\[([^\]]*)\]/g, (m) => (TAG_BRACKET_RE.test(m) ? ' ' : m)) // other [brackets] are part of the name
    .replace(/~[^~]*~/g, ' ')
    .replace(/\([^()]*\)/g, (m) => (MARKER_RE.test(m) || /^\(\s*\)$/.test(m) ? ' ' : m))
    .replace(/(?:เล่ม|vol\.?)\s*\d+(?:\.\d+)?(?:\s*[-–~]\s*\d+)?/gi, ' ')
    .replace(/\s+ตอน\s.*$/, ' ') // "Series ตอน Subtitle" without a number
    .replace(/^[A-Za-z]{1,4}\d*_/, ' ')
    .replace(/(?:pack|box|gift|special)\s*set!?/gi, ' ')
    .replace(EDITION_WORDS_RE, ' ')
    .replace(/บงกช|bongkoch/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (packed) s = s.replace(/^ชุด\S*(?:\s+BLY)?(?:\s+\d+)?\s+/, ''); // imprint numbering, not a volume
  return s
    .replace(PREFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s!~\-–:|/,]+/, '')
    .replace(/[\s\-–:|/,]+$/, '')
    .trim();
}

// Splits a product title into series base title, volume, volume range, and edition.
function splitTitle(raw) {
  const t0 = raw.replace(/\s+/g, ' ').trim();

  const notes = [];
  let editionType = null;
  for (const [type, re] of EDITION_PATTERNS) {
    const m = t0.match(re);
    if (m) {
      if (!editionType) editionType = type;
      notes.push(m[0].trim());
    }
  }

  // Sets with goods ("X เล่ม 7 + การ์ด + กล่อง"): the work is the part before " + ".
  const head = t0.split(/\s\+\s/)[0].trim() || t0;
  const packed = /pack\s*set|ชุด/i.test(head);
  const bare = head.replace(/\[[^\]]*\]/g, ' ').replace(/\([^()]*\)/g, ' ').replace(/\s+/g, ' ').trim();

  const rangeMatch = [
    head.match(/(?:เล่ม|vol\.?)\s*(\d+)\s*[-–~]\s*(\d+)/i),
    head.match(/\(\s*(?:เล่ม\s*)?(\d+)\s*[-–]\s*(\d+)[^)]*\)/),
    /pack|set|ชุด|จบ/i.test(head) ? bare.match(/(?:^|\s)(\d{1,2})\s*[-–~]\s*(\d{1,2})$/) : null,
  ].find((m) => m && Number(m[2]) > Number(m[1]));
  const range = rangeMatch ? [Number(rangeMatch[1]), Number(rangeMatch[2])] : null;

  let volume = null;
  let base = null;
  if (!range) {
    const sub = head.match(SUBTITLE_RE);
    const par = sub ? null : head.match(PAREN_VOL_RE);
    const rep = sub || par ? null : head.match(REPEAT_NUM_RE);
    if (sub) {
      base = cleanBase(sub[1], packed);
      volume = Number(sub[2]);
    } else if (par) {
      volume = Number(par[2]);
      base = cleanBase(PAREN_NOVEL_RE.test(par[1]) ? head.slice(0, par.index) : par[1], packed);
    } else if (rep) {
      volume = Number(rep[2]);
      base = cleanBase(`${rep[1]} ${rep[3]}`, packed);
    }
  }

  if (base == null) {
    const vm = head.match(/(?:เล่ม|vol\.?)\s*(\d+(?:\.\d+)?)/i);
    if (vm) volume = Number(vm[1]);
    if (volume == null && !range) {
      const tm = bare.match(/(?:^|\s)(\d+(?:\.\d+)?)$/);
      if (tm && tm.index > 0 && !/ภาค\s*$/.test(bare.slice(0, tm.index))) volume = Number(tm[1]);
    }
    let b = head.replace(/(?:เล่ม|vol\.?)\s*\d+(?:\.\d+)?(?:\s*[-–~]\s*\d+)?/gi, ' ');
    if (range) b = b.replace(/(?:^|\s)\d{1,2}\s*[-–~]\s*\d{1,2}(?=\s*(?:\(|$))/, ' ');
    base = cleanBase(b, packed);
    // The volume number is the last number of the base ("JOY จอย 2 (เล่มจบ)"), but not the number after "ภาค".
    if (volume != null) base = base.replace(/(?<!ภาค\s*)\s+V?\d+(?:\.\d+)?$/i, '').trim() || base;
  }
  if (!base) base = head;

  return { base, volume, range, editionType, notes, packed };
}

function cleanTitle(raw) {
  return raw
    .replace(/\[(?:pre-?order|พรีออเดอร์|novel|comic|นิยาย|การ์ตูน)\]/gi, '')
    .replace(/\s*\|\s*bongkoch.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ---------- classification ---------- */

const SERVICE_RE = /ค่าจัดส่ง|ค่าส่ง|ค่าบริการ|ห่อของขวัญ|ของขวัญ|gift\s*wrap|wrapping|shipping|delivery\s*fee|ค่าธรรมเนียม|บีพอยท์|แลกแต้ม|รอบจัดส่ง/i;
const EMPTY_BOX_RE = /กล่องเปล่า|กล่องว่าง|empty\s*box/i;
const NON_BOOK_RE = /\b(?:blu-?ray|dvd|cd)\b|บลูเรย์|ดีวีดี|ซีดี|กันพลา|gunpla|gundam|กันดั้ม|model\s*kit|โมเดลคิท/i;
const MAGAZINE_RE = /นิตยสาร|magazine|วารสาร/i;
const KIDS_RE = /ระบายสี|ตุ๊กตากระดาษ|paper\s*doll|สำหรับเด็ก/i;
const NON_FICTION_RE = /^ปะฉะดะกับมะเร็ง|^สารคดีชุดท่องโลกพิศวง|โซ้ยไต๋ซุป['’]ตาร์/;
const MERCH_RE = /อะคริลิค|acrylic|พวงกุญแจ|key\s*ring|keychain|โปสการ์ด|postcard|โปสเตอร์|poster|ที่คั่น|บุ๊คมาร์ค|bookmark|แทเปสทรี|tapestry|ผ้าแขวน|ฟิกเกอร์|figure|figma|nendoroid|art\s*print|ภาพพิมพ์|art\s*collection|อาร์ตคอลเลกชัน|แฟ้มใส|clear\s*file|เข็มกลัด|badge|สติ๊?กเกอร์|sticker|แก้วน้ำ|\bmug\b|เสื้อยืด|(?<!ฉบับ)กระเป๋า|ของสะสม|ผ้าเช็ด|สมุดรวมภาพ|สมุดภาพสี|สมุดจด/i;
const STATIONERY_RE = /สมุด(?:โน้ต|บันทึก)|(?<!หอ)สมุด(?!ภาพ)|ปากกา|ดินสอ|notebook|stationery|ปฏิทิน|calendar|เทปกาว/i;
const DISCOUNT_RE = /ลดราคา|ส่วนลด|โปรโมชั่น|โปรโมชัน|sale|promotion|ชุดคุ้ม|คุ้มค่า|ราคาพิเศษ|ลด\s*\d+\s*%/i;
const ARTBOOK_RE = /art\s?book|artbook|อาร์ต\s?บุ๊ค|อาร์ต\s?บุค|art\s?works?|artworks|illustration\s?book/i;
const LN_RE = /light\s?novel|ไลท์\s?โนเวล|ไลท์โนเวล|\bLN\b/i;

function classify(p) {
  if (SERVICE_RE.test(p.title)) return { skip: 'shipping_or_gift_service' };
  if (EMPTY_BOX_RE.test(p.title)) return { skip: 'empty_box' };
  if (NON_BOOK_RE.test(p.title)) return { skip: 'non_book_goods' };
  if (MAGAZINE_RE.test(p.title)) return { skip: 'magazine' };
  if (KIDS_RE.test(p.title)) return { skip: 'kids_book' };
  // A set of books with goods is a book, never merchandise; so is a one-shot.
  if (/เล่มเดียวจบ|(?:PACK|BOX|GIFT|SPECIAL)\s*SET!/i.test(p.title)) return { book: true };
  const sp = splitTitle(p.title);
  if (!p.isbn && sp.volume == null && !sp.range) {
    if (MERCH_RE.test(p.title)) return { merch: true, stationery: false };
    if (STATIONERY_RE.test(p.title)) return { merch: true, stationery: true };
  }
  return { book: true };
}

function merchType(t) {
  if (/อะคริลิค|acrylic/i.test(t)) return 'acrylic_stand';
  if (/พวงกุญแจ|key\s*ring|keychain/i.test(t)) return 'keychain';
  if (/โปสการ์ด|postcard/i.test(t)) return 'postcard';
  if (/โปสเตอร์|poster/i.test(t)) return 'poster';
  if (/ที่คั่น|บุ๊คมาร์ค|bookmark/i.test(t)) return 'bookmark';
  if (/แทเปสทรี|tapestry|ผ้าแขวน/i.test(t)) return 'tapestry';
  if (/ฟิกเกอร์|figure|figma|nendoroid/i.test(t)) return 'figure';
  if (/art\s*print|ภาพพิมพ์/i.test(t)) return 'art_print';
  if (/art\s*collection|อาร์ตคอลเลกชัน|สมุดรวมภาพ|สมุดภาพสี/i.test(t)) return 'art_collection';
  if (/badge|เข็มกลัด|สติ๊?กเกอร์|sticker|ของสะสม/i.test(t)) return 'collectible';
  if (/แฟ้มใส|clear\s*file|แก้วน้ำ|\bmug\b|เสื้อยืด|กระเป๋า|ผ้าเช็ด|สมุดจด/i.test(t)) return 'character_goods';
  return 'other';
}

/* ---------- assembly ---------- */

function makeBook(L, p) {
  const sp = splitTitle(p.title);
  const bl = L.bl;
  const isComic = L.group === 'comic';
  const romanAuthors = p.authors.length > 0 && p.authors.every((a) => /^[\x20-\x7e]+$/.test(a));
  // Japanese light novels are listed under 'นิยายแปล' (21_74) with romanised authors.
  const itemType = ARTBOOK_RE.test(p.title)
    ? 'artbook'
    : isComic
      ? 'manga'
      : LN_RE.test(p.title) || (L.sources.has('21_74') && romanAuthors)
        ? 'light_novel'
        : 'novel';
  const family = itemType === 'manga' ? 'manga' : itemType === 'artbook' ? 'artbook' : 'novel';

  // A range ("เล่ม 1-3", "(1-3 จบ)") is a set of volumes, never one book.
  const isRange = !!sp.range;
  const singleSet = /^(?:SPECIAL|GIFT|BOX)\s*SET!?/i.test(p.title) && !isRange;
  let editionType = sp.editionType ?? 'regular';
  if (isRange && editionType !== 'limited') editionType = 'boxset';
  else if (singleSet && editionType !== 'limited') editionType = 'special';
  const setLike = isRange || editionType === 'boxset';
  const volume = isRange ? null : sp.volume;
  const notes = isRange ? [`เล่ม ${sp.range[0]}-${sp.range[1]}`] : sp.notes;
  const editionNotes = [...new Set([...notes, ...p.tagNotes])].join(', ') || null;
  const plusParts = singleSet ? p.title.split(/\s\+\s/).slice(1).map((s) => s.trim()).filter(Boolean) : [];
  const title = singleSet
    ? cleanTitle(p.title).replace(/^(?:SPECIAL|GIFT|BOX)\s*SET!?\s*/i, '')
    : cleanTitle(p.title);

  const desc = p.description || '';
  const genres = p.genres.map(normGenre);
  if (/manhwa|แมนฮวา|มันฮวา/i.test(p.title + ' ' + desc)) genres.push('Manhwa');
  if (/manhua|มั่นฮวา/i.test(p.title + ' ' + desc)) genres.push('Manhua');
  if (bl) genres.unshift("Boys' Love");

  const lines = desc.split('\n');
  const credit = (re) => {
    const out = [];
    for (const l of lines) {
      const m = l.match(re);
      if (m) out.push(...splitCredits(m[1]));
    }
    return [...new Set(out)];
  };
  const translators = credit(/(?:ผู้แปล|แปลโดย|แปล)\s*[:：]\s*(.+)$/);
  const illustrators = credit(/(?:ภาพโดย|ผู้วาดภาพ|ภาพประกอบ|วาดภาพ|นักวาด|ผู้วาด|illustrat\w*)\s*[:：]\s*(.+)$/i);
  let authors = p.authors;
  if (!authors.length) authors = credit(/(?:ผู้แต่ง|ผู้เขียน|นักเขียน|เรื่องโดย)\s*[:：]\s*(.+)$/);
  const bonus = lines
    .map((l) => l.trim())
    .filter((l) => l.length < 200 && /ของแถม|โบนัส|ของพรีเมียม|bonus|premium/i.test(l));

  const pubDate = p.publicationDate || L.date || null;
  const record = {
    ref: `${KEY}:${p.id}` + (volume != null ? `:${volume}` : ''),
    title,
    volume_number: volume,
    item_type: itemType,
    edition_type: editionType,
    edition_notes: editionNotes,
    cover_url: setLike ? null : p.coverUrl, // set images are 3D stack mock-ups
    synopsis: p.description,
    price: p.price,
    currency: 'THB',
    isbn: setLike ? null : p.isbn, // a set never carries an ISBN
    product_url: p.productUrl,
    publication_date: pubDate === PLACEHOLDER_DATE ? null : pubDate,
    authors,
    illustrators,
    translators,
    bonus_items: [...new Set([...bonus, ...plusParts])],
  };

  return {
    id: p.id,
    family,
    isLN: itemType === 'light_novel',
    base: sp.base,
    normBase: normKey(sp.base),
    searchKey: p.seriesTerm ? seriesKeyOf(p.seriesTerm) : null,
    volume,
    range: sp.range,
    discount: DISCOUNT_RE.test(p.title) || sp.packed || !p.isbn,
    packed: sp.packed,
    genres,
    bl,
    record,
  };
}

function merchRecord(p) {
  return {
    ref: `${KEY}:${p.id}`,
    title: cleanTitle(p.title),
    merch_type: merchType(p.title),
    description: p.description,
    image_url: p.coverUrl,
    price: p.price,
    currency: 'THB',
    product_url: p.productUrl,
  };
}

function imageSize(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

/* ---------- main ---------- */

async function main() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const robots = await getBody(`${ORIGIN}/robots.txt`);
  DISALLOW = robots ? parseRobots(decodeUtf8(robots)) : [];
  log(`robots.txt: ${DISALLOW.length} disallow rules, min gap ${MIN_GAP_MS} ms`);

  // 1. Listing pass: every product id with title, release date and the listings it appears in.
  const catalog = new Map();
  for (const src of LISTING_SOURCES) {
    const items = await crawlListing(src);
    log(`${src.name}: ${items.length} listed`);
    for (const it of items) {
      const cur = catalog.get(it.id) ?? {
        id: it.id,
        title: it.title,
        date: it.date,
        group: src.group,
        bl: false,
        sources: new Set(),
      };
      if (src.group === 'comic') cur.group = 'comic';
      cur.bl = cur.bl || src.bl;
      cur.date = cur.date || it.date;
      cur.sources.add(src.code);
      catalog.set(it.id, cur);
    }
  }
  const order = [...catalog.values()].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id);
  log(`unique products: ${order.length}`);

  // 2. Product pass: newest release first, under a time budget.
  const phaseStart = Date.now();
  const products = [];
  const notFetched = [];
  let budgetStop = null;
  let processed = 0;
  for (let i = 0; i < order.length && processed < MAX; i++) {
    const L = order[i];
    if (ONLY && L.group !== ONLY) continue;
    const url = productUrl(L.id);
    const cached = fs.existsSync(cacheFile(url, 'html')) || fs.existsSync(cacheFile(url, 'html') + '.gone');
    if (!OFFLINE && !cached && Date.now() - phaseStart > BUDGET_MS) {
      budgetStop = { index: i, date: L.date };
      break;
    }
    processed++;
    const buf = await getBody(url);
    const page = buf ? parseProduct(decodeUtf8(buf), L.id) : null;
    if (!page) {
      notFetched.push(L);
    } else {
      products.push({ L, page });
    }
    if (processed % 250 === 0) {
      const mins = ((Date.now() - phaseStart) / 60000).toFixed(1);
      log(`product ${processed}/${order.length} (${mins} min, ${networkRequests} network requests, release ${L.date})`);
    }
  }
  log(`product pages parsed: ${products.length}; not available: ${notFetched.length}`);

  // 3. Classify.
  const skipped = {};
  const bump = (k) => (skipped[k] = (skipped[k] || 0) + 1);
  const bookRecs = [];
  const merchCands = [];
  for (const { L, page } of products) {
    if (ONLY && L.group !== ONLY) continue;
    // Non-fiction listed only in the books root is not a catalog item.
    if (L.sources.size === 1 && L.sources.has('books-root') && NON_FICTION_RE.test(page.title)) {
      bump('non-fiction (memoir / documentary)');
      continue;
    }
    const c = classify(page);
    if (c.skip) bump(c.skip);
    else if (c.merch) merchCands.push({ page, stationery: c.stationery });
    else bookRecs.push(makeBook(L, page));
  }

  // 4. Re-bundles (packs / discount sets whose range is fully listed as own volumes) are skipped.
  const haveKeys = new Set();
  for (const b of bookRecs) {
    if (b.volume == null) continue;
    haveKeys.add(`${b.family}|t:${b.normBase}|${b.volume}`);
    if (b.searchKey) haveKeys.add(`${b.family}|s:${b.searchKey}|${b.volume}`);
  }
  const isListed = (b, v) =>
    haveKeys.has(`${b.family}|t:${b.normBase}|${v}`) || (!!b.searchKey && haveKeys.has(`${b.family}|s:${b.searchKey}|${v}`));
  const singleTitles = bookRecs.filter((b) => !b.packed).map((b) => normKey(b.record.title));
  const componentListed = (comp) => {
    const core = normKey(
      comp
        .replace(/pack\s*set!?/gi, ' ')
        .replace(/^\s*[A-Za-z]{1,4}\d*_/, ' ')
        .replace(/^\s*ชุด\S*(?:\s+BLY)?(?:\s+\d+)?\s*/, ' '),
    );
    return core.length >= 4 && singleTitles.some((t) => t.includes(core));
  };
  const kept = bookRecs.filter((b) => {
    if (b.range && b.discount) {
      const [s, e] = b.range;
      let covered = true;
      for (let v = s; v <= e && covered; v++) covered = isListed(b, v);
      if (covered) {
        bump('rebundle_of_listed_volumes');
        return false;
      }
    }
    if (b.packed && b.discount && b.record.title.includes('+')) {
      const comps = b.record.title.split('+').map((c) => c.trim()).filter(Boolean);
      if (comps.length >= 2 && comps.every(componentListed)) {
        bump('rebundle_of_listed_volumes');
        return false;
      }
    }
    return true;
  });

  // 5. Series groups: one work = the shop's own series search term when present, else the title base.
  // A product without a search link (packs, old titles) joins the search-term group of the same title base.
  const termByBase = new Map();
  for (const b of kept) {
    if (b.searchKey && !termByBase.has(`${b.family}|${b.normBase}`)) termByBase.set(`${b.family}|${b.normBase}`, b.searchKey);
  }
  const groups = new Map();
  for (const b of kept) {
    const sk = b.searchKey ?? termByBase.get(`${b.family}|${b.normBase}`) ?? null;
    const key = `${b.family}|${sk ? `s:${sk}` : `t:${b.normBase}`}`;
    if (!groups.has(key)) {
      groups.set(key, { family: b.family, books: [], genres: new Set(), merch: [], lnCount: 0, novelCount: 0, title: '', normBase: '' });
    }
    const g = groups.get(key);
    g.books.push(b);
    for (const x of b.genres) g.genres.add(x);
    if (b.bl) g.genres.add("Boys' Love");
    if (b.isLN) g.lnCount++;
    else g.novelCount++;
  }
  // Series title: the cleaned base of the lowest regular volume (not the search string).
  for (const g of groups.values()) {
    const regular = g.books
      .filter((b) => b.volume != null && b.record.edition_type === 'regular')
      .sort((a, b) => a.volume - b.volume || a.id - b.id);
    g.title = (regular[0] ?? g.books[0]).base;
    g.normBase = normKey(g.title);
  }

  // Same work under two search terms (a volume with a different subtitle in its search link): merge when the
  // family matches and no (volume, edition) pair clashes; a clash means a different part, so keep them apart.
  const byTitle = new Map();
  for (const [key, g] of [...groups.entries()]) {
    const tk = `${g.family}|${g.normBase}`;
    const target = byTitle.get(tk);
    if (!target) {
      byTitle.set(tk, key);
      continue;
    }
    const t = groups.get(target);
    const pairs = new Set(t.books.filter((b) => b.volume != null).map((b) => `${b.volume}|${b.record.edition_type}`));
    if (g.books.some((b) => b.volume != null && pairs.has(`${b.volume}|${b.record.edition_type}`))) continue;
    t.books.push(...g.books);
    for (const x of g.genres) t.genres.add(x);
    t.lnCount += g.lnCount;
    t.novelCount += g.novelCount;
    groups.delete(key);
  }

  // 6. Merchandise: attach to the longest series title it contains; otherwise its own series.
  const realGroups = [...groups.values()];
  for (const m of merchCands) {
    const mBase = splitTitle(m.page.title).base;
    const mNorm = normKey(mBase);
    let best = null;
    for (const g of realGroups) {
      if (g.normBase.length >= 3 && mNorm.includes(g.normBase) && (!best || g.normBase.length > best.normBase.length)) {
        best = g;
      }
    }
    if (best) {
      best.merch.push(merchRecord(m.page));
    } else if (m.stationery) {
      bump('stationery_not_tied_to_series');
    } else {
      const key = `other|${mNorm || m.page.id}`;
      if (!groups.has(key)) {
        groups.set(key, {
          family: 'other',
          books: [],
          genres: new Set(),
          merch: [],
          lnCount: 0,
          novelCount: 0,
          title: mBase,
          normBase: mNorm || String(m.page.id),
        });
      }
      groups.get(key).merch.push(merchRecord(m.page));
    }
  }

  // 7. Build output series. Novel series get " (นิยาย)" when a manga series has the same title.
  const mangaNorms = new Set([...groups.values()].filter((g) => g.family === 'manga').map((g) => g.normBase));
  const usedRefs = new Set();
  const series = [];
  for (const g of groups.values()) {
    let title = g.title;
    let seriesType = g.family;
    if (g.family === 'novel') {
      seriesType = g.lnCount > g.novelCount ? 'light_novel' : 'novel';
      if (mangaNorms.has(g.normBase)) title = `${title} (นิยาย)`;
    }
    let slug = slugify(title) + (g.family === 'novel' ? '-novel' : g.family === 'other' ? '-other' : g.family === 'artbook' ? '-artbook' : '');
    if (usedRefs.has(slug)) slug += '-' + (g.books[0]?.id ?? g.merch[0]?.ref.split(':').pop());
    usedRefs.add(slug);
    g.books.sort((a, b) => {
      if (a.volume == null && b.volume != null) return 1;
      if (b.volume == null && a.volume != null) return -1;
      return (a.volume ?? 0) - (b.volume ?? 0) || a.id - b.id;
    });
    series.push({
      ref: `${KEY}:series:${slug}`,
      title,
      original_title: null,
      series_type: seriesType,
      genres: [...g.genres],
      books: g.books.map((b) => b.record),
      merchandise: g.merch,
    });
  }

  const allBooks = series.flatMap((s) => s.books);
  const allMerch = series.flatMap((s) => s.merchandise);
  const summary = {
    series: series.length,
    books: allBooks.length,
    merchandise: allMerch.length,
    with_isbn: allBooks.filter((b) => b.isbn).length,
    with_synopsis: allBooks.filter((b) => b.synopsis).length,
    skipped,
  };

  // 8. Warnings for the reviewer.
  const noCover = allBooks.filter((b) => !b.cover_url).length + allMerch.filter((m) => !m.image_url).length;
  const noIsbn = allBooks.length - summary.with_isbn;
  warnings.unshift(
    'Covers are 850x850 canvases with the flat cover centred on white (padded): crop before display.',
    `Books without a 978/979 ISBN: ${noIsbn} of ${allBooks.length}. Null ISBN is kept; no SKU was stored.`,
    'Volume numbers come from "เล่ม N" or a trailing number in the title; titles that end in a number that is not a volume will be wrong.',
    "The Japanese publisher (manufacturer) and age rating shown on product pages have no field in the schema and are not stored.",
  );
  if (noCover) warnings.push(`${noCover} records have no cover or image URL.`);
  if (notFetched.length) {
    const ids = notFetched.slice(0, 40).map((L) => L.id).join(', ');
    warnings.push(`${notFetched.length} products could not be fetched or parsed and are NOT included (ids: ${ids}${notFetched.length > 40 ? ', ...' : ''}). Re-run to retry.`);
  }
  if (budgetStop) {
    const remaining = order.length - budgetStop.index;
    const bound = budgetStop.date ? `dated <= ${budgetStop.date} or undated` : 'undated';
    warnings.push(
      `Time budget reached: ${remaining} products (${bound}) were NOT fetched and are NOT included; re-run with a larger --budget-hours to extend.`,
    );
  } else if (!OFFLINE && processed >= MAX) {
    warnings.push(`--max ${MAX}: only the ${processed} newest products were processed (test run).`);
  }
  if (OFFLINE) warnings.push('Built with --offline from cached responses only.');

  // 9. Sample covers: confirm the 850px variant and its size.
  const sample = [...new Set(allBooks.map((b) => b.cover_url).filter(Boolean))].slice(0, 5);
  for (const url of sample) {
    const buf = await getBody(url, { binary: true });
    if (!buf) {
      warn(`cover sample unavailable (not fetched or refused): ${url}`);
      continue;
    }
    const sz = imageSize(buf);
    if (!sz) warn(`cover size unreadable: ${url}`);
    else if (sz.w < 300) warn(`low-resolution cover ${sz.w}x${sz.h}: ${url}`);
    else log(`cover sample ${sz.w}x${sz.h}: ${url}`);
  }

  if (warnings.length > 150) {
    const extra = warnings.length - 150;
    warnings.splice(150, extra, `... ${extra} more warning lines omitted (see fetch logs)`);
  }

  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: SHOP,
    generated_at: new Date().toISOString(),
    summary,
    warnings,
    series,
  };
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  log(`wrote ${OUT_FILE}`);
  log(`summary: ${JSON.stringify(summary)}`);
  log(`network requests this run: ${networkRequests}; runtime ${((Date.now() - phaseStart) / 60000).toFixed(1)} min`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
