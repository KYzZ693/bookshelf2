// miimai (miimaiapp.com) readers: a Thai manga / light-novel collector app whose web site shows one page
// per title with the Thai publisher, author, number of Thai volumes (and whether that is complete),
// a synopsis and the list of volumes. Its data was maintained around 2014-2019, so it is a good
// record of the Thai editions of publishers that are now closed.
//
// robots.txt: none (404 on 2026-12-07) = no restrictions; we still keep >= 3.5 s between requests.
// No publisher listing exists on the web site (the publisher link is "#") and search only matches
// titles (max 20 results, no paging), so each builder brings its own seed titles and searches them:
//   search  https://miimaiapp.com/item/list?query=<text>
//   title   https://miimaiapp.com/item/<id>
// Covers on miimai are user photos / mostly "na.png": never used.
import { decodeEntities, clean, normKey } from './kit.mjs';

export const MIIMAI = 'https://miimaiapp.com';
export const searchUrl = (q) => `${MIIMAI}/item/list?query=${encodeURIComponent(q)}`;

const TYPE_OF_LABEL = { M: 'manga', MANGA: 'manga', N: 'novel', NOVEL: 'novel', LN: 'light_novel', 'LIGHT NOVEL': 'light_novel', L: 'light_novel' };
export const typeOfLabel = (l) => TYPE_OF_LABEL[String(l ?? '').trim().toUpperCase()] ?? null;

const text = (h) => clean(decodeEntities(String(h ?? '').replace(/<[^>]+>/g, ' ')));

/** [{ id, url, label, type, title, title_en, publisher, author }] from a search result page. */
export function parseSearch(html) {
  const out = [];
  const blocks = String(html).split('<div class="panel panel-default">').slice(1);
  for (const b of blocks) {
    const a = b.match(/href="https:\/\/miimaiapp\.com\/item\/([^"]+)"/);
    if (!a) continue;
    const label = text(b.match(/<span class="label[^"]*">([^<]*)<\/span>/)?.[1]);
    const title = text(b.match(/<strong[^>]*>([\s\S]*?)<\/strong>/)?.[1]);
    const ps = [...b.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => m[1]);
    const en = ps.length >= 2 ? text(ps[1]) : null;
    const meta = ps.find((p) => p.includes('สำนักพิมพ์')) ?? '';
    const publisher = text(meta.match(/สำนักพิมพ์\s*:\s*([^<]*)/)?.[1]);
    const author = text(meta.match(/โดย\s*:\s*([^<]*)/)?.[1]);
    out.push({ id: a[1], url: `${MIIMAI}/item/${a[1]}`, label, type: typeOfLabel(label), title, title_en: en, publisher, author });
  }
  return out;
}

/** Fields of a title page. */
export function parseItem(html) {
  const s = String(html);
  const header = s.match(/<div class="sections-header">\s*<h2>([\s\S]*?)<\/h2>\s*<p>([\s\S]*?)<\/p>/);
  const title = text(header?.[1]);
  const label = text(header?.[2]?.match(/<span class="label[^"]*">([^<]*)<\/span>/)?.[1]);
  const title_en = text(header?.[2]?.replace(/<span[\s\S]*?<\/span>/, ''));
  const field = (name) => {
    const m = s.match(new RegExp(`<label>${name}</label>\\s*:\\s*([\\s\\S]*?)(?:<span class="horizontal-space"|</div>|</p>)`));
    return m ? text(m[1]) : null;
  };
  const author = field('ผู้เขียน');
  const illustrator = field('ผู้วาด') ?? field('วาดภาพ') ?? field('ภาพประกอบ');
  const countText = field('จำนวนเล่ม');
  const cm = countText?.match(/(\d+)/);
  const publisher = text(s.match(/<label>สำนักพิมพ์<\/label>\s*:\s*(?:<a[^>]*>)?([^<]*)/)?.[1]);
  const synM = s.match(/<label>เรื่องย่อ<\/label>\s*:\s*([\s\S]*?)<\/p>/);
  const synopsis = synM
    ? decodeEntities(synM[1].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
        .split('\n')
        .map((l) => l.replace(/[\s ]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim() || null
    : null;
  const volumes = [...s.matchAll(/<div class="[^"]*book-cover-box">[\s\S]*?<p>([\s\S]*?)<\/p>/g)].map((m) => text(m[1])).filter(Boolean);
  return {
    title,
    label,
    type: typeOfLabel(label),
    title_en: title_en || null,
    author,
    illustrator,
    count: cm ? Number(cm[1]) : null,
    complete: /จบ/.test(countText ?? ''),
    count_text: countText,
    publisher,
    synopsis,
    volumes,
  };
}

/** Score how well a candidate title matches a seed title (0..1). */
export function titleScore(seed, cand) {
  const a = normKey(seed);
  const b = normKey(cand);
  if (!a || !b) return 0;
  if (a === b) return 1;
  let s = 0;
  if (a.includes(b) || b.includes(a)) s = 0.9 * (Math.min(a.length, b.length) / Math.max(a.length, b.length)) + 0.05;
  // common prefix
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  s = Math.max(s, (0.7 * p) / Math.max(a.length, b.length));
  // word containment both ways (titles often add / drop a Thai or English half)
  const words = (x) => String(x).split(/[\s\-–:()[\]!?,.]+/).map(normKey).filter((w) => w.length >= 2);
  const inside = (ws, key) => (ws.length ? ws.filter((w) => key.includes(w)).reduce((n, w) => n + w.length, 0) / ws.reduce((n, w) => n + w.length, 0) : 0);
  const wa = words(seed);
  const wb = words(cand);
  s = Math.max(s, 0.95 * (0.7 * inside(wa, b) + 0.3 * inside(wb, a)));
  return s;
}

/** Volume number from a miimai volume label ("เล่ม 3", "เล่ม 2.5"); null for specials. */
export function volumeOfLabel(l) {
  const m = String(l ?? '').match(/^เล่ม\s*(\d+(?:\.\d+)?)\s*$/);
  return m ? Number(m[1]) : null;
}
