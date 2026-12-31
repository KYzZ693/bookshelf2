// Archived Naiin pages (Wayback Machine) for the opus-find-rest builders.
//
// Why archived: Naiin's live publisher pages answer 302 -> home page to a crawler without a browser
// session (not worked around), Naiin search is banned for us, and storage.naiin.com answers 403 to its
// robots.txt (so no Naiin image is fetched). The Internet Archive keeps copies of Naiin publisher
// pages (/publisher/<id>, allowed by naiin.com robots.txt) and product pages (/product/detail/<id>).
// web.archive.org has no robots.txt (404); we read it at one request per 5 s.
//   captures  https://web.archive.org/cdx/search/cdx?url=<url>&output=json
//   raw copy  https://web.archive.org/web/<timestamp>id_/<url>
import { decodeEntities, clean, isbn13 } from './kit.mjs';

export const WB = 'https://web.archive.org';

/** Captures [{ timestamp, original, status, digest, length }] of a URL (prefix=true: url* ). */
export async function captures(kit, url, { prefix = false, limit = 200 } = {}) {
  const q = `${WB}/cdx/search/cdx?url=${encodeURIComponent(url)}${prefix ? '*' : ''}&output=json&limit=${limit}`;
  const rows = await kit.getJson(q);
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const [head, ...rest] = rows;
  const idx = Object.fromEntries(head.map((h, i) => [h, i]));
  return rest.map((r) => ({ timestamp: r[idx.timestamp], original: r[idx.original], status: r[idx.statuscode], digest: r[idx.digest], length: Number(r[idx.length]) || 0, urlkey: r[idx.urlkey] }));
}

export const rawUrl = (c) => `${WB}/web/${c.timestamp}id_/${c.original}`;

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`${name}="([^"]*)"`));
  return m ? clean(decodeEntities(m[1])) : null;
};

/** Product cards of a Naiin listing page: [{ id, name, price, pub, cat, cover, writer }]. */
export function parseListing(html) {
  const out = [];
  const parts = String(html).split(/<div class="productitem\b/).slice(1);
  for (const p of parts) {
    const tag = '<div class="productitem' + p.slice(0, p.indexOf('>') + 1);
    const id = attr(tag, 'data-id');
    if (!id) continue;
    const img = p.match(/<img[^>]*src="(https:\/\/storage\.naiin\.com[^"]+)"/);
    const writer = p.match(/href="[^"]*\/writer\/\d+"[^>]*>\s*([^<]+?)\s*</);
    out.push({
      id,
      name: attr(tag, 'data-name'),
      price: Number(attr(tag, 'data-price')) || null,
      pub: attr(tag, 'data-pub'),
      cat: attr(tag, 'data-cat'),
      cover: img ? decodeEntities(img[1]).replace(/\?imgname=.*$/, '') : null,
      writer: writer ? clean(decodeEntities(writer[1])) : null,
    });
  }
  const total = String(html).match(/แสดง\s*\d+\s*ถึง\s*\d+\s*จาก\s*(\d+)\s*รายการ/);
  return { items: out, total: total ? Number(total[1]) : null };
}

function textOf(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '\n'),
  )
    .split('\n')
    .map((l) => l.replace(/[\s ]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** Fields of an archived Naiin product page. */
export function parseProduct(html) {
  const s = String(html);
  const meta = (p) => {
    const m = s.match(new RegExp(`<meta property="${p}" content="([^"]*)"`));
    return m ? decodeEntities(m[1]) : null;
  };
  const title = clean((meta('og:title') ?? '').replace(/\s*(?:Books|E-?Books?)?\s*\|\s*ร้านหนังสือนายอินทร์.*$/i, ''));
  const t = textOf(s);
  const isbnM = t.match(/(?:บาร์โค้ด|ISBN)\s*:?\s*\n?\s*((?:97[89])[\d-]{10,14})/);
  const pagesM = t.match(/จำนวนหน้า\s*:?\s*\n?\s*(\d+)\s*หน้า/);
  let synopsis = null;
  const dm = t.match(/รายละเอียด\s*:[^\n]*\n([\s\S]*?)(?:\nรีวิว(?:\n|$)|\nเขียนรีวิว|\nสินค้าที่เกี่ยวข้อง|\nTags:|\nส่วนลด:|\nโปรโมชั่น:|$)/);
  if (dm) synopsis = dm[1].trim();
  if (!synopsis || synopsis.length > 6000) synopsis = clean((meta('og:description') ?? '').replace(/\s*ผู้เขียน .*$/, '')) || null;
  // Labelled rows of the detail block: "ผู้เขียน: <a>..</a>", "ผู้แปล: ...", "สำนักพิมพ์: ...".
  const row = (label, kind) => {
    const m = s.match(new RegExp(`${label}\\s*:?\\s*((?:\\s*<a[^>]*href="[^"]*/${kind}/\\d+"[^>]*>[^<]*</a>\\s*,?)+)`));
    if (!m) return [];
    return [...m[1].matchAll(new RegExp(`href="[^"]*/${kind}/(\\d+)"[^>]*>\\s*([^<]+?)\\s*<`, 'g'))].map((x) => ({ id: x[1], name: clean(decodeEntities(x[2])) }));
  };
  const pub = row('สำนักพิมพ์', 'publisher')[0] ?? null;
  const ogDesc = meta('og:description') ?? '';
  return {
    title,
    isbn: isbnM ? isbn13(isbnM[1]) : null,
    pages: pagesM ? Number(pagesM[1]) : null,
    price: Number(meta('og:product:price:amount')) || null,
    cover: (meta('og:image') ?? '').replace(/\?imgname=.*$/, '') || null,
    synopsis,
    writers: row('ผู้เขียน', 'writer').map((x) => x.name),
    translators: row('ผู้แปล', 'translator').map((x) => x.name).concat(row('ผู้แปล', 'writer').map((x) => x.name)),
    publisher_id: pub?.id ?? null,
    publisher: pub?.name ?? (clean(ogDesc.match(/สำนักพิมพ์\s+(.+?)\s*$/)?.[1]) || null),
  };
}

/**
 * Every product ever listed on an archived Naiin publisher page (all captured pages / sort orders),
 * newest capture first per URL; at most maxPerUrl distinct captures per URL.
 * Returns { items: Map(id -> card), pages: [capture urls read] }.
 */
export async function publisherProducts(kit, publisherId, { maxPerUrl = 4 } = {}) {
  const caps = (await captures(kit, `naiin.com/publisher/${publisherId}`, { prefix: true })).filter((c) => c.status === '200');
  const byUrl = new Map();
  for (const c of caps) {
    if (!byUrl.has(c.urlkey)) byUrl.set(c.urlkey, []);
    byUrl.get(c.urlkey).push(c);
  }
  const items = new Map();
  const pages = [];
  for (const list of byUrl.values()) {
    const seenDigest = new Set();
    const picked = list
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .filter((c) => !seenDigest.has(c.digest) && seenDigest.add(c.digest))
      .slice(0, maxPerUrl);
    for (const c of picked) {
      const html = await kit.getText(rawUrl(c));
      if (!html) continue;
      pages.push(rawUrl(c));
      for (const it of parseListing(html).items) if (!items.has(it.id)) items.set(it.id, { ...it, seen_at: c.timestamp });
    }
  }
  return { items, pages };
}

/** Latest archived copy of a product page, parsed; null when never archived. */
export async function productDetail(kit, productId) {
  const caps = (await captures(kit, `https://www.naiin.com/product/detail/${productId}`)).filter((c) => c.status === '200');
  if (!caps.length) return null;
  caps.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  for (const c of caps.slice(0, 2)) {
    const html = await kit.getText(rawUrl(c));
    if (!html) continue;
    const p = parseProduct(html);
    if (p.title) return { ...p, archived: rawUrl(c), timestamp: c.timestamp };
  }
  return null;
}
