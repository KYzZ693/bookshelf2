#!/usr/bin/env node
// SE-ED (se-ed.com): the books SE-ED Education publishes itself (SE-ED, SE-ED Kids, Change+ and its other
// imprints), told apart from everything else the store sells by ISBN prefix 978-616-08 / 978-974-212.
//
// Usage:
//   node scripts/scrapers/seed.mjs                         crawl (cached) and write scripts/data/seed.json
//   node scripts/scrapers/seed.mjs --offline               rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/seed.mjs --max 20                stop after 20 in-scope SE-ED books (quick test)
//   node scripts/scrapers/seed.mjs --status <agent>        also write .pipeline/agents/<agent>.json and
//                                                          .pipeline/publishers/se-ed.json while it runs
//   --stride N   sampling stride of the shop map (default 100); --gap N   expansion stop (default 30)
//
// Sources (nothing else is requested):
//   - www.se-ed.com/robots.txt, /sitemap.xml and the product sitemaps it points to on mp-api.se-ed.com
//     (only the */sitemap/*.xml files; the store's JSON API on that host is never called);
//   - public product pages www.se-ed.com/physical/<slug>-<id> (robots.txt allows them). Every field is read
//     from the page's own __NEXT_DATA__ block (the server-rendered product record).
//   - mp-static.se-ed.com (images) is never requested: cover_url stays null for every book, and no
//     mp-static URL is written to the output.
//
// Route. se-ed.com is a marketplace: ~132,700 non-branch physical products in the sitemaps (plus ~47,000
// branch copies "[สาขา]-..."), from every publisher, with no publisher filter that works without the JSON API.
// SE-ED's own titles sit in its publisher shop "สำนักพิมพ์ซีเอ็ด", and the product sitemaps list products in
// creation order, so a shop's products come in creation batches. The crawl therefore:
//   1. samples every Nth non-branch product page (the "shop map");
//   2. around every page of the SE-ED publisher shop, reads the neighbours in both directions until GAP
//      pages in a row belong to other shops (this covers each creation batch of the shop);
//   3. reads one copy of every title SE-ED has also put on its branch shelves (titles with "[สาขา]" copies),
//      which catches SE-ED's own new titles that were created one by one;
//   4. keeps the pages whose ISBN has an SE-ED prefix, whatever shop they come from, one record per ISBN.
// The trade-off (titles SE-ED sells only through its general shop and never as a batch in its publisher
// shop can be missed) is measured from the sample and written to the warnings.

import { createHash } from 'node:crypto';
import { promises as fs, writeFileSync, renameSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'seed';
const PUBLISHER = 'SE-ED';
const SOURCE = 'https://www.se-ed.com';
const SITEMAP_INDEX = 'https://www.se-ed.com/sitemap.xml';
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const MIN_INTERVAL_MS = 3600; // per host
const SEED_SHOP_NAME_RE = /^สำนักพิมพ์ซีเอ็ด$/;
const SEED_ISBN_RE = /^(?:97861608|978974212)\d+$/;
const PUBLISHER_LABEL = 'se-ed'; // .pipeline/publishers/<label>.json

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(SCRIPTS_DIR, '..');
const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', KEY);
const INDEX_FILE = path.join(CACHE_DIR, '_index.json');
const OUT_FILE = path.join(SCRIPTS_DIR, 'data', `${KEY}.json`);
const PIPELINE_DIR = path.join(ROOT, '.pipeline');

const args = process.argv.slice(2);
const OFFLINE = args.includes('--offline');
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const MAX = argValue('--max') !== undefined ? Number(argValue('--max')) : Infinity;
if (!(MAX > 0)) {
  console.error('--max needs a positive number');
  process.exit(1);
}
const STRIDE = Number(argValue('--stride') ?? 100);
const GAP = Number(argValue('--gap') ?? 30);
const STATUS_AGENT = argValue('--status') ?? null;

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

// ---------- progress files (.pipeline) ----------

const progress = { doing: 'Starting', series: null, done: 0, total: 0, state: 'running', note: null, step: 'crawling', books: null, seriesCount: null };
let lastStatusAt = 0;
function writeStatus(force = false) {
  if (!STATUS_AGENT) return;
  if (!force && Date.now() - lastStatusAt < 15000) return;
  lastStatusAt = Date.now();
  const now = new Date().toISOString();
  try {
    writeJsonAtomic(path.join(PIPELINE_DIR, 'agents', `${STATUS_AGENT}.json`), {
      agent: STATUS_AGENT,
      model: 'opus',
      stage: 1,
      doing: progress.doing,
      publisher: PUBLISHER,
      series: progress.series,
      done: progress.done,
      total: progress.total,
      state: progress.state,
      updated: now,
    });
    const pf = path.join(PIPELINE_DIR, 'publishers', `${PUBLISHER_LABEL}.json`);
    let pub = {};
    try {
      pub = JSON.parse(readFileSync(pf, 'utf8'));
    } catch {
      pub = { label: 'SE-ED', order: null };
    }
    writeJsonAtomic(pf, {
      label: pub.label ?? 'SE-ED',
      order: pub.order ?? null,
      key: KEY,
      name: PUBLISHER,
      step: progress.step,
      state: progress.state === 'done' ? 'done' : progress.state,
      series: progress.seriesCount,
      books: progress.books,
      note: progress.note ?? pub.note ?? null,
      updated: now,
    });
  } catch (err) {
    console.warn('status write failed:', err.message);
  }
}
const statusTimer = STATUS_AGENT ? setInterval(() => writeStatus(true), 20000) : null;

// ---------- question file when a host blocks us ----------

function raiseBlockedQuestion(host, status, url) {
  const id = 'cs-blocked';
  const file = path.join(PIPELINE_DIR, 'questions', `${id}.json`);
  writeJsonAtomic(file, {
    id,
    for: 'opus',
    from: STATUS_AGENT ?? 'seed scraper',
    publisher: PUBLISHER,
    text: `${host} answered ${status} to ${url} during the SE-ED crawl. The scraper stopped all requests to that host and did not work around it. Resume later (the cache keeps every page already read), or stop SE-ED?`,
    options: ['Resume later with the same settings', 'Stop SE-ED here and use the data collected so far'],
    state: 'open',
    answer: null,
    asked: new Date().toISOString(),
    answered_at: null,
  });
}

// ---------- HTTP: on-disk cache, robots.txt, per-host throttle, retries, block detection ----------

class HostBlocked extends Error {}
const lastRequestAt = new Map();
const robotsByHost = new Map();
let networkRequests = 0;

function assertAllowedUrl(url) {
  const u = new URL(url);
  if (/(^|\.)mp-static\.se-ed\.com$/i.test(u.hostname)) throw new Error(`refusing banned host: ${url}`);
  if (u.hostname === 'mp-api.se-ed.com') {
    if (!/^\/[a-z-]+-sitemap\/sitemap\/[\w-]+\.xml$/.test(u.pathname)) throw new Error(`refusing non-sitemap URL on mp-api.se-ed.com: ${url}`);
    return;
  }
  if (u.hostname !== 'www.se-ed.com') throw new Error(`refusing unexpected host: ${url}`);
}

async function throttle(host) {
  const wait = (lastRequestAt.get(host) ?? 0) + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt.set(host, Date.now());
}

function cachePaths(url) {
  const h = sha1(url);
  return { metaPath: path.join(CACHE_DIR, `${h}.meta.json`), bodyPath: path.join(CACHE_DIR, `${h}.body`) };
}

async function readCache(url) {
  const { metaPath, bodyPath } = cachePaths(url);
  try {
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
    if (meta.status >= 500 || meta.status === 429) return null; // temporary answers are never trusted
    const body = meta.status === 200 ? await fs.readFile(bodyPath) : null;
    return { status: meta.status, body, finalUrl: meta.finalUrl ?? url, cached: true };
  } catch {
    return null;
  }
}

const CHALLENGE_RE = /cf-chl|challenge-platform|Just a moment\.\.\.|Attention Required|captcha/i;

async function fetchCached(url, { robots = true } = {}) {
  assertAllowedUrl(url);
  const hit = await readCache(url);
  if (hit) return hit;
  if (OFFLINE) return { status: null, body: null, finalUrl: null, cached: false };
  const u = new URL(url);
  if (robots) {
    const rules = await robotsFor(u.origin);
    if (!robotsAllows(rules, u.pathname + u.search)) {
      warn(`robots.txt disallows ${url}; not fetched`);
      return { status: 'robots', body: null, finalUrl: null, cached: false };
    }
  }
  const { metaPath, bodyPath } = cachePaths(url);
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(5000 * 2 ** (attempt - 1)); // 5 s, 10 s, 20 s
    await throttle(u.host);
    networkRequests++;
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'th,en;q=0.8' },
        redirect: 'follow',
        signal: AbortSignal.timeout(60000),
      });
    } catch (err) {
      lastErr = err.message;
      continue; // network error: temporary, never cached
    }
    if (res.status === 403 || res.status === 429) {
      await res.arrayBuffer().catch(() => null);
      raiseBlockedQuestion(u.host, `HTTP ${res.status}`, url);
      throw new HostBlocked(`${u.host} answered HTTP ${res.status} (${url})`);
    }
    if (res.status >= 500) {
      lastErr = `HTTP ${res.status}`;
      await res.arrayBuffer().catch(() => null);
      continue; // temporary, never cached
    }
    const body = Buffer.from(await res.arrayBuffer());
    if (res.status === 200 && /text\/html/.test(res.headers.get('content-type') ?? '') && CHALLENGE_RE.test(body.subarray(0, 4000).toString('utf8')) && !body.includes('__NEXT_DATA__')) {
      raiseBlockedQuestion(u.host, 'a challenge page', url);
      throw new HostBlocked(`${u.host} served a challenge page (${url})`);
    }
    const meta = { url, status: res.status, finalUrl: res.url, type: res.headers.get('content-type'), fetchedAt: new Date().toISOString() };
    await fs.mkdir(CACHE_DIR, { recursive: true });
    if (res.status === 200) await fs.writeFile(bodyPath, body);
    await fs.writeFile(metaPath, JSON.stringify(meta));
    return { status: res.status, body: res.status === 200 ? body : null, finalUrl: res.url, cached: false };
  }
  temporaryFailures.push(url);
  console.warn(`  temporary failure after retries (${lastErr}): ${url}`);
  return { status: 'temporary', body: null, finalUrl: null, cached: false };
}
const temporaryFailures = [];

function parseRobots(text) {
  // Rules of the "User-agent: *" group (and our own UA if it ever gets a group).
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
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
    if (field === 'allow' || field === 'disallow') cur.rules.push({ allow: field === 'allow', path: value });
    if (field === 'crawl-delay') cur.delay = Number(value) || null;
  }
  const ours = groups.find((g) => g.agents.some((a) => a !== '*' && 'bookshelfimporter'.includes(a)));
  const star = groups.find((g) => g.agents.includes('*'));
  return ours ?? star ?? { agents: [], rules: [], delay: null };
}

function robotsAllows(rules, p) {
  let best = null;
  for (const r of rules.rules) {
    if (!r.path) continue;
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(p) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

async function robotsFor(origin) {
  if (robotsByHost.has(origin)) return robotsByHost.get(origin);
  const r = await fetchCached(`${origin}/robots.txt`, { robots: false });
  const rules = r.status === 200 && r.body ? parseRobots(r.body.toString('utf8')) : { agents: [], rules: [], delay: null };
  if (rules.delay && rules.delay * 1000 > MIN_INTERVAL_MS) warn(`${origin} asks Crawl-delay ${rules.delay}s; the crawler waits ${MIN_INTERVAL_MS} ms between requests`);
  robotsByHost.set(origin, rules);
  return rules;
}

// ---------- sitemaps ----------

const decodeXml = (s) =>
  s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

async function loadSitemapEntries() {
  const idx = await fetchCached(SITEMAP_INDEX);
  if (!idx.body) throw new Error(`sitemap index unavailable (${idx.status})`);
  const level1 = [...idx.body.toString('utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => decodeXml(m[1]).trim());
  const productMaps = [];
  for (const u of level1) {
    if (!/shop-sitemap/.test(u)) continue; // blog / landing-page sitemaps hold no products
    const r = await fetchCached(u);
    if (!r.body) throw new Error(`sitemap unavailable: ${u} (${r.status})`);
    for (const m of r.body.toString('utf8').matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const loc = decodeXml(m[1]).trim();
      if (/\/product-\d+\.xml$/.test(loc)) productMaps.push(loc);
    }
  }
  productMaps.sort((a, b) => Number(a.match(/product-(\d+)/)[1]) - Number(b.match(/product-(\d+)/)[1]));
  const entries = [];
  for (const u of productMaps) {
    const r = await fetchCached(u);
    if (!r.body) throw new Error(`product sitemap unavailable: ${u} (${r.status})`);
    for (const m of r.body.toString('utf8').matchAll(/<url><loc>([^<]*)<\/loc>(?:<lastmod>([^<]*)<\/lastmod>)?/g)) {
      const raw = decodeXml(m[1]).trim();
      let href;
      try {
        href = new URL(raw).href;
      } catch {
        continue;
      }
      let dec;
      try {
        dec = decodeURIComponent(new URL(href).pathname);
      } catch {
        dec = new URL(href).pathname;
      }
      const pm = dec.match(/^\/physical\/(.*)-([a-z0-9]{20})$/);
      if (!pm) continue; // e-books, audio, novels by chapter, vouchers
      const branch = pm[1].match(/^\[([^\]]+)\]-/);
      entries.push({ url: href, id: pm[2], slug: pm[1].replace(/^\[[^\]]+\]-/, ''), branch: branch ? branch[1] : null, lastmod: m[2] ?? null });
    }
  }
  return entries;
}

// ---------- product page parsing ----------

const LEXICAL_BLOCKS = new Set(['paragraph', 'heading', 'listitem', 'quote', 'list', 'table', 'tablerow']);
function lexicalToText(detail) {
  let root;
  try {
    root = JSON.parse(detail).root;
  } catch {
    return '';
  }
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'text') out.push(n.text ?? '');
    else if (n.type === 'linebreak') out.push('\n');
    else if (n.type === 'tab') out.push(' ');
    if (n.type === 'listitem') out.push('- ');
    if (Array.isArray(n.children)) for (const c of n.children) walk(c);
    if (LEXICAL_BLOCKS.has(n.type)) out.push('\n');
  };
  walk(root);
  return out
    .join('')
    .replace(/ /g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const SECTION_RE = /^(เนื้อหาโดยสังเขป|สารบัญ|ข้อมูลหนังสือ|ข้อมูลเพิ่มเติม|คำค้นหาที่เกี่ยวข้อง|รายละเอียดสินค้า|คุณสมบัติสินค้า|ทดลองอ่าน|คำนำนิยม|คำนิยม|เกี่ยวกับผู้เขียน|เกี่ยวกับนักเขียน)\s*:?/;
const INFO_LINE_RE = /^(ISBN|รหัสสินค้า|ขนาด|น้ำหนัก|เนื้อในพิมพ์|ชนิดกระดาษ|สำนักพิมพ์|สำนักพิมพ์ต้นฉบับ|เดือนปีที่พิมพ์|ปีที่พิมพ์|ชื่อเรื่องต้นฉบับ|พิมพ์ครั้งที่)\s*:\s*(.*)$/;
const CREDIT_LABELS = [
  ['authors', /^(?:ผู้เขียน|ผู้แต่ง|เขียนโดย|เรื่อง|นักเขียน)$/],
  ['illustrators', /^(?:ผู้วาด|ผู้วาดภาพ|ผู้วาดภาพประกอบ|ภาพประกอบ|ภาพ|วาดภาพ|นักวาด|ผู้วาดภาพการ์ตูน)$/],
  ['translators', /^(?:ผู้แปล|แปลโดย|แปล|ผู้แปลและเรียบเรียง|แปลและเรียบเรียง)$/],
  ['editors', /^(?:บรรณาธิการ|ผู้เรียบเรียง|เรียบเรียง|ผู้รวบรวม|รวบรวม)$/],
];

function parseDetailText(text) {
  const lines = text.split('\n');
  const sections = {};
  const lead = [];
  const credits = { authors: [], illustrators: [], translators: [], editors: [] };
  const info = {};
  let cur = null;
  for (const line of lines) {
    const sec = line.match(SECTION_RE);
    if (sec) {
      cur = sec[1];
      sections[cur] = sections[cur] ?? [];
      continue;
    }
    // "ผู้เขียน   A, B" (label, spaces, names) before the first section
    const cm = line.match(/^([^\s:]{2,25})\s*(?::\s*|\s{2,}|\s)(.+)$/);
    if (!cur && cm) {
      const label = cm[1].trim();
      const credit = CREDIT_LABELS.find(([, re]) => re.test(label));
      if (credit) {
        for (const n of cm[2].split(/\s*,\s*/)) if (n.trim()) credits[credit[0]].push(n.trim());
        continue;
      }
    }
    // info lines "ISBN    : 978... (ปกอ่อน) 184 หน้า" (usually under ข้อมูลหนังสือ, on a few pages above it)
    const im = line.match(INFO_LINE_RE);
    if (im && !(im[1] in info)) {
      info[im[1]] = im[2].trim();
      continue;
    }
    if (cur === 'ข้อมูลหนังสือ') continue;
    if (cur) sections[cur].push(line);
    else lead.push(line);
  }
  const block = (arr) => (arr ?? []).join('\n').replace(/\n{3,}/g, '\n\n').trim() || null;
  return { lead: block(lead), synopsis: block(sections['เนื้อหาโดยสังเขป']), toc: block(sections['สารบัญ']), credits, info, keywords: block(sections['คำค้นหาที่เกี่ยวข้อง']) };
}

function parseProductHtml(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return { kind: 'nodata' };
  let j;
  try {
    j = JSON.parse(m[1]);
  } catch {
    return { kind: 'nodata' };
  }
  const meta = j.props?.pageProps?.meta;
  const p = meta?.physicalProduct;
  if (!p) return { kind: 'noproduct' };
  const text = lexicalToText(p.detail ?? '');
  const d = parseDetailText(text);
  const skus = (p.variants ?? []).map((v) => String(v.sku ?? '').trim()).filter(Boolean);
  const prices = (meta.extendedOrderProduct?.physical?.variants ?? []).map((v) => Number(v.price) / 1e6).filter((x) => x > 0);
  return {
    kind: 'product',
    id: p.id,
    name: p.name,
    shopId: p.shop?.id ?? null,
    shopName: p.shop?.name ?? null,
    shopProducts: p.shop?.numberOfProducts ?? null,
    skus,
    categories: (p.orderedCategories ?? []).map((c) => ({ id: c.id, name: String(c.name ?? '').trim() })),
    tags: p.tags ?? [],
    createdAt: p.createdAt ?? null,
    publishAt: p.publishAt ?? null,
    isDeleted: !!p.isDeleted,
    isHidden: !!p.isHidden,
    price: prices.length ? prices[0] : null,
    ...d,
  };
}

// Compact summary per URL kept in _index.json so a re-run does not re-parse thousands of pages.
function summarize(parsed, status) {
  if (!parsed || parsed.kind !== 'product') return { s: status, k: parsed?.kind ?? null };
  return { s: status, k: 'product', shop: parsed.shopName, shopId: parsed.shopId, n: parsed.shopProducts, sku: parsed.skus[0] ?? null, pub: clean(parsed.info?.['สำนักพิมพ์']), created: parsed.createdAt };
}

// ---------- ISBN ----------

function isbnCheck13(d) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[12]);
}
function isbnOf(parsed) {
  const cands = [...parsed.skus];
  const line = parsed.info?.ISBN ?? null;
  if (line) cands.push(line);
  for (const c of cands) {
    const d = String(c).replace(/[^0-9Xx]/g, '');
    const m = d.match(/97[89]\d{10}/);
    if (m && isbnCheck13(m[0])) return m[0];
  }
  return null;
}
const isSeedIsbn = (isbn) => !!isbn && SEED_ISBN_RE.test(isbn);

// ---------- scope ----------

const COMIC_CATS = new Set(['book-3hmmpo', 'book-jo1673']); // การ์ตูนมังงะ (Manga), หนังสือการ์ตูน
const LN_CATS = new Set(['book-93949d']); // นิยายไลท์โนเวล
const FICTION_CATS = new Set(['book-dhijad', 'book-q9w13d']); // หนังสือวรรณกรรม, นิยายวาย
const COMIC_TITLE_RE = /มังงะ|การ์ตูน|\bmanga\b|\bcomics?\b|คอมมิค|คอมิค/i;
const NOT_COMIC_RE = /วาดการ์ตูน|วาดภาพการ์ตูน|สอนวาด|หัดวาด|ฝึกวาด|how to draw|drawing|ระบายสี|สติก?เกอร์|sticker|coloring|colouring|ตัวการ์ตูน|นักวาดการ์ตูน|การ์ตูนนิสต์|แอนิเมชัน/i;

function scopeOf(parsed) {
  const ids = parsed.categories.map((c) => c.id);
  const top = ids.find((id) => id !== 'book' && /^book-[a-z0-9]+$/.test(id)) ?? ids[1] ?? null;
  const topName = parsed.categories.find((c) => c.id === top)?.name ?? parsed.categories.at(-1)?.name ?? 'no category';
  const leafName = parsed.categories.at(-1)?.name ?? null;
  const head = `${parsed.name}`;
  const drawing = NOT_COMIC_RE.test(head);
  if (top && COMIC_CATS.has(top) && !drawing) return { in: true, type: 'manga', why: topName, leaf: leafName };
  if (COMIC_TITLE_RE.test(head) && !drawing) return { in: true, type: 'manga', why: 'comic format in title', leaf: leafName };
  if (top && LN_CATS.has(top)) return { in: true, type: 'light_novel', why: topName, leaf: leafName };
  if (top && FICTION_CATS.has(top)) return { in: true, type: 'novel', why: topName, leaf: leafName };
  return { in: false, reason: `non-fiction or out of scope: ${topName}`, leaf: leafName };
}

// ---------- titles, volumes, series ----------

const THAI_DIGITS = { '๐': '0', '๑': '1', '๒': '2', '๓': '3', '๔': '4', '๕': '5', '๖': '6', '๗': '7', '๘': '8', '๙': '9' };
const arabic = (s) => String(s ?? '').replace(/[๐-๙]/g, (d) => THAI_DIGITS[d]);
const clean = (s) => (s == null ? null : String(s).replace(/\s+/g, ' ').trim() || null);
const normKey = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const slugify = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

const VOLUME_RE = /(?:เล่มที่|เล่ม|vol\.?|volume|ภาคที่|no\.)\s*(\d+(?:\.\d+)?)(?!\s*[-–~]\s*\d)/i;
const RANGE_RE = /(?:เล่มที่|เล่ม|vol\.?|volume)\s*\d+\s*[-–~]\s*\d+|book ?set|boxset|box set|ชุดกล่อง/i;

function editionOf(title) {
  const notes = [];
  let type = 'regular';
  const rules = [
    ['boxset', /book ?set\s*:?\s*\d*\s*เล่ม|book ?set|boxset|box set|ชุดกล่อง|(?:เล่มที่|เล่ม|vol\.?|volume)\s*\d+\s*[-–~]\s*\d+/i],
    ['limited', /limited|ลิมิเต็ด/i],
    ['special', /special|ฉบับพิเศษ|ฉบับครบรอบ|premium set|premium|พรีเมียม|collector's edition|collector|บรรจุกล่อง/i],
  ];
  for (const [t, re] of rules) {
    const m = title.match(re);
    if (m) {
      if (type === 'regular') type = t;
      notes.push(m[0]);
    }
  }
  for (const m of title.matchAll(/\((บรรจุกล่อง[^)]*)\)/g)) notes.push(m[1]);
  for (const m of title.matchAll(/\((ปกแข็ง|ปกอ่อน|ฉบับปรับปรุง[^)]*|ฉบับพิมพ์ใหม่[^)]*|ฉบับปี[^)]*)\)/g)) notes.push(m[1]);
  // "เล่ม 1 +Siru's Boutique (Premium Set)": a set with a bonus item
  const bonus = [];
  const plus = title.match(/\+\s*([^()+]+?)\s*(?:\(|$)/);
  if (plus && !/^(?:MP3|CD|DVD|USB|CD-ROM)/i.test(plus[1])) {
    bonus.push(plus[1].trim());
    if (type === 'regular') type = 'special';
  }
  return { type, notes: notes.length ? [...new Set(notes)].join(', ') : null, bonus };
}

function volumeOf(title) {
  if (RANGE_RE.test(title)) return null;
  const m = arabic(title).match(VOLUME_RE);
  if (m) return Number(m[1]);
  const n = arabic(title).match(NUMBER_COLON_RE); // "ผจญพ่อมดคณิตศาสตร์ 3 : ตอน ..."
  return n ? Number(n[2]) : null;
}
const NUMBER_COLON_RE = /^(.*?[^\d\s])\s+(\d{1,3})\s*:\s/;

// Series title: the part before "เล่ม N" (subtitles after the number name single volumes), without
// format labels "(ฉบับการ์ตูน)", "(ปกแข็ง)", "(จบ)", set markers or a leading "การ์ตูน".
function seriesTitleOf(title) {
  let t = arabic(title);
  t = t.replace(/\((?:เล่ม\s*\d+\s*[-–~]\s*\d+[^)]*|book ?set[^)]*|บรรจุกล่อง[^)]*)\)/gi, ' ');
  const cut = t.search(/\s(?:เล่มที่|เล่ม|vol\.?|volume)\s*\d/i);
  if (cut > 0) t = t.slice(0, cut);
  else {
    const n = t.match(NUMBER_COLON_RE);
    if (n) t = n[1];
  }
  t = t.replace(/\((?:ฉบับการ์ตูน|ปกแข็ง|ปกอ่อน|จบ|เล่มจบ|ฉบับปรับปรุง[^)]*|ฉบับพิมพ์ใหม่[^)]*|ฉบับปี[^)]*)\)/g, ' ');
  t = t.replace(/^(?:การ์ตูน|มังงะ|นิยาย)\s+/, '');
  t = t.replace(/\s+(?:เล่มที่|เล่ม|vol\.?|volume)\s*\d+(?:\.\d+)?\s*(?:[-–~]\s*\d+)?\s*(?:\(จบ\))?\s*$/i, '');
  t = t.replace(/\s+\d+\s*[-–~]\s*\d+\s*$/, '');
  t = t.replace(/^[\s\-–:|/#+]+|[\s\-–:|/#+]+$/g, '');
  return clean(t) || clean(title);
}

// Series family of one title: the shop writes the same series many ways ("X +Premium Set", "Premium Set X (เล่ม 3-4)",
// "X 2 ตอน ...", "X 1 (ฉบับการ์ตูน)", "ชุด X : ..."). Returns { series, volume } with the set / bonus / format
const SERIES_ALIASES = [
  // [pattern on the series title after the generic clean-up, replacement series title]
  [/^Chef's Menu$/i, "Chef's Menu สูตรรัก เมนูร้อน"],
  [/^Sherlock Holmes\s*:.*ยอดนักสืบเชอร์ล็อก โฮล์มส์.*$/i, 'ยอดนักสืบเชอร์ล็อก โฮล์มส์'],
  [/^เลมอน\s*:\s*Lemon$/i, 'เลมอน'],
];
function seriesFamily(title, volume) {
  const t = String(title).replace(/^premium (?:box )?set\s*:?\s*/i, '');
  let st = seriesTitleOf(t);
  st = st.replace(/\s*\(set\)\s*/gi, ' ').replace(/\s*\+.*$/, '').replace(/^ชุด\s+/, '');
  let vol = volume;
  const nTon = arabic(st).match(/^(.*?[^\d\s])\s+(\d{1,2})\s+ตอน\s/);
  if (nTon) {
    st = nTon[1];
    vol = vol ?? Number(nTon[2]);
  }
  const bare = arabic(st).match(/^(.*[^\d\s])\s+(\d{1,2})$/);
  if (bare && !/\d$/.test(bare[1])) {
    st = bare[1];
    vol = vol ?? Number(bare[2]);
  }
  st = clean(st.replace(/^[\s\-–:|/#+]+|[\s\-–:|/#+]+$/g, '')) || seriesTitleOf(title);
  for (const [re, to] of SERIES_ALIASES) if (re.test(st)) st = to;
  return { series: st, volume: vol };
}

// Synopsis: the publisher's "เนื้อหาโดยสังเขป" section; the short lead line above the credits otherwise.
function synopsisOf(parsed) {
  let s = parsed.synopsis;
  if (!s || s.length < 30) {
    const lead = parsed.lead && parsed.lead.length >= 30 ? parsed.lead : null;
    s = lead ?? s;
  }
  if (!s) return null;
  s = s
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.length >= 20 ? s : null;
}

// "เดือนปีที่พิมพ์ : 03/2025" -> 2025-03-01 (first of the month); "--/2025" -> null (year only).
function pubDateOf(info) {
  const v = info['เดือนปีที่พิมพ์'] ?? info['ปีที่พิมพ์'] ?? null;
  if (!v) return { date: null, raw: null };
  const m = arabic(v).match(/(\d{1,2})\s*\/\s*(\d{4})/);
  if (!m) return { date: null, raw: v };
  let y = Number(m[2]);
  if (y > 2400) y -= 543; // Buddhist era
  const mo = Number(m[1]);
  if (mo < 1 || mo > 12 || y < 1950 || y > 2100) return { date: null, raw: v };
  return { date: `${y}-${String(mo).padStart(2, '0')}-01`, raw: v };
}

// Store categories that name a genre in our list (every category stays in source_categories for stage 3).
// The store's mystery category also names horror ("สืบสวน ซ่อนเงื่อน สยองขวัญ"): it maps to Mystery only.
// Its gay/lesbian category is one ("ชายรักชาย (Yaoi) หญิงรักหญิง (Yuri)"): Boys' Love unless the book
// says yuri / หญิงรักหญิง. Knowledge, science, history and money comic categories are not story genres.
const CATEGORY_GENRES = [
  [/แฟนตาซี/, 'Fantasy'],
  [/ผจญภัย/, 'Adventure'],
  [/แอคชั่น/, 'Action'],
  [/สืบสวน|ซ่อนเงื่อน/, 'Mystery'],
  [/นิยายผี/, 'Horror'],
  [/^นวนิยายวิทยาศาสตร์/, 'Science Fiction'],
  [/โรแมนติก|นิยายรัก/, 'Romance'],
  [/นิยายจีน|กำลังภายใน/, 'Chinese Novel'],
];
const NOT_STORY_CATEGORY = /ความรู้|วิทยาศาสตร์|ประวัติศาสตร์|คณิต|การเงิน|การพัฒนาตนเอง/;
function genresOf(type, categoryNames, text) {
  const out = [];
  const add = (g) => !out.includes(g) && out.push(g);
  for (const name of categoryNames) {
    if (type === 'manga' && NOT_STORY_CATEGORY.test(name)) continue;
    for (const [re, g] of CATEGORY_GENRES) if (re.test(name)) add(g);
    if (/Yaoi|ชายรักชาย|การ์ตูนวาย|นิยายวาย/i.test(name)) add(/yuri|ยูริ|หญิงรักหญิง|girls[’']? ?love|GL/i.test(text) ? 'Yuri' : "Boys' Love");
  }
  return out;
}

// ---------- index of fetched pages ----------

let index = {};
async function loadIndex() {
  try {
    index = JSON.parse(await fs.readFile(INDEX_FILE, 'utf8'));
  } catch {
    index = {};
  }
}
let indexDirty = 0;
async function saveIndex(force = false) {
  if (!force && indexDirty < 50) return;
  indexDirty = 0;
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const tmp = INDEX_FILE.replace(/\.json$/, '.tmp');
  await fs.writeFile(tmp, JSON.stringify(index));
  await fs.rename(tmp, INDEX_FILE);
}

// Publisher shops: "สำนักพิมพ์ซีเอ็ด", plus any other shop (an imprint's own shop) whose pages so far are
// mostly SE-ED ISBNs (at least 5 pages, 70 %). The general "SE-ED SHOP" and the curated shops sell every
// publisher and never qualify.
const shopStats = new Map(); // shopId -> { name, total, seed, counted:Set }
const countedUrls = new Set();
function countShop(s, url) {
  if (!s || s.k !== 'product' || !s.shopId) return;
  if (url) {
    if (countedUrls.has(url)) return;
    countedUrls.add(url);
  }
  const st = shopStats.get(s.shopId) ?? { name: s.shop, total: 0, seed: 0 };
  st.total++;
  if (/^(?:97861608|978974212)/.test(String(s.sku ?? ''))) st.seed++;
  shopStats.set(s.shopId, st);
}
function isPublisherShop(s) {
  if (!s || s.k !== 'product') return false;
  if (SEED_SHOP_NAME_RE.test(s.shop ?? '')) return true;
  if (/^SE-ED SHOP$/i.test(s.shop ?? '')) return false;
  const st = shopStats.get(s.shopId);
  return !!st && st.total >= 5 && st.seed / st.total >= 0.7;
}

// Fetch (or read from cache) a product page and return its parsed record; the index gets the summary.
const parsedCache = new Map();
async function getProduct(entry) {
  if (parsedCache.has(entry.url)) return parsedCache.get(entry.url);
  const r = await fetchCached(entry.url);
  if (r.status === null || r.status === 'temporary' || r.status === 'robots') return { status: r.status, parsed: null };
  const parsed = r.status === 200 && r.body ? parseProductHtml(r.body.toString('utf8')) : null;
  index[entry.url] = summarize(parsed, r.status);
  countShop(index[entry.url], entry.url);
  indexDirty++;
  const out = { status: r.status, parsed };
  // keep full records only for SE-ED ISBN pages (memory); others are re-read from cache when needed
  if (parsed?.kind === 'product' && (isSeedIsbn(isbnOf(parsed)) || isPublisherShop(index[entry.url]))) parsedCache.set(entry.url, out);
  return out;
}

// ---------- main ----------

async function main() {
  const started = Date.now();
  console.log(`Mode: ${OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${MAX !== Infinity ? `, max ${MAX}` : ''}, stride ${STRIDE}, gap ${GAP}`);
  progress.doing = 'Reading sitemaps';
  writeStatus(true);
  await robotsFor(SOURCE);
  await loadIndex();

  const entries = await loadSitemapEntries();
  const cands = entries.filter((e) => !e.branch);
  const branchCopies = entries.filter((e) => e.branch);
  console.log(`Sitemaps: ${entries.length} physical product URLs; ${cands.length} non-branch; ${branchCopies.length} branch copies ("[สาขา]-...", skipped as duplicates)`);

  // Work plan: P0 every page already in the cache (no network: resume after a crash); P1 shop map (every
  // STRIDE-th non-branch product, coarse to fine: every 8th sample first, then the 4th, 2nd, rest);
  // P2 expansion around SE-ED publisher-shop pages (runs as soon as a hit is found); P3 one copy of every
  // title that SE-ED also stocks on its branch shelves.
  const posOfUrl = new Map(cands.map((e, i) => [e.url, i]));
  const isHitSummary = (s) => isPublisherShop(s);
  const sampleIdx = [];
  for (let i = 0; i < cands.length; i += STRIDE) sampleIdx.push(i);
  const level = (i) => {
    const n = i / STRIDE;
    return n % 8 === 0 ? 0 : n % 4 === 0 ? 1 : n % 2 === 0 ? 2 : 3;
  };
  const sampleOrder = [...sampleIdx].sort((a, b) => level(a) - level(b) || a - b);
  const isCached = (url) => existsSync(cachePaths(url).metaPath);

  // P3 targets: per branch-stocked title, the non-branch copy with the same slug if there is one,
  // else the first branch copy.
  const bySlug = new Map();
  for (const e of cands) if (!bySlug.has(e.slug)) bySlug.set(e.slug, e);
  const branchTitleTargets = [];
  const seenBranchSlug = new Set();
  for (const e of branchCopies) {
    if (seenBranchSlug.has(e.slug)) continue;
    seenBranchSlug.add(e.slug);
    branchTitleTargets.push(bySlug.get(e.slug) ?? e);
  }

  let inScopeFound = 0;
  const seedIsbnsSeen = new Set();
  const seenUrls = new Set();
  let stop = false;
  const expansionDone = new Set(); // hit positions whose neighbourhood has been queued
  let fetchedThisRun = 0;
  const etaPerReq = MIN_INTERVAL_MS + 400;

  async function visit(entry) {
    if (stop || seenUrls.has(entry.url)) return null;
    seenUrls.add(entry.url);
    const { status, parsed } = await getProduct(entry);
    if (status !== null && status !== 'temporary') fetchedThisRun++;
    const summary = index[entry.url];
    if (parsed?.kind === 'product') {
      const isbn = isbnOf(parsed);
      if (isSeedIsbn(isbn) && !seedIsbnsSeen.has(isbn)) {
        seedIsbnsSeen.add(isbn);
        const sc = scopeOf(parsed);
        if (sc.in) {
          inScopeFound++;
          progress.series = seriesTitleOf(parsed.name);
          console.log(`  in scope #${inScopeFound}: ${parsed.name} (${isbn}, ${parsed.shopName})`);
          if (inScopeFound >= MAX) stop = true;
        }
      }
    }
    await saveIndex();
    return summary;
  }

  // neighbourhood of a hit at candidate position h: walk outwards until GAP non-hits in a row
  async function expand(h) {
    if (expansionDone.has(h)) return;
    expansionDone.add(h);
    for (const dir of [1, -1]) {
      let misses = 0;
      for (let i = h + dir; i >= 0 && i < cands.length && misses < GAP && !stop; i += dir) {
        const e = cands[i];
        const s = seenUrls.has(e.url) ? index[e.url] : (await visit(e)) ?? index[e.url];
        if (isHitSummary(s)) {
          misses = 0;
          expansionDone.add(i);
        } else misses++; // other shop, 404, or (offline) not cached
        tick('Reading the SE-ED publisher shop (around its pages)');
      }
    }
  }

  // ETA: sample and branch-title pages not read yet, plus the publisher-shop pages not read yet
  // (the shop page states its size) with a margin for the GAP pages at each batch edge.
  const shopSize = () => {
    for (const s of Object.values(index)) if (isHitSummary(s) && s.n) return s.n;
    return 2711; // seen on 7 Dec 2026
  };
  const leftEstimate = () => {
    let left = 0;
    for (const i of sampleIdx) if (!index[cands[i].url]) left++;
    for (const e of branchTitleTargets) if (!index[e.url]) left++;
    let shopKnown = 0;
    for (const s of Object.values(index)) if (isHitSummary(s)) shopKnown++;
    return left + Math.max(0, Math.round((shopSize() - shopKnown) * 1.15));
  };
  let lastEta = { at: 0, left: 0 };
  const tick = (doing) => {
    progress.doing = doing;
    if (Date.now() - lastEta.at > 60000) lastEta = { at: Date.now(), left: leftEstimate() };
    const left = Math.max(0, lastEta.left - Math.round((Date.now() - lastEta.at) / etaPerReq));
    progress.done = fetchedThisRun;
    progress.total = fetchedThisRun + left;
    const etaH = (left * etaPerReq) / 3600000;
    const eta = etaH < 1 ? `${Math.round(etaH * 60)} min` : `${etaH.toFixed(1)} h`;
    const fin = new Date(Date.now() + left * etaPerReq).toISOString().slice(0, 16).replace('T', ' ');
    progress.note = `crawling se-ed.com: ${Object.keys(index).length} pages read, ${seedIsbnsSeen.size} SE-ED ISBNs, ${inScopeFound} in scope; ~${left} pages left, ETA ~${eta} (≈${fin} UTC)`;
    writeStatus();
  };

  try {
    // P0: everything already cached (no network), so a crash or a stop resumes where it was
    progress.doing = 'Re-reading cached pages';
    writeStatus(true);
    for (const e of [...cands, ...branchCopies]) {
      if (stop) break;
      if (index[e.url] || isCached(e.url)) {
        await visit(e);
        tick('Re-reading cached pages');
      }
    }
    // P2 for every publisher-shop page known so far
    for (const [url, s] of Object.entries(index)) {
      if (stop) break;
      if (!isHitSummary(s)) continue;
      const i = posOfUrl.get(url);
      if (i !== undefined) await expand(i);
    }
    // P1 + P2 interleaved: samples coarse to fine; expand around every publisher-shop page as soon as it is seen.
    for (const i of sampleOrder) {
      if (stop) break;
      const s = (await visit(cands[i])) ?? index[cands[i].url];
      if (isHitSummary(s)) await expand(i);
      tick('Sampling se-ed.com product pages (shop map)');
    }
    // P3: one copy per branch-stocked title
    for (const e of branchTitleTargets) {
      if (stop) break;
      const s = (await visit(e)) ?? index[e.url];
      if (isHitSummary(s)) {
        const i = posOfUrl.get(e.url);
        if (i !== undefined) await expand(i);
      }
      tick('Checking titles on SE-ED branch shelves');
    }
    // P4: series completion. For every in-scope SE-ED series found so far, read one copy of every other
    // sitemap title that starts with the same series name (missing volumes that sit in other shops).
    if (!stop) {
      const stems = new Map(); // normKey(series title) -> series title
      for (const { parsed } of parsedCache.values()) {
        if (parsed?.kind !== 'product' || !isSeedIsbn(isbnOf(parsed)) || !scopeOf(parsed).in) continue;
        const title = parsed.name.replace(/^\((?:Fiction|Children|Knowledge|Set)\)\s*/i, '');
        const k = normKey(seriesTitleOf(title));
        if (k.length >= 4) stems.set(k, seriesTitleOf(title));
        const colon = title.indexOf(' : ');
        if (colon > 0 && volumeOf(title) === null) {
          const pre = title.slice(0, colon).replace(/^(?:การ์ตูน|มังงะ|นิยาย)\s+/, '');
          if (normKey(pre).length >= 6) stems.set(normKey(pre), pre);
        }
      }
      const knownSlugs = new Set();
      for (const e of [...cands, ...branchCopies]) if (index[e.url]) knownSlugs.add(e.slug);
      const slugKey = (slug) => normKey(slug.replace(/^\((?:Fiction|Children|Knowledge|Set)\)-/i, '').replace(/^(?:การ์ตูน|มังงะ|นิยาย)-/, ''));
      const targets = new Map(); // slug -> entry
      const stemList = [...stems.keys()];
      for (const e of [...cands, ...branchCopies]) {
        if (knownSlugs.has(e.slug) || targets.has(e.slug)) continue;
        const k = slugKey(e.slug);
        if (stemList.some((st) => k.startsWith(st))) targets.set(e.slug, e);
      }
      console.log(`Series completion: ${stems.size} in-scope series names; ${targets.size} other titles to check`);
      for (const e of targets.values()) {
        if (stop) break;
        const s = (await visit(e)) ?? index[e.url];
        if (isHitSummary(s)) {
          const i = posOfUrl.get(e.url);
          if (i !== undefined) await expand(i);
        }
        tick('Checking other volumes of SE-ED series');
      }
    }
    // one more try for pages that failed temporarily (5xx / network), after a pause
    if (!stop && !OFFLINE && temporaryFailures.length) {
      const again = temporaryFailures.splice(0);
      console.log(`Retrying ${again.length} temporary failures in 2 minutes`);
      progress.doing = `Retrying ${again.length} pages that failed temporarily`;
      writeStatus(true);
      await sleep(120000);
      const byUrl = new Map([...cands, ...branchCopies].map((e) => [e.url, e]));
      for (const url of again) {
        const e = byUrl.get(url);
        if (!e) continue;
        seenUrls.delete(url);
        const s = (await visit(e)) ?? index[url];
        if (isHitSummary(s)) {
          const i = posOfUrl.get(url);
          if (i !== undefined) await expand(i);
        }
      }
    }
  } catch (err) {
    if (err instanceof HostBlocked) {
      warn(`stopped: ${err.message}. A question was written to .pipeline/questions/cs-blocked.json`);
      progress.state = 'blocked';
      progress.doing = 'Blocked by the site; question raised';
      writeStatus(true);
    } else throw err;
  }
  await saveIndex(true);

  // ---------- build output from every SE-ED ISBN page in the index ----------
  progress.doing = 'Building seed.json';
  writeStatus(true);

  // SE-ED's own books: ISBN 978-616-08 / 978-974-212, or a page that prints one of SE-ED's imprint names
  // (the names printed on those ISBN pages, seen at least twice). The second rule catches SE-ED's older
  // ISBN blocks (978-974-509 / -512 / -534 ...) and its products sold under a store barcode.
  const corePrefix = (sku) => /^(?:97861608|978974212)/.test(String(sku ?? ''));
  const familyCount = new Map();
  for (const s of Object.values(index)) if (s.k === 'product' && corePrefix(s.sku) && s.pub) familyCount.set(s.pub, (familyCount.get(s.pub) ?? 0) + 1);
  const FAMILY = new Set([...familyCount].filter(([, c]) => c >= 2).map(([n]) => n));
  const seedPages = [];
  let productPagesKnown = 0;
  const shopCounts = {};
  for (const e of [...cands, ...branchCopies]) {
    const s = index[e.url];
    if (!s || s.k !== 'product') continue;
    productPagesKnown++;
    const inShop = isPublisherShop(s);
    if (inShop) shopCounts[s.shop] = (shopCounts[s.shop] ?? 0) + 1;
    if (!corePrefix(s.sku) && !FAMILY.has(s.pub)) continue;
    const { parsed } = await getProduct(e);
    if (!parsed || parsed.kind !== 'product') continue;
    const isbn = isbnOf(parsed);
    const via = isSeedIsbn(isbn) ? 'prefix' : 'imprint';
    if (via === 'imprint' && !FAMILY.has(clean(parsed.info['สำนักพิมพ์']))) continue;
    seedPages.push({ e, parsed, isbn, inShop, via, key: isbn ?? `sku:${parsed.skus[0] ?? parsed.id}` });
  }

  // one record per ISBN (or store code): the publisher-shop copy first, then the earliest sitemap position
  const byIsbn = new Map();
  const rank = (x) => (x.inShop ? 0 : x.e.branch ? 2 : 1);
  for (const x of seedPages) {
    const prev = byIsbn.get(x.key);
    if (!prev || rank(x) < rank(prev) || (rank(x) === rank(prev) && (posOfUrl.get(x.e.url) ?? 1e9) < (posOfUrl.get(prev.e.url) ?? 1e9))) byIsbn.set(x.key, x);
  }

  // Imprints and prefixes (for the coordinator)
  const imprintNames = {};
  const viaImprint = {};
  for (const x of byIsbn.values()) {
    const n = clean(x.parsed.info['สำนักพิมพ์']) ?? '(none)';
    imprintNames[n] = (imprintNames[n] ?? 0) + 1;
    if (x.via === 'imprint') {
      const pre = x.isbn ? `ISBN ${x.isbn.slice(0, 3)}-${x.isbn.slice(3, 6)}-${x.isbn.slice(6, 9)}` : 'store barcode, no ISBN';
      viaImprint[pre] = (viaImprint[pre] ?? 0) + 1;
    }
  }
  // publisher-shop pages that are not SE-ED's by either rule
  const otherInShop = {};
  for (const e of cands) {
    const s = index[e.url];
    if (!s || s.k !== 'product' || !isPublisherShop(s) || corePrefix(s.sku) || FAMILY.has(s.pub)) continue;
    const k = `${String(s.sku ?? '').slice(0, 9)}… / ${s.pub ?? '?'}`;
    otherInShop[k] = (otherInShop[k] ?? 0) + 1;
  }

  const skipped = {};
  const books = [];
  const seenDuplicates = { copies: seedPages.length - byIsbn.size };
  let dateFromMonth = 0;
  let yearOnly = 0;
  for (const x of [...byIsbn.values()].sort((a, b) => (posOfUrl.get(a.e.url) ?? 0) - (posOfUrl.get(b.e.url) ?? 0))) {
    const p = x.parsed;
    const sc = scopeOf(p);
    if (!sc.in) {
      skipped[sc.reason] = (skipped[sc.reason] ?? 0) + 1;
      continue;
    }
    if (p.isDeleted) {
      skipped['deleted in the shop'] = (skipped['deleted in the shop'] ?? 0) + 1;
      continue;
    }
    const title = clean(p.name.replace(/^\((?:Fiction|Children|Knowledge|Set)\)\s*/i, ''));
    const fam = seriesFamily(title, volumeOf(title));
    let volume = fam.volume;
    const ed = editionOf(title);
    // "เล่ม 5 ภาคต้น" / "เล่ม 5 ภาคปลาย": the second half of a split final volume is the next volume number
    const half = arabic(title).match(/เล่ม\s*(\d+)\s*ภาคปลาย/);
    if (half && volume !== null && ed.type !== 'boxset') {
      volume = Number(half[1]) + 1;
      ed.notes = [ed.notes, `เล่ม ${half[1]} ภาคปลาย`].filter(Boolean).join(', ');
    }
    const date = pubDateOf(p.info);
    if (date.date) dateFromMonth++;
    else if (date.raw) yearOnly++;
    const original = clean(p.info['ชื่อเรื่องต้นฉบับ']);
    books.push({
      seriesTitle: fam.series,
      type: sc.type,
      categories: p.categories.filter((c) => c.id !== 'book').map((c) => c.name),
      original,
      book: {
        ref: `${KEY}:${x.e.id}${volume !== null && ed.type !== 'boxset' ? `:${volume}` : ''}`,
        title,
        volume_number: ed.type === 'boxset' ? null : volume,
        item_type: sc.type,
        edition_type: ed.type,
        edition_notes: ed.notes,
        cover_url: null,
        synopsis: synopsisOf(p),
        price: p.price,
        currency: 'THB',
        isbn: x.isbn,
        product_url: x.e.url,
        publication_date: date.date,
        authors: p.credits.authors,
        illustrators: p.credits.illustrators,
        translators: p.credits.translators,
        bonus_items: ed.bonus,
      },
      imprint: clean(p.info['สำนักพิมพ์']),
    });
  }

  // the same product listed twice (one copy without an ISBN, e.g. a branch listing): keep the one with the ISBN
  {
    const keyOf = (b) => `${b.type}|${normKey(b.book.title)}|${b.book.edition_type}`;
    const withIsbn = new Set(books.filter((b) => b.book.isbn).map(keyOf));
    for (let i = books.length - 1; i >= 0; i--) {
      if (!books[i].book.isbn && withIsbn.has(keyOf(books[i]))) {
        warn(`dropped a no-ISBN copy of "${books[i].book.title}" (the same listing with an ISBN is kept)`);
        books.splice(i, 1);
      }
    }
  }
  // a hardcover printing beside the paperback of the same volume is another edition, not a second regular book
  {
    const groups = new Map();
    for (const b of books) {
      if (b.book.edition_type !== 'regular') continue;
      const k = `${b.type}|${normKey(b.seriesTitle)}|${b.book.volume_number ?? ''}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(b);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const hard = g.filter((b) => /ปกแข็ง/.test(b.book.title));
      if (hard.length && hard.length < g.length)
        for (const b of hard) {
          b.book.edition_type = 'other';
          b.book.edition_notes = [b.book.edition_notes, 'hardcover (ปกแข็ง)'].filter(Boolean).join(', ');
          if (b.book.volume_number !== null) b.book.ref = `${b.book.ref}:hc`;
        }
    }
  }
  // series. Books without a volume number: "X : ชุด Y" belongs to series Y; "X : subtitle" belongs to
  // series X when at least two books of the same type share that X (e.g. "อัจฉริยะวิทยาศาสตร์ : ...").
  const noFormat = (s) => clean(s.replace(/\((?:ฉบับการ์ตูน|ปกแข็ง|ปกอ่อน|จบ)\)/g, ' ').replace(/^(?:การ์ตูน|มังงะ|นิยาย|ชุด)\s+/, ''));
  const prefixCount = new Map();
  const prefixOf = (b) => {
    if (b.book.volume_number !== null) return null;
    const t = b.book.title;
    const set = t.match(/:\s*ชุด\s*([^:()]+?)\s*(?:\(|$)/);
    if (set) return { title: noFormat(set[1]), forced: true };
    const cuts = [t.indexOf(' : '), t.indexOf(' ตอน ')].filter((i) => i > 0);
    if (cuts.length) return { title: noFormat(t.slice(0, Math.min(...cuts))), forced: false };
    return null;
  };
  for (const b of books) {
    const p = prefixOf(b);
    if (p && p.title) prefixCount.set(`${b.type}|${normKey(p.title)}`, (prefixCount.get(`${b.type}|${normKey(p.title)}`) ?? 0) + 1);
  }
  for (const b of books) {
    const p = prefixOf(b);
    if (p && p.title && (p.forced || prefixCount.get(`${b.type}|${normKey(p.title)}`) >= 2)) b.seriesTitle = p.title;
  }
  const seriesMap = new Map();
  for (const b of books) {
    const k = `${b.type}|${normKey(b.seriesTitle)}`;
    if (!seriesMap.has(k)) {
      seriesMap.set(k, {
        ref: '',
        title: b.seriesTitle,
        original_title: null,
        series_type: b.type,
        genres: [],
        source_categories: [],
        imprints: [],
        books: [],
        merchandise: [],
      });
    }
    const s = seriesMap.get(k);
    s.books.push(b.book);
    for (const c of b.categories) if (!s.source_categories.includes(c)) s.source_categories.push(c);
    if (b.imprint && !s.imprints.includes(b.imprint)) s.imprints.push(b.imprint);
    if (b.original) {
      const ot = b.original
        .replace(/\s*(?:\bvol\.?|\bvolume|\bv\.|\bno\.|#|เล่ม)\s*\d+.*$/i, '')
        .replace(/\s+\d+\s*$/, '')
        .trim();
      if (ot && ot !== '-') (s._originals ??= new Set()).add(ot);
    }
  }
  const seriesList = [...seriesMap.values()];
  for (const s of seriesList) {
    // one original title for the series only when its books agree (subtitled one-shots grouped by prefix do not)
    if (s._originals?.size === 1) s.original_title = [...s._originals][0];
    delete s._originals;
  }
  for (const s of seriesList) {
    s.genres = genresOf(s.series_type, s.source_categories, s.books.map((b) => `${b.title} ${b.synopsis ?? ''}`).join(' '));
    s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  }
  // a novel and a comic of the same title
  const byTitle = new Map();
  for (const s of seriesList) {
    const k = normKey(s.title);
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(s);
  }
  for (const g of byTitle.values()) {
    if (g.length > 1 && g.some((s) => s.series_type === 'manga') && g.some((s) => s.series_type !== 'manga')) {
      for (const s of g) if (s.series_type === 'novel' || s.series_type === 'light_novel') s.title = `${s.title} (นิยาย)`;
    }
  }
  // already on the site under another publisher as the comic (Phoenix Next, 978-616-599 / 978-616-624, checked
  // read-only 2026-12-07): this is the SE-ED novel, so it gets the same "(นิยาย)" suffix as the other pairs
  for (const s of seriesList) if (s.series_type === 'novel' && s.title === 'เรเลียนา พระเอกของฉันเป็นท่านดยุก') s.title = `${s.title} (นิยาย)`;
  const usedRefs = new Set();
  for (const s of seriesList) {
    const slug = slugify(s.title) || 'untitled';
    let ref = `${KEY}:series:${slug}`;
    if (usedRefs.has(ref)) ref = `${KEY}:series:${slug}-${s.series_type}`;
    let n = 2;
    while (usedRefs.has(ref)) ref = `${KEY}:series:${slug}-${n++}`;
    usedRefs.add(ref);
    s.ref = ref;
  }
  // duplicate book refs (same product id and volume cannot happen; guard anyway)
  const bookRefs = new Set();
  for (const s of seriesList)
    for (const b of s.books) {
      if (bookRefs.has(b.ref)) warn(`duplicate book ref ${b.ref}`);
      bookRefs.add(b.ref);
    }
  seriesList.sort((a, b) => a.ref.localeCompare(b.ref));

  const bookCount = seriesList.reduce((n, s) => n + s.books.length, 0);
  const withSynopsis = seriesList.reduce((n, s) => n + s.books.filter((b) => b.synopsis).length, 0);
  const withIsbn = seriesList.reduce((n, s) => n + s.books.filter((b) => b.isbn).length, 0);

  // coverage estimate from the shop map: SE-ED ISBN pages found by the stride sample outside the
  // publisher shop whose ISBN the publisher shop does not carry
  const shopIsbns = new Set(seedPages.filter((x) => x.inShop).map((x) => x.isbn));
  let sampleSeedOutside = 0;
  let sampleSeedOutsideMissing = 0;
  let samplesKnown = 0;
  for (const i of sampleIdx) {
    const s = index[cands[i].url];
    if (!s) continue;
    samplesKnown++;
    if (s.k === 'product' && !isPublisherShop(s) && /^(?:97861608|978974212)/.test(String(s.sku ?? ''))) {
      sampleSeedOutside++;
      if (!shopIsbns.has(String(s.sku))) sampleSeedOutsideMissing++;
    }
  }

  const complete = !OFFLINE && !stop && progress.state !== 'blocked' && temporaryFailures.length === 0 && samplesKnown === sampleIdx.length;
  warnings.unshift(
    `Route: se-ed.com is a marketplace (${cands.length} non-branch product pages in its sitemaps, every publisher, no publisher filter without the store's JSON API, which is not used). SE-ED's own titles were found through its publisher shop(s) (${Object.entries(shopCounts).map(([n, c]) => `"${n}" ${c} pages read`).join(', ') || 'none read'}; "สำนักพิมพ์ซีเอ็ด" states ${shopSize()} products): the sitemaps list products in creation order, so every ${STRIDE}th product page was read as a shop map, the neighbourhood of each publisher-shop page was read until ${GAP} other-shop pages in a row, one copy of each of the ${branchTitleTargets.length} titles SE-ED stocks on its branch shelves was read, and every other sitemap title that starts with the name of an in-scope SE-ED series was read. Books kept: ISBN 978-616-08-… or 978-974-212-… from any shop, or a page printing one of SE-ED's imprint names (${[...FAMILY].join(', ')}), one record per ISBN (${seenDuplicates.copies} extra copies in other shops dropped). Trade-off: an SE-ED ISBN that is sold only by the general "SE-ED SHOP" (not in the publisher shop, not on branch shelves) is found only if the stride sample hits it.`,
    `Coverage check: the ${samplesKnown} sampled pages include ${sampleSeedOutside} SE-ED ISBN pages outside the publisher shop; ${sampleSeedOutsideMissing} of them have an ISBN the publisher shop does not carry, i.e. roughly ${sampleSeedOutsideMissing * STRIDE} SE-ED ISBN pages (all types, mostly backlist non-fiction) may exist outside the route.`,
    'cover_url is null for every book: all se-ed.com images are on mp-static.se-ed.com, which this pipeline never requests (stage 3 finds covers elsewhere).',
    `publication_date comes from "เดือนปีที่พิมพ์" (month/year of the printing shown on the page; the day is set to 01) for ${dateFromMonth} books; ${yearOnly} pages give only a year and keep publication_date null.`,
    `Imprint names printed on the kept pages (สำนักพิมพ์ field): ${Object.entries(imprintNames).sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} ${c}`).join('; ') || 'none'}.`,
    `Kept by imprint name rather than ISBN prefix (SE-ED's other ISBN blocks): ${Object.entries(viaImprint).sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} ${c}`).join('; ') || 'none'}. Publisher-shop pages that are SE-ED's by neither rule (not kept; code / printed publisher): ${Object.entries(otherInShop).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([n, c]) => `${n} ${c}`).join('; ') || 'none'}.`,
    'Series grouping: the part of the title before "เล่ม N"; titles without a volume number are one-book series. Knowledge manga and kids\' knowledge comics are item_type manga; light novels light_novel; other fiction novel. genres holds only store categories that map to a story genre; every store category is kept in source_categories (not imported) for stage 3.',
  );
  if (!complete) warnings.unshift(`INCOMPLETE run (${OFFLINE ? 'offline' : stop ? `--max ${MAX}` : progress.state === 'blocked' ? 'blocked' : `${temporaryFailures.length} temporary failures, ${sampleIdx.length - samplesKnown} sample pages not read yet`}): re-run to finish; everything read so far is cached.`);
  if (temporaryFailures.length) warn(`${temporaryFailures.length} URL(s) failed temporarily (5xx/network) and were not cached; a re-run fetches them: ${temporaryFailures.slice(0, 10).join(' ')}`);

  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: SOURCE,
    generated_at: new Date().toISOString(),
    summary: {
      series: seriesList.length,
      books: bookCount,
      merchandise: 0,
      with_isbn: withIsbn,
      with_synopsis: withSynopsis,
      with_cover: 0,
      seed_isbn_titles_found: byIsbn.size,
      product_pages_read: productPagesKnown,
      complete,
      skipped,
    },
    warnings,
    series: seriesList,
  };
  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  await fs.writeFile(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${OUT_FILE}`);
  console.log(`series ${seriesList.length}, books ${bookCount}, synopsis ${withSynopsis}, SE-ED ISBN titles ${byIsbn.size}, skipped ${JSON.stringify(skipped)}`);
  console.log(`network requests this run: ${networkRequests}; runtime ${((Date.now() - started) / 1000).toFixed(0)}s`);

  progress.books = bookCount;
  progress.seriesCount = seriesList.length;
  progress.series = null;
  progress.done = fetchedThisRun;
  progress.total = fetchedThisRun;
  if (progress.state !== 'blocked') {
    if (complete && MAX === Infinity) {
      progress.state = 'done';
      progress.step = 'data ready';
      progress.doing = 'Crawl complete; seed.json written';
      progress.note = `data ready: ${seriesList.length} series, ${bookCount} books (${withSynopsis} with synopsis, 0 covers: mp-static banned), ${byIsbn.size} SE-ED ISBN titles seen; skipped ${Object.values(skipped).reduce((a, b) => a + b, 0)} non-fiction`;
    } else {
      progress.state = MAX !== Infinity ? 'running' : 'waiting';
      progress.doing = MAX !== Infinity ? `Test run (--max ${MAX}) written; checking by hand` : 'Partial data written; re-run to finish';
      progress.note = `partial: ${seriesList.length} series, ${bookCount} books so far (${fetchedThisRun} pages read this run)`;
    }
  }
  writeStatus(true);
}

main()
  .catch((err) => {
    console.error(err);
    progress.state = 'blocked';
    progress.doing = `Crashed: ${String(err.message).slice(0, 80)}`;
    writeStatus(true);
    process.exitCode = 1;
  })
  .finally(() => {
    if (statusTimer) clearInterval(statusTimer);
  });
