// BOOK☆WALKER TH (bookwalker.in.th) readers for the opus-find-rest builders.
//
// robots.txt (read 2026-12-07): "User-agent: * / Allow: /" + sitemap. The pages are Next.js app-router
// pages; the store data (product listing, product detail) is in the server-rendered RSC payload
// (self.__next_f.push([1,"..."]) chunks), so no API is called directly.
//   publisher listing  https://bookwalker.in.th/publishers/<id>/?order=release_date&page=<n>  (60 per page)
//   product page       https://bookwalker.in.th/product/<uuid>/
export const BW = 'https://bookwalker.in.th';

/** Joined RSC payload text of a Next.js page. */
export function rscText(html) {
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
  let out = '';
  for (const m of html.matchAll(re)) {
    try {
      out += JSON.parse('"' + m[1] + '"');
    } catch {
      /* a chunk that is not a JSON string: ignored */
    }
  }
  return out;
}

/** The JSON value (object or array) that starts at text[start]. */
export function jsonAt(text, start) {
  const open = text[start];
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  for (let j = start; j < text.length; j++) {
    const c = text[j];
    if (c === '"') {
      j++;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '\\') j++;
        j++;
      }
      continue;
    }
    if (c === open || c === (open === '[' ? '{' : '[')) {
      if (c === open) depth++;
      continue;
    }
    if (c === close) {
      depth--;
      if (depth === 0) return JSON.parse(text.slice(start, j + 1));
    }
  }
  return null;
}

/** { items, total } of one publisher listing page. */
export function parseListing(html) {
  const t = rscText(html);
  const key = '"endpointName":"getProductListing"';
  const at = t.indexOf(key);
  if (at < 0) return { items: [], total: null };
  const d = t.indexOf('"data":{"data":[', at);
  if (d < 0) return { items: [], total: null };
  const items = jsonAt(t, d + '"data":{"data":'.length) ?? [];
  const after = t.slice(d, d + 400000);
  const tm = after.match(/\]\s*,\s*"total"\s*:\s*(\d+)/);
  return { items: items.filter((x) => x && x.type === 'product'), total: tm ? Number(tm[1]) : null };
}

/** { product, datePublished } of a product page. */
export function parseProduct(html) {
  const t = rscText(html);
  const at = t.indexOf('"endpointName":"getProductDetail"');
  let product = null;
  if (at >= 0) {
    const d = t.indexOf('"data":{"data":{', at);
    if (d >= 0) product = jsonAt(t, d + '"data":{"data":'.length);
  }
  const dp = t.match(/"getProductBookInfo[^]*?"datePublished":"(\d{4}-\d{2}-\d{2})"/);
  return { product, datePublished: dp ? dp[1] : null };
}

/** BOOK☆WALKER tag names that are not genres (age labels, store labels). */
export const NON_GENRE_TAGS = /^(?:18\+.*|R18.*|Released before physical book|Free|New|Recommended|Point.*|One-?shot|จบในเล่ม|Complete.*|Exclusive.*)$/i;
export const isAdultTag = (t) => /^18\+|^R18/i.test(t);
