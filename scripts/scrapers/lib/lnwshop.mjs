// LnwShop v2 helpers shared by scripts/scrapers/palo.mjs and scripts/scrapers/punica.mjs.
//
// Catalog: <origin>/sitemap.xml is an index of category sitemaps. category/sitemap.xml lists the root
// categories; category/<id>/sitemap.xml lists that category's sub-categories and its own products.
// Product page: the shop embeds the product as JSON ("var payload = {"pdata": {...}}") with name, price,
// raw image URLs, barcode, category path and tags; the long description is the "รายละเอียดสินค้า" row.
import { decodeEntities, htmlToText, clean } from './kit.mjs';

const locs = (xml) => [...String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeEntities(m[1]));

/** Category id and decoded path segments of a /category/<id>/<a>/<b> URL. */
function categoryOfUrl(u) {
  const m = u.match(/\/category\/(\d+)(?:\/([^?#]*))?/);
  if (!m) return null;
  let segs = [];
  try {
    segs = (m[2] ?? '').split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  } catch {
    segs = (m[2] ?? '').split('/').filter(Boolean);
  }
  return { id: Number(m[1]), segs };
}

/**
 * Reads the sitemap tree. `wantRoot(rootSlug, rootId)` decides which root categories are walked.
 * Returns { categories: Map(id -> { id, segs, parent }), products: Map(productId -> { id, url, categories:Set }) }.
 */
export async function discover(kit, origin, { wantRoot = () => true } = {}) {
  const categories = new Map();
  const products = new Map();
  const index = await kit.getText(`${origin}/sitemap.xml`);
  if (!index) throw new Error(`no sitemap at ${origin}/sitemap.xml`);
  const rootsXml = await kit.getText(`${origin}/category/sitemap.xml`);
  const queue = [];
  for (const u of locs(rootsXml ?? '')) {
    const c = categoryOfUrl(u);
    if (!c) continue;
    categories.set(c.id, { ...c, parent: null });
    if (wantRoot(c.segs[0] ?? '', c.id)) queue.push(c.id);
  }
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    kit.status({ doing: 'Reading category sitemaps', series: categories.get(id)?.segs.at(-1) ?? null });
    const xml = await kit.getText(`${origin}/category/${id}/sitemap.xml`);
    if (!xml) {
      kit.warn(`category ${id}: sitemap not readable`);
      continue;
    }
    for (const u of locs(xml)) {
      const c = categoryOfUrl(u);
      if (c) {
        if (!categories.has(c.id)) categories.set(c.id, { ...c, parent: id });
        queue.push(c.id);
        continue;
      }
      const p = u.match(/\/product\/(\d+)(?:\/|$)/);
      if (p) {
        const pid = Number(p[1]);
        if (!products.has(pid)) products.set(pid, { id: pid, url: u, categories: new Set() });
        products.get(pid).categories.add(id);
      }
    }
  }
  return { categories, products };
}

/** Parses an LnwShop product page. Returns null when the page has no product payload. */
export function parseProduct(html) {
  const m = html.match(/var payload = (\{"pdata":[\s\S]*?\});\s*\n/);
  if (!m) return null;
  let pdata;
  try {
    pdata = JSON.parse(m[1]).pdata;
  } catch {
    return null;
  }
  if (!pdata || !pdata.id) return null;
  // Long description: the "รายละเอียดสินค้า" row of the product table (not the "ไฮไลท์" short description).
  let description = null;
  const d = html.search(/<td class="headTD">\s*รายละเอียดสินค้า\s*<\/td>/);
  if (d >= 0) {
    let slice = html.slice(d, d + 60000);
    slice = slice.replace(/^<td class="headTD">[\s\S]*?<\/td>/, '');
    const end = slice.search(/<tr class="(?:conditionTR|tagTR|detailTR|descTR)"|<\/table>/);
    if (end >= 0) slice = slice.slice(0, end);
    description = htmlToText(slice) || null;
  }
  // Breadcrumb names (ld+json) as a fallback for the category path.
  const crumbs = [];
  for (const c of html.matchAll(/"@type":\s*"ListItem"[\s\S]*?"name":\s*"([^"]*)"/g)) crumbs.push(decodeEntities(c[1]));
  const cat = pdata.category ?? null;
  return {
    id: Number(pdata.id),
    name: clean(decodeEntities(pdata.name ?? pdata.title ?? '')),
    price: typeof pdata.price === 'number' ? pdata.price : Number(pdata.price) || null,
    priceOld: pdata.price_old != null ? Number(pdata.price_old) || null : null,
    shortDescription: pdata.short_description ? String(pdata.short_description).replace(/\r\n?/g, '\n').trim() || null : null,
    description,
    images: Array.isArray(pdata.images) && pdata.images.length ? pdata.images : pdata.image ? [pdata.image] : [],
    barcode: pdata.barcode ?? pdata.code ?? null,
    publisher: pdata.publisher ?? null,
    author: pdata.author ?? null,
    attrs: Array.isArray(pdata.attrs) ? pdata.attrs.filter((a) => a && a.value != null && a.value !== '') : [],
    category: cat ? { id: Number(cat.id), name: clean(decodeEntities(cat.name ?? '')), path: clean(decodeEntities(cat.itemprop_content ?? '')) } : null,
    crumbs,
    tags: pdata.tags && typeof pdata.tags === 'object' ? Object.values(pdata.tags).map((t) => clean(decodeEntities(String(t)))).filter(Boolean) : [],
    created: pdata.created_time ?? null,
    preorder: Boolean(pdata.preorder_flag) || Boolean(pdata.status?.preorder),
    sell: pdata.status?.sell ?? pdata.display_sell ?? null,
    hasSub: Boolean(pdata.has_sub),
    url: pdata.full_url ? decodeEntities(pdata.full_url) : null,
  };
}
