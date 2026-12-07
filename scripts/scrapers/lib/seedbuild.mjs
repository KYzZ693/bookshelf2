// Seed-list builder for the opus-find-rest publishers: a list of the publisher's titles (from a
// retailer list, an archived page, ...) is looked up on miimai (lib/miimai.mjs) for the Thai
// volumes, author and synopsis. Only a miimai title whose publisher matches is used.
//
// Every row it writes is best effort, so the file's warnings say where each number came from.
import { clean, normKey } from './kit.mjs';
import { bookRow, SeriesSet } from './catalog.mjs';
import { searchUrl, parseSearch, parseItem, titleScore, volumeOfLabel } from './miimai.mjs';

/** Search queries tried for a seed title, most specific first. */
export function queriesFor(seed) {
  const t = clean(seed.title) ?? '';
  const qs = [];
  const push = (q) => {
    q = clean(q);
    if (q && q.length >= 2 && !qs.some((x) => normKey(x) === normKey(q))) qs.push(q);
  };
  for (const q of seed.queries ?? []) push(q);
  push(t);
  const thai = t.replace(/[A-Za-z0-9!?.,:;'"&()\-\s]+(?=\s|$)/g, ' ').trim();
  const latin = (t.match(/[A-Za-z][A-Za-z0-9!?.,:'&\- ]{2,}/g) ?? []).map((x) => x.trim());
  if (thai && thai !== t) push(thai.split(/\s+/)[0]);
  for (const l of latin) push(l);
  push(t.split(/\s+/)[0]);
  return qs.slice(0, 4);
}

/**
 * Looks up every seed on miimai and builds series.
 *   seeds: [{ title, queries?, type?, note? }]
 *   publisherRe: RegExp the miimai publisher label must match
 * Returns { series, found: [...], missing: [...] }.
 */
export async function buildFromSeeds({ kit, key, seeds, publisherRe, defaultType = 'manga', minScore = 0.45, status = () => {} }) {
  const set = new SeriesSet(key);
  const found = [];
  const missing = [];
  let done = 0;
  for (const seed of seeds) {
    if (done >= kit.MAX) break;
    done++;
    status({ doing: `Looking up titles on miimai (${done}/${seeds.length})`, series: seed.title });
    let best = null;
    const seen = new Map();
    for (const q of queriesFor(seed)) {
      const html = await kit.getText(searchUrl(q));
      if (!html) continue;
      for (const r of parseSearch(html)) {
        if (!r.publisher || !publisherRe.test(r.publisher)) continue;
        const score = Math.max(titleScore(seed.title, r.title), r.title_en ? titleScore(seed.title, r.title_en) : 0, ...(seed.queries ?? []).map((x) => titleScore(x, r.title)));
        if (!seen.has(r.id) || seen.get(r.id).score < score) seen.set(r.id, { ...r, score, query: q });
      }
      best = [...seen.values()].sort((a, b) => b.score - a.score)[0] ?? null;
      if (best && best.score >= 0.85) break;
    }
    if (!best || best.score < minScore) {
      missing.push({ title: seed.title, reason: best ? `best miimai match "${best.title}" scored ${best.score.toFixed(2)}` : 'no title with this publisher on miimai' });
      continue;
    }
    const html = await kit.getText(best.url);
    if (!html) {
      missing.push({ title: seed.title, reason: `title page not readable (${best.url})` });
      continue;
    }
    const it = parseItem(html);
    if (!it.publisher || !publisherRe.test(it.publisher)) {
      missing.push({ title: seed.title, reason: `title page names publisher "${it.publisher}"` });
      continue;
    }
    const type = seed.type ?? it.type ?? defaultType;
    const stitle = (it.title ?? best.title).replace(/\s*[-–—]\s*$/, '');
    const s = set.get(stitle, type);
    if (it.title_en && !/^[-–—\s.]*$/.test(it.title_en) && !s.original_title) s.original_title = it.title_en;
    // Volumes: the listed volume boxes; else 1..count.
    let vols = it.volumes.map((l) => ({ label: l, n: volumeOfLabel(l) }));
    if (!vols.length && it.count) vols = Array.from({ length: it.count }, (_, i) => ({ label: `เล่ม ${i + 1}`, n: i + 1 }));
    if (!vols.length) vols = [{ label: null, n: null }];
    const oneShot = vols.length === 1 && (it.count ?? 1) <= 1 && it.complete;
    if (it.count && it.volumes.length && it.count !== it.volumes.filter((v) => volumeOfLabel(v) != null).length) {
      kit.warn(`${stitle}: miimai says ${it.count_text} but lists ${it.volumes.length} volume boxes (${it.volumes.join(', ')}); the boxes were used`);
    }
    const names = (v) =>
      String(v ?? '')
        .split(/\s+\/\s+|\s*,\s*|\s+&\s+/)
        .map((x) => clean(x))
        .filter((x) => x && !/^(?:story|art|artist|author|n\/?a|-+|unknown|ไม่ระบุ)$/i.test(x));
    const authors = names(it.author);
    const illustrators = names(it.illustrator);
    if (it.author && !authors.length) kit.warn(`${it.title}: miimai author field "${it.author}" is not a name; authors left empty`);
    for (const [i, v] of vols.entries()) {
      const n = oneShot ? null : v.n;
      const label = oneShot ? null : v.label ?? (n != null ? `เล่ม ${n}` : null);
      const ref = `${key}:${best.id}:${n ?? (oneShot ? 1 : `x${i + 1}`)}`;
      s.books.push(
        bookRow({
          ref,
          title: label ? `${stitle} ${label}` : stitle,
          volume_number: n,
          item_type: type,
          synopsis: i === 0 && it.synopsis && it.synopsis.length >= 20 ? it.synopsis : null,
          product_url: best.url,
          authors,
          illustrators,
        }),
      );
      if (!oneShot && n == null) kit.warn(`${stitle}: volume box "${v.label}" has no number; kept with volume_number null (${ref})`);
    }
    found.push({ seed: seed.title, miimai: stitle, id: best.id, score: Number(best.score.toFixed(2)), count: it.count_text, volumes: vols.length, complete: it.complete });
    if (!it.complete) kit.warn(`${stitle}: miimai shows ${it.count_text ?? 'no count'} without "จบ" - the Thai run may have more volumes than listed (data last maintained ~2015-2019)`);
  }
  return { series: set.finish(), found, missing };
}
