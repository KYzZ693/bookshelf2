#!/usr/bin/env node
// Tomorrow Comix / ทูมอร์โรว์ คอมิกซ์ (TMCX; tmcomix.com/tmcxcart, X-Cart 5, http only) catalog scraper.
//
// Usage:
//   node scripts/scrapers/tmcx.mjs                          crawl (cached) and write scripts/data/tmcx.json
//   node scripts/scrapers/tmcx.mjs --offline                rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/tmcx.mjs --max 20                 stop after 20 products (quick test)
//   node scripts/scrapers/tmcx.mjs --status opus-collect-c  write .pipeline/agents/opus-collect-c.json while running
//
// Source: the shop's category menu (one leaf category per series, under "JP manga", "TH manga" and "Book"),
// each category page (series description + its products) and each product page (title, ISBN, first Thai
// print date, price, image). There is no robots.txt (404 = no restrictions); we keep 1 request per 3.5 s.
// Product ids are NOT scanned: the shop answers 403 for ids that are not on sale, and a 403 stops the crawl.
//
// Catalog notes (checked against the live shop):
// - The shop looks frozen since ~2017; some series categories are empty (no products listed).
// - Product images are 125 px wide thumbnails only: below the 300 px minimum, so cover_url stays null.
// - ISBNs are 10-digit (974-...): converted to ISBN-13 (978 + 9 digits + new check digit).
// - "พิมพ์ครั้งแรกในประเทศไทยเมื่อ: Jul 2005" -> 2005-07-01 (month precision); a bare year is not stored.
// - The category description is the series synopsis: it goes on the first listed volume.
import { createKit, clean, htmlToText, decodeEntities, isbn13 } from './lib/kit.mjs';
import { pickCover, cleanSynopsis, bookRow, SeriesSet, summarize, arabic } from './lib/catalog.mjs';

const KEY = 'tmcx';
const PUBLISHER = 'Tomorrow Comix';
const BASE = 'http://tmcomix.com/tmcxcart';
const kit = createKit({ key: KEY, publisher: PUBLISHER, minIntervalMs: 3500 });
const { warn } = kit;

const PARENTS = { 2: 'JP manga', 23: 'TH manga', 32: 'Book' };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

const catUrl = (id, page = 1) => `${BASE}/cart.php?target=category&category_id=${id}${page > 1 ? `&pageId=${page}` : ''}`;
const productUrl = (id) => `${BASE}/cart.php?target=product&product_id=${id}`;

function parseCategory(html) {
  const desc = html.match(/<div class="category-description">([\s\S]*?)<\/div>/);
  const products = new Map();
  for (const m of html.matchAll(/class="fn url" href="cart\.php\?target=product&amp;product_id=(\d+)">([^<]*)<\/a>/g)) {
    products.set(Number(m[1]), clean(decodeEntities(m[2])));
  }
  const count = html.match(/class="records-count">(\d+)</);
  const pages = [...html.matchAll(/pageId=(\d+)/g)].map((m) => Number(m[1]));
  return {
    description: desc ? htmlToText(desc[1]) || null : null,
    products,
    count: count ? Number(count[1]) : products.size,
    maxPage: pages.length ? Math.max(...pages) : 1,
  };
}

function parseProduct(id, html) {
  if (!html.includes(`product-info-${id}`)) return null;
  const title = clean(decodeEntities(html.match(/<h1 class="fn title">([\s\S]*?)<\/h1>/)?.[1] ?? ''));
  if (!title) return null;
  const brief = html.match(/data-property="briefDescription"[^>]*>([\s\S]*?)<\/div>/);
  const briefText = brief ? htmlToText(brief[1]) : '';
  const full = html.match(/data-property="description"[^>]*>([\s\S]*?)<\/div>\s*(?:<\/div>|\n)/);
  const fullText = full ? htmlToText(full[1]) : '';
  const isbn = briefText.match(/ISBN\s*[:：]?\s*([\dXx\- ]{10,17})/i)?.[1] ?? null;
  const printed = briefText.match(/พิมพ์ครั้งแรกในประเทศไทยเมื่อ\s*[:：]?\s*([A-Za-z]{3})?[a-z]*\.?\s*(\d{4})/);
  const ga = html.match(/data-ga-ec-action="([^"]*)"/);
  let gaData = null;
  try {
    gaData = ga ? JSON.parse(decodeEntities(ga[1])).data : null;
  } catch {
    gaData = null;
  }
  const og = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1] ?? null;
  const ogW = Number(html.match(/<meta property="og:image:width" content="(\d+)"/)?.[1]) || null;
  const ogH = Number(html.match(/<meta property="og:image:height" content="(\d+)"/)?.[1]) || null;
  return {
    id,
    title,
    isbnRaw: isbn ? isbn.trim() : null,
    month: printed?.[1] ? MONTHS[printed[1].toLowerCase()] ?? null : null,
    year: printed ? Number(printed[2]) : null,
    price: gaData?.price != null ? Number(gaData.price) : Number(html.match(/class="price product-price">\s*฿([\d,.]+)/)?.[1]?.replace(/,/g, '')) || null,
    category: gaData?.category ? clean(decodeEntities(gaData.category)) : null,
    brief: briefText,
    description: fullText || null,
    image: og ? decodeEntities(og) : null,
    imageSize: ogW && ogH ? { width: ogW, height: ogH } : null,
  };
}

/** "Amon 02" -> 2, "Record of Mobile Suit Wars 02" -> 2; null without a trailing number. */
function volumeOf(title, seriesTitle) {
  const t = arabic(title);
  const rest = t.toLowerCase().startsWith(seriesTitle.toLowerCase()) ? t.slice(seriesTitle.length) : t;
  const m = rest.match(/(?:^|\s|#|vol\.?\s*|เล่ม\s*)(\d{1,3})(?:\s*(?:\(|$|จบ|end))/i) ?? t.match(/\s(\d{1,3})$/);
  return m ? Number(m[1]) : null;
}

async function main() {
  const started = Date.now();
  console.log(`Mode: ${kit.OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${kit.MAX !== Infinity ? `, max ${kit.MAX}` : ''}`);
  kit.status({ doing: 'Reading categories', series: null, done: 0, total: 0 }, true);

  // 1. Category menu from the home page.
  const home = await kit.getText(`${BASE}/`);
  if (!home) throw new Error('home page not readable');
  const cats = new Map();
  for (const m of home.matchAll(/href="cart\.php\?target=category&amp;category_id=(\d+)"\s+class="leaf">([^<]*)</g)) {
    cats.set(Number(m[1]), clean(decodeEntities(m[2])));
  }
  // Parent of each leaf: its position under JP manga / TH manga in the menu (by order of appearance).
  const parentOf = new Map();
  let current = null;
  for (const m of home.matchAll(/href="cart\.php\?target=category&amp;category_id=(\d+)"\s+(?:class="leaf"|>)/g)) {
    const id = Number(m[1]);
    if (PARENTS[id] && !cats.has(id)) current = id;
    else if (cats.has(id) && !parentOf.has(id)) parentOf.set(id, PARENTS[id] ? id : current);
  }
  console.log(`Categories: ${cats.size}`);

  // 2. Category pages (+ further pages when the list is longer than one page).
  const seriesInfo = new Map(); // catId -> { title, description, products: Map(id -> name) }
  const productIds = [];
  for (const [id, name] of cats) {
    kit.status({ doing: 'Reading categories', series: name });
    const html = await kit.getText(catUrl(id));
    if (!html) {
      warn(`category ${id} ${name}: page not readable`);
      continue;
    }
    const c = parseCategory(html);
    for (let page = 2; page <= c.maxPage && c.products.size < c.count; page++) {
      const more = await kit.getText(catUrl(id, page));
      if (!more) break;
      for (const [pid, pname] of parseCategory(more).products) c.products.set(pid, pname);
    }
    if (c.products.size < c.count) warn(`category ${id} ${name}: ${c.count} products announced, ${c.products.size} found`);
    if (!c.products.size) warn(`category ${id} ${name}: no products listed in the shop; series not in the data`);
    seriesInfo.set(id, { title: name, description: c.description, products: c.products });
    for (const pid of c.products.keys()) if (!productIds.some((x) => x.pid === pid)) productIds.push({ pid, catId: id });
  }

  // 3. Product pages.
  const total = Math.min(productIds.length, kit.MAX);
  const products = [];
  let done = 0;
  for (const { pid, catId } of productIds) {
    if (products.length >= kit.MAX) break;
    kit.status({ doing: 'Reading product pages', series: seriesInfo.get(catId)?.title ?? null, done, total });
    const html = await kit.getText(productUrl(pid));
    done++;
    if (!html) {
      if (!kit.OFFLINE) warn(`product ${pid}: page not readable`);
      continue;
    }
    const p = parseProduct(pid, html);
    if (!p) {
      warn(`product ${pid}: no product data on the page`);
      continue;
    }
    p.catId = catId;
    products.push(p);
  }
  kit.status({ doing: 'Building series', series: null, done, total }, true);

  // 4. Series and books.
  const series = new SeriesSet(KEY);
  let isbn10 = 0;
  let yearOnly = 0;
  const smallCovers = [];
  for (const p of products) {
    const info = seriesInfo.get(p.catId);
    const parent = PARENTS[parentOf.get(p.catId)] ?? null;
    const type = parent === 'Book' || /artworks?|art ?book/i.test(p.title) ? 'artbook' : 'manga';
    // "Book" is a shelf, not a series: each book there is its own series.
    const seriesTitle = parent === 'Book' ? p.title : info.title;
    const volume = type === 'artbook' ? null : volumeOf(p.title, seriesTitle);
    if (volume == null && type !== 'artbook') warn(`tmcx:${p.id} ${p.title}: no volume number in the title`);

    let isbn = null;
    if (p.isbnRaw) {
      isbn = isbn13(p.isbnRaw);
      if (!isbn) warn(`tmcx:${p.id} ${p.title}: ISBN "${p.isbnRaw}" has a bad check digit; isbn left null`);
      else if (p.isbnRaw.replace(/[^\dX]/gi, '').length === 10) isbn10++;
    }
    let date = null;
    if (p.year && p.month) date = `${p.year}-${String(p.month).padStart(2, '0')}-01`;
    else if (p.year) yearOnly++;

    // The page states the image size (og:image:width/height); a thumbnail under 300 px is not fetched.
    let cover = { url: null };
    if (p.image && p.imageSize && p.imageSize.width < 300) {
      smallCovers.push(`tmcx:${p.id}`);
    } else {
      cover = await pickCover(kit, p.image ? [p.image] : [], { label: `tmcx:${p.id} ${p.title}` });
    }
    const book = bookRow({
      ref: `${KEY}:${p.id}${volume != null ? `:${volume}` : ''}`,
      title: p.title,
      volume_number: volume,
      item_type: type,
      cover_url: cover.url,
      synopsis: cleanSynopsis(p.description, { title: p.title }),
      price: p.price,
      isbn,
      product_url: productUrl(p.id),
      publication_date: date,
    });
    const s = series.get(seriesTitle, type);
    s.books.push(book);
    s._description = parent === 'Book' ? null : info.description;
    s._market = parent;
  }
  // The series description (category page) is the first listed volume's synopsis when it has none.
  let seriesSyn = 0;
  for (const s of series.list()) {
    const syn = cleanSynopsis(s._description, { title: s.title });
    const first = [...s.books].sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9))[0];
    if (syn && first && !first.synopsis) {
      first.synopsis = syn;
      seriesSyn++;
    }
    s.source_labels = [s._market].filter(Boolean);
  }
  warn(`catalog is what the shop lists today: ${productIds.length} products in ${[...seriesInfo.values()].filter((x) => x.products.size).length} of ${cats.size} categories; products not on sale answer 403, so ids are not scanned (series with an empty category are left out)`);
  if (smallCovers.length) warn(`${smallCovers.length} books: the only image is a thumbnail under 300 px (125 px wide); cover_url left null (${smallCovers.join(', ')})`);
  if (isbn10) warn(`${isbn10} ISBN-10 values converted to ISBN-13 (978 prefix, recomputed check digit)`);
  if (yearOnly) warn(`${yearOnly} books give only a year of first Thai printing; publication_date left null for them`);
  warn('publication_date = first Thai printing month, stored as the 1st of that month');
  if (seriesSyn) warn(`${seriesSyn} series descriptions (category pages) stored as the first volume's synopsis`);

  const out = series.finish();
  const result = {
    publisher: PUBLISHER,
    key: KEY,
    source: `${BASE}/`,
    generated_at: new Date().toISOString(),
    summary: summarize(out, { categories: cats.size, products_listed: productIds.length, products_read: products.length }),
    warnings: kit.warnings,
    series: out,
  };
  await kit.writeOutput(result);
  const sm = result.summary;
  console.log(`series ${sm.series}, books ${sm.books}, covers ${sm.with_cover}, synopsis ${sm.with_synopsis}, isbn ${sm.with_isbn}, dates ${sm.with_date}, warnings ${kit.warnings.length}`);
  const blocked = kit.blockedHosts();
  if (blocked.length) console.log(`BLOCKED: ${blocked.join('; ')}`);
  console.log(`Runtime ${((Date.now() - started) / 1000).toFixed(0)}s`);
  kit.status({ doing: 'Checking output', series: null, done, total }, true);
  kit.finish('running');
}

main().catch((err) => {
  console.error(err);
  kit.status({ doing: 'Scraper error' }, true);
  kit.finish('running');
  process.exit(1);
});
