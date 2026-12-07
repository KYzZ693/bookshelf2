#!/usr/bin/env node
// SALMON BOOKS / แซลมอนบุ๊กส์ (salmonbooks.net, WordPress + WooCommerce) catalog scraper: comics only.
//
// Usage:
//   node scripts/scrapers/salmonbooks.mjs                          crawl (cached), write scripts/data/salmonbooks.json
//   node scripts/scrapers/salmonbooks.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/salmonbooks.mjs --max 20                 stop after 20 products
//   node scripts/scrapers/salmonbooks.mjs --status opus-collect-c  write the agent progress file while running
//
// Scope: Salmon publishes mostly essays and non-fiction. Only its comic lines are in scope, i.e. the
// products in the "book_categories" Comic (41), Comic Essay (40), Comic Parody (39) and Graphic Novel (36).
//
// Source (public, no key; robots.txt disallows only wc-logs / uploads internals, add-to-cart and wp-admin,
// no Crawl-delay; we keep 1 request per 3.5 s):
//   - WP REST  /wp-json/wp/v2/product?book_categories=41,40,39,36   the list (title, tags, categories)
//   - Store API /wp-json/wc/store/v1/products/<id>                  description, SKU (= ISBN), list price, images
// The product pages themselves only show a "store launching soon" shell, so they are not read.
import { createKit, clean, htmlToText, decodeEntities, normKey, isbn13 } from './lib/kit.mjs';
import { findVolume, pickCover, cleanSynopsis, bookRow, SeriesSet, summarize, arabic, genresFrom, isFlatCoverShape } from './lib/catalog.mjs';

const KEY = 'salmonbooks';
const PUBLISHER = 'SALMON BOOKS';
const SOURCE = 'https://salmonbooks.net';
const COMIC_CATEGORIES = [41, 40, 39, 36];
const kit = createKit({ key: KEY, publisher: PUBLISHER, minIntervalMs: 3500 });
const { warn } = kit;

// Book tags ("love", "ghost", "Humour" ... mixed with author names, places and shop labels) are kept as the
// series' source_labels; only tags that name a catalog genre are sent as genres (see genresFrom).

// Series decided by hand (product slug -> { series, volume }); each was read on the product.
// JUICE (by Art Jeeno): JUICE #1, then JUICE: YOUNG BLOOD (its cover reads "Juice 2") and JUICE: ARRIVALS.
const SERIES_FIX = {
  'juice-1': { series: 'JUICE', volume: 1 },
  'juice-young-blood': { series: 'JUICE', volume: 2 },
  'juice-arrivals': { series: 'JUICE', volume: 3 },
};

function parseTitle(title) {
  const t = arabic(title);
  const vol = findVolume(t);
  let stem = vol ? t.slice(0, vol.index) : t;
  let volume = vol ? vol.volume : null;
  // "กลับหลังหัน ๒": a bare trailing number after a Thai title is the volume.
  if (!vol) {
    const m = t.match(/^(.*[^\d\s])\s+(\d{1,2})$/);
    if (m && /[฀-๿]/.test(m[1])) {
      stem = m[1];
      volume = Number(m[2]);
    }
  }
  stem = stem.replace(/[\s\-–:|/#,]+$/g, '').trim();
  return { stem: stem || title, volume };
}

async function main() {
  const started = Date.now();
  console.log(`Mode: ${kit.OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${kit.MAX !== Infinity ? `, max ${kit.MAX}` : ''}`);
  kit.status({ doing: 'Reading product list', series: null, done: 0, total: 0 }, true);

  // 1. List (WP REST), all pages.
  const items = [];
  for (let page = 1; page < 20; page++) {
    const rows = await kit.getJson(`${SOURCE}/wp-json/wp/v2/product?book_categories=${COMIC_CATEGORIES.join(',')}&per_page=100&page=${page}&orderby=id&order=asc`);
    if (!Array.isArray(rows) || !rows.length) break;
    items.push(...rows);
    if (rows.length < 100) break;
  }
  if (!items.length) throw new Error('product list not readable');
  const catRows = (await kit.getJson(`${SOURCE}/wp-json/wp/v2/book_categories?per_page=100`)) ?? [];
  const catName = new Map(catRows.map((c) => [c.id, decodeEntities(c.name)]));
  const tagIds = [...new Set(items.flatMap((p) => p.book_tags ?? []))].sort((a, b) => a - b);
  const tagRows = tagIds.length ? ((await kit.getJson(`${SOURCE}/wp-json/wp/v2/book_tags?per_page=100&include=${tagIds.join(',')}`)) ?? []) : [];
  const tagName = new Map(tagRows.map((t) => [t.id, decodeEntities(t.name)]));
  console.log(`Comic products: ${items.length}`);

  // 2. Store API per product.
  const total = Math.min(items.length, kit.MAX);
  const series = new SeriesSet(KEY);
  let done = 0;
  for (const it of items) {
    if (done >= kit.MAX) break;
    kit.status({ doing: 'Reading product pages', done, total });
    const title = clean(decodeEntities(it.title?.rendered ?? ''));
    const sp = await kit.getJson(`${SOURCE}/wp-json/wc/store/v1/products/${it.id}`);
    done++;
    if (!sp) {
      if (!kit.OFFLINE) warn(`product ${it.id} (${title}): store data not readable`);
      continue;
    }
    kit.status({ series: title, done, total });

    const fix = SERIES_FIX[it.slug];
    const t = fix ? { stem: fix.series, volume: fix.volume } : parseTitle(title);
    const cats = (it.book_categories ?? []).map((c) => catName.get(c)).filter(Boolean);
    const tags = (it.book_tags ?? []).map((c) => tagName.get(c)).filter(Boolean);
    const genres = genresFrom(tags);

    const images = (sp.images ?? []).map((im) => im.src).filter(Boolean);
    // The cover is the image whose file name says COVER when there is one; else the gallery order.
    images.sort((a, b) => (/cover/i.test(b) ? 1 : 0) - (/cover/i.test(a) ? 1 : 0));
    // Salmon's comics come in many trims (17.9 x 15.4 cm is nearly square): an image whose shape matches the
    // book's own dimensions (Store API, +-8 %), or a file named COVER that is not landscape, is the flat cover.
    const dims = sp.dimensions ?? {};
    const bookRatio = Number(dims.length) > 0 && Number(dims.width) > 0 ? Math.max(dims.length, dims.width) / Math.min(dims.length, dims.width) : null;
    const shapeOk = (size, url) => {
      const r = size.height / size.width;
      if (isFlatCoverShape(size)) return true;
      if (bookRatio && Math.abs(r - bookRatio) / bookRatio <= 0.08) return true;
      return /cover/i.test(url.split('/').pop()) && r >= 1.0 && r <= 1.9;
    };
    const cover = await pickCover(kit, images, { label: `${KEY}:${it.id} ${title}`, shapeOk });

    const minor = sp.prices?.currency_minor_unit ?? 2;
    const listPrice = Number(sp.prices?.regular_price || sp.prices?.price || 0) / 10 ** minor || null;
    const isbn = isbn13(sp.sku);
    if (sp.sku && !isbn) warn(`${KEY}:${it.id} ${title}: SKU "${sp.sku}" is not an ISBN; isbn left null`);
    const synopsis = cleanSynopsis(htmlToText(sp.description || sp.short_description || it.content?.rendered || ''), { title });

    const book = bookRow({
      ref: `${KEY}:${it.id}${t.volume != null ? `:${t.volume}` : ''}`,
      title,
      volume_number: t.volume,
      item_type: 'manga',
      edition_notes: fix?.note ?? null,
      cover_url: cover.url,
      synopsis,
      price: listPrice,
      currency: sp.prices?.currency_code || 'THB',
      isbn,
      product_url: it.link || sp.permalink,
    });
    const s = series.get(t.stem, 'manga');
    s.books.push(book);
    for (const g of genres) if (!s.genres.includes(g)) s.genres.push(g);
    s._labels = [...new Set([...(s._labels ?? []), ...cats, ...tags])];
  }

  // A one-shot whose title is the series stem, in a series that also has volume 2+: it is volume 1.
  for (const s of series.list()) {
    const numbered = s.books.filter((b) => b.volume_number != null);
    if (!numbered.length) continue;
    for (const b of s.books) {
      if (b.volume_number == null && !b.edition_notes && normKey(b.title) === normKey(s.title) && !numbered.some((x) => x.volume_number === 1)) {
        b.volume_number = 1;
        b.ref = `${b.ref}:1`;
        warn(`${b.ref} ${b.title}: no number in the title but the series has volume ${numbered[0].volume_number}; set to volume 1`);
      }
    }
  }
  for (const s of series.list()) {
    s.source_labels = s._labels ?? [];
  }

  const out = series.finish();
  const padded = out.flatMap((s) => s.books).filter((b) => /MNM/i.test(b.cover_url ?? '')).map((b) => b.ref);
  if (padded.length) warn(`${padded.length} covers are the flat cover on a white 3:4 canvas ("MNM" files; trim the margin when rehosting): ${padded.join(', ')}`);
  warn('authors not collected: the source has no structured credits (descriptions name them in free text only)');
  warn('publication_date not collected: the shop gives only the date the product was posted (bulk upload 2019 for most)');
  const result = {
    publisher: PUBLISHER,
    key: KEY,
    source: SOURCE,
    generated_at: new Date().toISOString(),
    summary: summarize(out, { products_listed: items.length, products_read: done }),
    warnings: kit.warnings,
    series: out,
  };
  await kit.writeOutput(result);
  const sm = result.summary;
  console.log(`series ${sm.series}, books ${sm.books}, covers ${sm.with_cover}, synopsis ${sm.with_synopsis}, isbn ${sm.with_isbn}, warnings ${kit.warnings.length}`);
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
