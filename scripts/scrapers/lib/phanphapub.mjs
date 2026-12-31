// Builder + one-call runner for a publisher whose only listing is an archived Phanpha publisher page
// (lib/phanpha.mjs): boomtown.mjs, hachi.mjs, nida.mjs, jamsailn.mjs, eln.mjs; jbook.mjs adds it to
// its Naiin data. Same flags as every scraper: --offline, --max N, --status <agent>.
//
// Per item: feed body (newest 15 items of each archived feed) > archived item page > listing card
// (title, ISBN from the cover file name, list price). Covers: Phanpha's images are shop photos and
// not licensed for reuse, so cover_url stays null and the image URL goes to `cover_candidates`.
// Synopsis: never taken from Phanpha (coordinator decision cr-5, 7 Dec: retailer archives = catalog facts only).
import { clean, normKey } from './kit.mjs';
import { bookRow, SeriesSet, summarize, genresFrom } from './catalog.mjs';
import { parseNaiinTitle, typeOfCategory } from './naiinbuild.mjs';
import { publisherCaptures, rawUrl, parseFeed, parseListing, parseItemPage, itemCapture, creditsOf } from './phanpha.mjs';
import { createRestKit } from './rest.mjs';

const THAI = /[฀-๿]/;
const latinRun = /[A-Za-z][A-Za-z0-9!?.,:'&\-~ ]{2,}[A-Za-z0-9!?.]/g;

/** "รักนี้รส(ขนม)หวาน Gymmen!" -> { stem: "รักนี้รส(ขนม)หวาน", latin: "Gymmen!" } (Thai + Latin title pairs only). */
export function splitLatin(stem) {
  const s = clean(stem) ?? '';
  if (!THAI.test(s)) return { stem: s, latin: null };
  const runs = [...s.matchAll(latinRun)].filter((m) => m[0].trim().length >= 4);
  for (const m of runs) {
    const before = s.slice(0, m.index).trim();
    const after = s.slice(m.index + m[0].length).trim();
    // only a run at the very start or very end; "Is the order a rabbit?" inside the stem also counts
    if (!after && THAI.test(before)) return { stem: clean(before.replace(/[\s:,-]+$/, '')), latin: clean(m[0]) };
    if (!before && THAI.test(after)) return { stem: clean(after.replace(/^[\s:,-]+/, '')), latin: clean(m[0]) };
  }
  return { stem: s, latin: null };
}

// one title inside the other, but not a side series ("ชานะ นักรบเนตรอัคคี" vs "... S", "... 2", "... ex")
const contains = (a, b) => {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length < 6 || !l.includes(s)) return false;
  return !/^[a-z0-9]{1,3}$/.test(l.replace(s, ''));
};

// first romaji / English line; a volume-1 subtitle is cut ("Sakurada Reset 1 Cat, Ghost and ..." -> "Sakurada Reset")
const romajiOf = (alts) => {
  const r = (alts ?? []).find((a) => /^[A-Za-z0-9][\x20-\x7EÀ-ſōū]+$/.test(a) && a.length >= 3) ?? null;
  return r ? r.replace(/\s+(?:vol\.?\s*)?(?:1|01)\s+[A-Za-z].*$/i, '') : null;
};

/**
 * Collects every archived item of the given Phanpha publisher slugs.
 *   slugs: path parts after /cartoon/ ("Boomtown-Commix", "PENTO", ...), prefix-matched
 *   publisherRe: a feed item's publisher category must match (listing pages are per publisher already)
 */
export async function collectPhanpha({ kit, slugs, publisherRe, itemPages = true, maxCaptures = 80, status = () => {} }) {
  const items = new Map();
  const pagesRead = [];
  const others = [];
  const keyOf = (it) => (it.nid ? `n${it.nid}` : `u${normKey(it.url ?? it.title)}`);
  const merge = (it, slug) => {
    const k = keyOf(it);
    const prev = items.get(k);
    if (!prev) return items.set(k, { ...it, slugs: [slug] });
    // feed / item page beat listing; keep known fields
    const rank = { feed: 3, item: 2, listing: 1 };
    const [hi, lo] = rank[it.from] > rank[prev.from] ? [it, prev] : [prev, it];
    const m = { ...lo, ...Object.fromEntries(Object.entries(hi).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length))) };
    m.slugs = [...new Set([...(prev.slugs ?? []), slug])];
    m.list_price = prev.list_price ?? it.list_price ?? null;
    items.set(k, m);
  };
  for (const slug of slugs) {
    status({ doing: `Listing archived Phanpha pages /cartoon/${slug}`, series: null });
    const caps = (await publisherCaptures(kit, slug)).slice(0, maxCaptures);
    let i = 0;
    for (const c of caps) {
      i++;
      status({ doing: `Reading archived Phanpha pages /cartoon/${slug} (${i}/${caps.length})`, series: null });
      const html = await kit.getText(rawUrl(c));
      if (!html) continue;
      pagesRead.push(rawUrl(c));
      if (c.kind === 'feed') {
        for (const it of parseFeed(html)) {
          if (it.publisher && !(it.categories ?? [it.publisher]).some((c) => publisherRe.test(c))) {
            others.push(`${it.title} (${it.publisher})`);
            continue;
          }
          merge(it, slug);
        }
      } else for (const it of parseListing(html).items) merge(it, slug);
    }
  }
  if (itemPages) {
    let n = 0;
    const todo = [...items.values()].filter((it) => it.from === 'listing' && it.url);
    for (const it of todo) {
      if (n >= kit.MAX) break;
      n++;
      status({ doing: `Reading archived Phanpha item pages (${n}/${todo.length})`, series: it.title });
      const cap = await itemCapture(kit, it.url);
      if (!cap) continue;
      const html = await kit.getText(rawUrl(cap));
      const d = html ? parseItemPage(html) : null;
      if (d) merge({ ...d, nid: it.nid ?? d.nid, url: it.url, title: it.title ?? d.title }, it.slugs[0]);
    }
  }
  // ISBN conflicts (text vs cover file name): take the one no other item uses
  const all = [...items.values()];
  const owner = new Map();
  for (const it of all) if (it.isbn && !it.isbn_conflict) owner.set(it.isbn, it);
  for (const it of all) {
    const c = it.isbn_conflict;
    if (!c) continue;
    const usedImage = owner.has(c.image) && owner.get(c.image) !== it;
    const usedBody = owner.has(c.body) && owner.get(c.body) !== it;
    it.isbn = usedImage && !usedBody ? c.body : c.image;
    it.isbn_conflict = `text ${c.body} / cover file ${c.image}: ${it.isbn} used${usedImage || usedBody ? ' (the other belongs to another item)' : ''}`;
  }
  return { items: all, pagesRead, others: [...new Set(others)] };
}

/**
 * Items -> series.  seriesFix(item, parsed) -> optional { stem, volume, type, skip }.
 */
export function seriesFromPhanpha({ key, items, defaultType = 'manga', seriesFix = () => null, warn = () => {} }) {
  const set = new SeriesSet(key);
  const coverCandidates = {};
  const listingRefs = new Set();
  const conflicts = [];
  for (const it of items.sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '', 'th', { numeric: true }))) {
    if (!it.title) continue;
    const p = parseNaiinTitle(it.title);
    const fix = seriesFix(it, p) ?? {};
    if (fix.skip) continue;
    const sl = splitLatin(fix.stem ?? p.stem);
    const stem = fix.stem ?? sl.stem;
    const type = fix.type ?? typeOfCategory(it.category, p.type_hint) ?? defaultType;
    const volume = fix.volume !== undefined ? fix.volume : p.volume;
    const edition = fix.edition ?? p.edition;
    const notes = fix.notes ?? (p.notes.length ? p.notes.join('; ') : null);
    const s = set.get(stem, type);
    if (!s.original_title) s.original_title = fix.original_title ?? sl.latin ?? romajiOf(it.alt_titles) ?? null;
    for (const g of genresFrom(it.tags)) if (!s.genres.includes(g)) s.genres.push(g);
    const ref = `${key}:phanpha-${it.nid ?? normKey(it.url ?? it.title).slice(0, 40)}`;
    const cr = creditsOf(it.author_line);
    s.books.push(
      bookRow({
        ref,
        title:
          fix.title ??
          (volume != null && edition === 'regular'
            ? clean(`${stem} เล่ม ${volume}${p.subtitle && !fix.stem ? ' ' + p.subtitle : ''}`)
            : fix.stem && edition === 'regular'
              ? stem
              : clean(it.title)),
        volume_number: volume,
        item_type: type,
        edition_type: edition,
        edition_notes: notes,
        synopsis: null, // cr-5: retailer archives give catalog facts only, never the synopsis
        price: it.list_price ?? it.price ?? null,
        isbn: it.isbn ?? null,
        product_url: it.url ?? null,
        authors: cr.authors,
        illustrators: cr.illustrators,
        translators: cr.translators,
      }),
    );
    if (it.image) coverCandidates[ref] = it.image;
    if (it.from === 'listing') listingRefs.add(ref);
    if (it.isbn_conflict) conflicts.push(`${ref} (${it.isbn_conflict})`);
  }
  // one-volume series with no number: a one-shot
  const series = set.finish();
  for (const s of series) if (s.books.length === 1 && s.books[0].volume_number == null && s.books[0].edition_type === 'regular') s.books[0].volume_number = 1;
  // the same book listed twice ("... เล่ม 01" and "... เล่ม 01 (นิยาย)", same ISBN): keep one row, fields merged
  for (const s of series) {
    const keep = [];
    for (const b of s.books) {
      const twin = b.isbn ? keep.find((x) => x.isbn === b.isbn && x.volume_number === b.volume_number && x.edition_type === b.edition_type) : null;
      if (!twin) {
        keep.push(b);
        continue;
      }
      for (const [k, v] of Object.entries(b)) if ((twin[k] == null || (Array.isArray(twin[k]) && !twin[k].length)) && v != null) twin[k] = v;
      if (coverCandidates[b.ref] && !coverCandidates[twin.ref]) coverCandidates[twin.ref] = coverCandidates[b.ref];
      delete coverCandidates[b.ref];
    }
    s.books = keep;
  }
  // a box set photographed with one volume's cover carries that volume's ISBN (from the image name): drop it
  for (const s of series) {
    const regular = new Set(s.books.filter((b) => b.edition_type === 'regular' && b.isbn).map((b) => b.isbn));
    for (const b of s.books) if (b.edition_type !== 'regular' && b.isbn && regular.has(b.isbn)) b.isbn = null;
    const syns = new Set(s.books.filter((b) => b.edition_type === 'regular' && b.synopsis).map((b) => b.synopsis));
    for (const b of s.books) if (b.edition_type !== 'regular' && b.synopsis && syns.has(b.synopsis)) b.synopsis = null;
  }
  const bare = series.flatMap((s) => s.books).filter((b) => listingRefs.has(b.ref) && !b.synopsis && !b.authors.length);
  if (conflicts.length) warn(`ISBN in the product text differs from the cover file name (picked as noted): ${conflicts.join('; ')}`);
  if (bare.length) warn(`${bare.length} book(s) known only from archived listing cards (title, ISBN from the cover file name, list price; no synopsis or author): ${bare.map((b) => b.ref).join(', ')}`);
  return { series, coverCandidates };
}

/**
 * Adds archived Phanpha data to series built from another source (an `extra` hook):
 *   same ISBN -> fills the book's empty fields (synopsis, price, authors, ...);
 *   same series title + type, new volume -> adds the book to that series;
 *   anything else -> a new series.
 * Returns { series, added, filled, coverCandidates }.
 */
export async function addPhanpha({ kit, key, series, slugs, publisherRe, defaultType = 'manga', seriesFix, itemPages = true, fuzzy = false }) {
  const { items, pagesRead, others } = await collectPhanpha({ kit, slugs, publisherRe, itemPages, status: kit.status });
  const { series: ps, coverCandidates: pc } = seriesFromPhanpha({ key, items, defaultType, seriesFix, warn: () => {} });
  const coverCandidates = {};
  const byIsbn = new Map();
  const byTitle = new Map();
  for (const s of series) {
    byTitle.set(`${s.series_type}|${normKey(s.title)}`, s);
    for (const b of s.books) if (b.isbn) byIsbn.set(b.isbn, b);
  }
  // fuzzy: same title written differently (one contains the other, or the romaji title matches)
  const nk = (t) => normKey(String(t ?? '').replace(/เเ/g, 'แ'));
  const fuzzyFind = (s) => {
    const ka = [s.title, s.original_title].filter(Boolean).map(nk);
    return (
      series.find((x) => {
        const kb = [x.title, x.original_title].filter(Boolean).map(nk);
        return ka.some((a) => kb.some((b) => a && b && (a === b || contains(a, b))));
      }) ?? null
    );
  };
  let added = 0;
  let filled = 0;
  const used = new Set(series.map((s) => s.ref));
  const fill = (same, b) => {
    let did = false;
    // same ISBN, but the other source's name had no volume number ("โทระโดระ ยายเสือใสกับนายหน้าโหด" = เล่ม 01)
    if (same.volume_number == null && b.volume_number != null && same.edition_type === b.edition_type) {
      same.volume_number = b.volume_number;
      same.title = b.title;
      did = true;
    }
    for (const f of ['synopsis', 'price', 'isbn', 'publication_date']) if (same[f] == null && b[f] != null) (same[f] = b[f]), (did = true);
    for (const f of ['authors', 'illustrators', 'translators']) if (!same[f]?.length && b[f]?.length) (same[f] = b[f]), (did = true);
    if (pc[b.ref] && !coverCandidates[same.ref]) coverCandidates[same.ref] = pc[b.ref];
    if (did) filled++;
  };
  for (const s of ps) {
    let target = byTitle.get(`${s.series_type}|${normKey(s.title)}`) ?? (fuzzy ? fuzzyFind(s) : null);
    for (const b of s.books) {
      const same = b.isbn ? byIsbn.get(b.isbn) : null;
      if (same) {
        fill(same, b);
        continue;
      }
      // same volume already there (from a source without ISBN): complete it
      const vol = target && b.volume_number != null ? target.books.find((x) => x.volume_number === b.volume_number && x.edition_type === b.edition_type && (!x.isbn || !b.isbn)) : null;
      if (vol) {
        fill(vol, b);
        if (b.isbn) byIsbn.set(b.isbn, vol);
        continue;
      }
      // one-shot: the other source has the title as one book with no volume number, Phanpha as one book
      // ("(เล่มเดียวจบ)" = เล่ม 1, or a number in a publisher line such as "โอตสึ อิจิ เดอะซีรี่ส์ เล่ม 3", not kept)
      const lone = target && s.books.length === 1 && target.books.length === 1 ? target.books[0] : null;
      if (lone && lone.volume_number == null && !lone.isbn && lone.edition_type === b.edition_type) {
        fill(lone, { ...b, title: lone.title, volume_number: b.volume_number === 1 ? 1 : null });
        if (b.isbn) byIsbn.set(b.isbn, lone);
        continue;
      }
      if (pc[b.ref]) coverCandidates[b.ref] = pc[b.ref];
      if (!target) {
        target = { ...s, books: [] };
        let ref = s.ref;
        let n = 2;
        while (used.has(ref)) ref = `${s.ref}-${n++}`;
        used.add(ref);
        target.ref = ref;
        series.push(target);
        byTitle.set(`${s.series_type}|${normKey(s.title)}`, target);
      }
      if (b.volume_number != null && target.books.some((x) => x.volume_number === b.volume_number && x.edition_type === b.edition_type)) continue;
      target.books.push(b);
      if (!target.original_title && s.original_title) target.original_title = s.original_title;
      added++;
    }
    if (target && !target.genres.length) target.genres = s.genres;
  }
  for (const s of series) s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  series.sort((a, b) => a.ref.localeCompare(b.ref));
  if (others.length) kit.warn(`Phanpha: left out ${others.length} feed item(s) of other publishers`);
  kit.warn(`Phanpha (archived /cartoon/${slugs.join(', /cartoon/')}, ${pagesRead.length} pages, ${items.length} items): ${added} book(s) added, ${filled} existing book(s) completed (same ISBN, or same series and volume)`);
  return { series, added, filled, coverCandidates, pagesRead };
}

/** One call: collect, build and write scripts/data/<key>.json. */
export async function runPhanphaPublisher({ key, publisher, slugs, publisherRe, defaultType = 'manga', notes = [], seriesFix, extra = null, itemPages = true }) {
  const kit = createRestKit({ key, publisher });
  try {
    const { items, pagesRead, others } = await collectPhanpha({ kit, slugs, publisherRe, itemPages, status: kit.status });
    if (!pagesRead.length) kit.warn(`no archived copy of the Phanpha publisher page(s) ${slugs.join(', ')}`);
    const { series, coverCandidates } = seriesFromPhanpha({ key, items, defaultType, seriesFix, warn: kit.warn });
    let all = series;
    if (extra) all = await extra(kit, series);
    if (others.length) kit.warn(`left out ${others.length} feed item(s) of other publishers: ${others.slice(0, 8).join('; ')}`);
    for (const n of notes) kit.warn(n);
    kit.warn(`Source: archived copies (web.archive.org) of phanpha.com/cartoon/${slugs.join(', /cartoon/')} (listing pages and RSS feeds) and of item pages; titles Phanpha never listed, or listed only between captures, are missing`);
    kit.warn(`price = Phanpha's list price ("ปกติ") or feed price; publication_date left null (Phanpha only shows the date the item was added to the shop)`);
    kit.warn(`synopsis left null: archived retailer pages give catalog facts only (coordinator decision cr-5); cover_url left null: Phanpha images are shop photos with no reuse permission; ${Object.keys(coverCandidates).length} unverified image URLs are in cover_candidates for stage 3`);
    const summary = summarize(all, { phanpha_items: items.length, archived_pages_read: pagesRead.length });
    await kit.writeOutput({
      publisher,
      key,
      source: `https://www.phanpha.com/cartoon/${slugs[0]}`,
      sources: pagesRead,
      generated_at: new Date().toISOString(),
      summary,
      warnings: kit.warnings,
      cover_candidates: coverCandidates,
      series: all,
    });
    console.log(JSON.stringify(summary, null, 1));
    kit.finish();
    return { kit, series: all, summary };
  } catch (err) {
    console.error(err);
    kit.finish();
    process.exit(1);
  }
}
