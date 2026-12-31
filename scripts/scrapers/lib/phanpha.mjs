// Archived Phanpha (phanpha.com, Drupal/Ubercart comic shop) pages for the opus-find-rest builders.
//
// Why archived: the live publisher pages of the small, inactive labels list no items any more, and the
// live search (/psearch) is disallowed by robots.txt. The Internet Archive keeps copies of the publisher
// pages (/cartoon/<publisher>, ?page=N) and of their RSS feeds (/cartoon/<publisher>/all/feed, the 15
// newest items with the full product body: Japanese / romaji title, ISBN, author, licensor, synopsis,
// genres, date added). web.archive.org has no robots.txt (404); we read it at one request per 5 s.
// Phanpha's own robots.txt allows /cartoon/ and /item/ (Crawl-delay honoured by lib/rest.mjs).
import { decodeEntities, clean, htmlToText, isbn13 } from './kit.mjs';
import { captures, rawUrl } from './naiinarchive.mjs';

export const PHANPHA = 'https://www.phanpha.com';

const decodePath = (u) => {
  try {
    return decodeURI(u);
  } catch {
    return u;
  }
};
/** Canonical absolute item URL (https, www, decoded path). */
export function itemUrl(href) {
  const m = String(href).trim().match(/\/item\/([^"#?\s]+)/);
  return m ? `${PHANPHA}/item/${decodePath(m[1])}` : null;
}
const isbnOfImage = (src) => {
  // only Thai ISBNs (978-616 / 978-974): a Japanese ISBN in an image name is the original edition's
  const m = String(src ?? '').match(/\/(978(?:616|974)\d{7})(?:[-_.][^/]*)?\.(?:jpe?g|png|gif)$/i);
  return m ? isbn13(m[1]) : null;
};
// Body ISBN vs the cover file's name: both kinds of copy error were seen (เจ้าสาวมังกรขาว 1's text carried
// พิธีอัญเชิญเทพอาถรรพ์ 1's ISBN; Hyouka 1's cover file was named after Hyouka 2). The file name is the
// default; collectPhanpha switches to the other one when the chosen ISBN belongs to another item.
const pickIsbn = (bodyIsbn, imageIsbn) => ({
  isbn: imageIsbn ?? bodyIsbn ?? null,
  isbn_conflict: bodyIsbn && imageIsbn && bodyIsbn !== imageIsbn ? { body: bodyIsbn, image: imageIsbn } : null,
});
const price = (s) => {
  const m = String(s ?? '').match(/([\d,]+(?:\.\d+)?)\s*บาท/);
  return m ? Number(m[1].replace(/,/g, '')) || null : null;
};

/** Product body (<div class="product-body">) -> { alt_titles, isbn, author_line, licensor, synopsis }. */
export function parseBody(html) {
  const text = htmlToText(html);
  const lines = text.split('\n').map((l) => clean(l)).filter(Boolean);
  const out = { alt_titles: [], isbn: null, author_line: null, licensor: null, synopsis: null };
  let i = 0;
  // Only these fields end a leading block of alt titles. "สำนักพิมพ์ :", "อื่นๆ :" and the like are dropped
  // wherever they stand (below) but do not mark the lines above them as titles: some bodies put the
  // synopsis first and those shop fields after it.
  const isField = (l) => /^(ISBN|Barcode|บาร์โค้ด|โดย|ผู้เขียน|ผู้แต่ง|เรื่อง|ภาพ|ลิขสิทธิ์|แปล|ผู้แปล|จำนวนหน้า|ขนาด)\s*:?/i.test(l);
  // leading lines before the first field: Japanese / romaji / English titles
  while (i < lines.length && !isField(lines[i]) && out.alt_titles.length < 6 && lines[i].length < 120) out.alt_titles.push(lines[i++]);
  if (i >= lines.length || !isField(lines[i])) {
    // no field block: the leading lines were the synopsis after all
    i = 0;
    out.alt_titles = [];
  }
  const syn = [];
  for (; i < lines.length; i++) {
    const l = lines[i];
    let m;
    if ((m = l.match(/^(?:ISBN|Barcode|บาร์โค้ด)\s*:?\s*([\d-]{10,17})/i))) out.isbn = isbn13(m[1].replace(/-/g, ''));
    else if ((m = l.match(/^(?:โดย|ผู้เขียน|ผู้แต่ง)\s*:?\s*(.+)$/))) out.author_line = clean(m[1].replace(/^:\s*/, ''));
    else if ((m = l.match(/^ลิขสิทธิ์\s*:?\s*(.+)$/))) out.licensor = clean(m[1].replace(/^:\s*/, ''));
    else if ((m = l.match(/^(?:เรื่อง|ภาพ|แปล|ผู้แปล)\s*:\s*(.+)$/))) out.author_line = clean(`${out.author_line ? out.author_line + ' / ' : ''}${l}`);
    else if ((m = l.match(/^เรียบเรียง\s*:\s*(.+)$/))) out.author_line = clean(`${out.author_line ? out.author_line + ' / ' : ''}แปล: ${m[1]}`);
    else if ((m = l.match(/^(?:เขียนบท|Story)\s*:\s*(.+)$/i))) out.author_line = clean(`${out.author_line ? out.author_line + ' / ' : ''}เรื่อง: ${m[1]}`);
    else if ((m = l.match(/^(?:Illust(?:ration|rator)?|Art)\s*:\s*(.+)$/i))) out.author_line = clean(`${out.author_line ? out.author_line + ' / ' : ''}ภาพ: ${m[1]}`);
    // publisher spec / sale lines (Dango Manga's "🍡ขนาดเล่ม : 13*18.2 cm", "🍡ราคา 155 บาท", freebies, pre-order dates)
    else if (/^[^\p{L}\p{N}"“]*(?:ประเภทสื่อ|ขนาดเล่ม|เนื้อใน|ปกใน|ราคา\s|รับ\s*pre\s*-?\s*order)/iu.test(l) || /ของแถม/.test(l)) continue;
    // shop fields that are not synopsis: publisher, page count / size / weight / binding, character designer
    else if (/^(?:สำนักพิมพ์|จำนวนหน้า|ขนาด(?:\s*\/\s*หนัก)?|อื่นๆ|ข้อมูลอื่นๆ|ออกแบบตัวละคร)\s*:/.test(l)) continue;
    // a price line ("170 บาท") and shop notices ("*** 19 ม.ค. 2565 - เนื่องจาก...")
    else if (/^(?:ราคา\s*:?\s*)?[\d,.]+\s*บาท\.?$/.test(l) || /^\*{3}/.test(l)) continue;
    else syn.push(l);
  }
  // title lines placed after the field block (Japanese / romaji / English, no Thai): not synopsis
  // (also "猫の恩返し (Neko no Ongaeshi) / เดอะ แคท รีเทินร์ส": a title line with Japanese script)
  while (syn.length && syn[0].length < 100 && (!/[฀-๿]/.test(syn[0]) || /[぀-ヿ一-鿿]/.test(syn[0]))) out.alt_titles.push(syn.shift());
  const s = clean(syn.join('\n').replace(/[ \t]+/g, ' '));
  out.synopsis = s && s.length >= 20 ? syn.join('\n').trim() : null;
  return out;
}

/** Splits an author line "รินริ คาซึกิ (Rinri Kazuki)" / "เรื่อง: A / ภาพ: B" into { authors, illustrators, translators }. */
export function creditsOf(line) {
  const out = { authors: [], illustrators: [], translators: [] };
  if (!line) return out;
  const parts = String(line).split(/\s+\/\s+|,\s*(?=(?:เรื่อง|ภาพ|แปล))/);
  for (const p of parts) {
    let m;
    const name = (s) => clean(s.replace(/^:\s*/, ''));
    if ((m = p.match(/^(?:ภาพ|วาด|Art)\s*:?\s*(.+)$/i))) out.illustrators.push(name(m[1]));
    else if ((m = p.match(/^(?:แปล|ผู้แปล)\s*:?\s*(.+)$/))) out.translators.push(name(m[1]));
    else if ((m = p.match(/^(?:เรื่อง|Story)\s*:?\s*(.+)$/i))) out.authors.push(name(m[1]));
    else if (clean(p)) out.authors.push(name(p));
  }
  for (const k of Object.keys(out)) out[k] = [...new Set(out[k].filter((n) => n && n.length > 1 && !/^(?:-|n\/a)$/i.test(n)))];
  return out;
}

// Latin-script genre tags Phanpha uses ("Gender Bender", "Yaoi", ...): never a publisher.
const GENRE_LATIN = /^(?:gender bender|yaoi|yuri|shounen ai|shoujo ai|boys? love|girls? love|harem|ecchi|bl|gl|sci-?fi|mecha|isekai)$/i;

/** RSS feed /cartoon/<pub>/all/feed ->[{ nid, title, url, price, isbn, image, body..., category, publisher, tags, date }]. */
export function parseFeed(xml) {
  const out = [];
  for (const raw of String(xml).split('<item>').slice(1)) {
    const tag = (n) => {
      const m = raw.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`));
      return m ? m[1] : null;
    };
    // Categories come in no fixed order: product type (การ์ตูน / นวนิยาย), sub-type ("- นวนิยาย - ไลท์โนเวล"),
    // publisher ("Nida - นิดาพับลิชชิ่ง") and genres. Sorted here by their text.
    const all = [...raw.matchAll(/<category[^>]*>([\s\S]*?)<\/category>/g)].map((m) => clean(decodeEntities(m[1])));
    const TYPE_WORD = /^(?:การ์ตูน|นวนิยาย|นิยาย|ไลท์โนเวล|หนังสือ.*|นิตยสาร|อาร์ตบุ๊ค|Artbook)$/i;
    const typeCat = all.find((c) => TYPE_WORD.test(c)) ?? null;
    const subCat = all.find((c) => /^-\s/.test(c)) ?? null;
    // the publisher is the Latin-script category that is not a genre; collectPhanpha re-checks it
    const pubCat = all.find((c) => c !== typeCat && c !== subCat && /[A-Za-z]/.test(c) && !GENRE_LATIN.test(c)) ?? null;
    const cats = [[subCat, typeCat].filter(Boolean).join(' ') || null, pubCat, ...all.filter((c) => c !== typeCat && c !== subCat && c !== pubCat)];
    const desc = decodeEntities(tag('description') ?? '');
    const bodyM = desc.match(/<div class="product-body">([\s\S]*?)<\/div>\s*(?:<div class="add-to-cart"|$)/);
    const img = desc.match(/href="([^"]*imagecache\/product_full\/[^"]+)"/) ?? desc.match(/src="([^"]*imagecache\/product\/[^"]+)"/);
    const guid = (tag('guid') ?? '').match(/(\d+)\s+at/);
    const body = parseBody(bodyM ? bodyM[1] : '');
    const date = tag('pubDate') ? new Date(tag('pubDate')) : null;
    out.push({
      nid: guid ? guid[1] : null,
      title: clean(decodeEntities(tag('title') ?? '')),
      url: itemUrl(tag('link') ?? ''),
      price: price(desc.match(/uc-price-display[^>]*>([^<]+)/)?.[1] ?? desc.match(/uc-price[^>]*>([^<]+)/)?.[1]),
      image: img ? img[1].replace(/imagecache\/product\//, 'imagecache/product_full/') : null,
      ...body,
      ...pickIsbn(body.isbn, isbnOfImage(img?.[1])),
      category: cats[0] ?? null,
      publisher: cats[1] ?? null,
      tags: cats.slice(2),
      categories: all,
      date: date && !Number.isNaN(date.valueOf()) ? date.toISOString().slice(0, 10) : null,
      from: 'feed',
    });
  }
  return out;
}

/** Publisher listing page /cartoon/<pub>?page=N -> { items: [{ nid, title, url, image, isbn, list_price }], pages }. */
export function parseListing(html) {
  const h = String(html);
  const start = h.search(/class="view view-taxonomy-term-cartoon\b/);
  if (start < 0) return { items: [], pages: [] };
  const endM = h.slice(start).search(/class="view view-(?!taxonomy-term-cartoon)/);
  const s = endM > 0 ? h.slice(start, start + endM) : h.slice(start);
  const items = [];
  for (const cell of s.split(/<td\b/).slice(1)) {
    const a = cell.match(/views-field-title[\s\S]*?<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const img = cell.match(/<img src="([^"]+)"/);
    const nid = cell.match(/name="product-nid"[^>]*value="(\d+)"/) ?? cell.match(/add-to-cart-form-(\d+)/);
    items.push({
      nid: nid ? nid[1] : null,
      title: clean(decodeEntities(a[2].replace(/<[^>]+>/g, ''))),
      url: itemUrl(a[1]),
      image: img ? img[1].replace(/imagecache\/product_list\//, 'imagecache/product_full/') : null,
      isbn: isbnOfImage(img?.[1]),
      list_price: price(cell.match(/uc-price-list_price[^>]*>([^<]+)/)?.[1]),
      from: 'listing',
    });
  }
  const pages = [...new Set([...h.matchAll(/[?&]page=(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  return { items, pages };
}

/** Archived item page /item/<slug> -> same fields as a feed item (null when the page has no product body). */
export function parseItemPage(html) {
  const h = String(html);
  const bodyM = h.match(/<div class="product-body">([\s\S]*?)<\/div>/);
  if (!bodyM) return null;
  const title = h.match(/<h1[^>]*class="title"[^>]*>([\s\S]*?)<\/h1>/) ?? h.match(/<title>([^<|]+)/);
  const img = h.match(/href="([^"]*imagecache\/product_full\/[^"]+)"/);
  const nid = h.match(/name="product-nid"[^>]*value="(\d+)"/) ?? h.match(/node-(\d+)/);
  const terms = [...h.matchAll(/<a href="[^"]*\/(?:cartoon|product)\/([^"]*)"[^>]*rel="tag"[^>]*>([^<]+)<\/a>/g)].map((m) => clean(decodeEntities(m[2])));
  const listPrice = h.match(/uc-price-list_price[^>]*>([^<]+)/) ?? h.match(/uc-price-display[^>]*>([^<]+)/);
  const body = parseBody(bodyM[1]);
  return {
    nid: nid ? nid[1] : null,
    title: title ? clean(decodeEntities(title[1].replace(/<[^>]+>/g, ''))) : null,
    price: price(listPrice?.[1]),
    image: img ? img[1] : null,
    ...body,
    ...pickIsbn(body.isbn, isbnOfImage(img?.[1])),
    tags: terms,
    from: 'item',
  };
}

/** All archived copies (status 200, distinct digest) of /cartoon/<slug>*: feeds and listing pages, newest first. */
export async function publisherCaptures(kit, slug) {
  const cs = await captures(kit, `www.phanpha.com/cartoon/${slug}`, { prefix: true, limit: 5000 });
  const seen = new Set();
  const lastKept = new Map();
  const out = [];
  const day = (ts) => Date.UTC(+ts.slice(0, 4), +ts.slice(4, 6) - 1, +ts.slice(6, 8)) / 864e5;
  for (const c of cs.sort((a, b) => b.timestamp.localeCompare(a.timestamp))) {
    if (c.status !== '200' || seen.has(c.digest)) continue;
    seen.add(c.digest);
    const u = decodePath(c.original);
    // Digests differ on every capture (form tokens), so keep one copy of a page per 30 days.
    const pageKey = u.replace(/^https?:\/\/(?:www\.)?phanpha\.com(?::80)?/i, '').toLowerCase().replace(/\/feed\/feed$/, '/feed');
    const d = day(c.timestamp);
    if (lastKept.has(pageKey) && lastKept.get(pageKey) - d < 30) continue;
    lastKept.set(pageKey, d);
    const kind = /\/feed(?:\/feed)?$/.test(u) ? 'feed' : 'listing';
    out.push({ ...c, url: u, kind });
  }
  return out;
}

/** Latest archived copy of an item page (null when never archived). */
export async function itemCapture(kit, url) {
  const path = url.replace(/^https?:\/\/(?:www\.)?phanpha\.com/, '');
  const cs = await captures(kit, `www.phanpha.com${encodeURI(path)}`, { limit: 50 });
  const ok = cs.filter((c) => c.status === '200').sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return ok[0] ?? null;
}

export { rawUrl };
