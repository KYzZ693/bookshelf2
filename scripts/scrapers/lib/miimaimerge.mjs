// Completes series built from a shop source with miimai (lib/miimai.mjs via lib/seedbuild.mjs):
// every series title is looked up on miimai under the publisher; a match adds the Thai volumes the
// shop pages did not show (title + author + volume number only) and fills an empty synopsis /
// author / original title. Extra seed titles not in the shop data become new series.
import { normKey } from './kit.mjs';
import { buildFromSeeds } from './seedbuild.mjs';

// one title inside the other, but not a side series ("ชานะ นักรบเนตรอัคคี" vs "... S", "... 2", "... ex")
const contains = (a, b) => {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length < 6 || !l.includes(s)) return false;
  return !/^[a-z0-9]{1,3}$/.test(l.replace(s, ''));
};
const nk = (s) => normKey(String(s).replace(/เเ/g, 'แ'));
const same = (a, b) => {
  const ka = [a.title, a.original_title].filter(Boolean).map(nk);
  const kb = [b.title, b.original_title].filter(Boolean).map(nk);
  return ka.some((x) => kb.some((y) => x && y && (x === y || contains(x, y))));
};

export async function addMiimai({ kit, key, series, publisherRe, extraSeeds = [], defaultType = 'manga' }) {
  const seeds = [
    ...series.map((s) => ({ title: s.title, queries: [s.title, s.original_title].filter(Boolean), type: s.series_type })),
    ...extraSeeds,
  ];
  const { series: ms, found, missing } = await buildFromSeeds({ kit, key, seeds, publisherRe, defaultType, status: kit.status });
  let addedBooks = 0;
  let addedSeries = 0;
  let filled = 0;
  const used = new Set(series.map((s) => s.ref));
  for (const m of ms) {
    const target = series.find((s) => same(s, m));
    if (!target) {
      let ref = m.ref;
      let n = 2;
      while (used.has(ref)) ref = `${m.ref}-${n++}`;
      used.add(ref);
      series.push({ ...m, ref });
      addedSeries++;
      addedBooks += m.books.length;
      continue;
    }
    if (!target.original_title && m.original_title) target.original_title = m.original_title;
    const regular = target.books.filter((b) => b.edition_type === 'regular');
    for (const b of m.books) {
      const ex = regular.find((x) => x.volume_number === b.volume_number || (regular.length === 1 && b.volume_number === 1 && x.volume_number == null));
      if (ex) {
        let did = false;
        if (!ex.synopsis && b.synopsis) (ex.synopsis = b.synopsis), (did = true);
        if (!ex.authors.length && b.authors.length) (ex.authors = b.authors), (did = true);
        if (!ex.illustrators.length && b.illustrators.length) (ex.illustrators = b.illustrators), (did = true);
        if (did) filled++;
        continue;
      }
      if (b.volume_number == null) continue;
      const authors = target.books.find((x) => x.authors.length)?.authors ?? b.authors;
      target.books.push({ ...b, item_type: target.series_type, title: `${target.title} เล่ม ${b.volume_number}`, authors, synopsis: regular.some((x) => x.synopsis) ? null : b.synopsis });
      addedBooks++;
    }
    target.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  }
  series.sort((a, b) => a.ref.localeCompare(b.ref));
  kit.warn(
    `miimai (user-maintained collector database, ~2015-2019): ${found.length} of ${seeds.length} titles matched; ${addedBooks} volume row(s) added from its volume list (title, number, author only: refs "${key}:<miimai id>:<n>"), ${addedSeries} new series, ${filled} row(s) completed`,
  );
  const extraMissing = missing.filter((m) => extraSeeds.some((s) => s.title === m.title));
  for (const m of extraMissing) kit.warn(`seed title not found on miimai under this publisher, left out: ${m.title} (${m.reason})`);
  return { series, found, missing, addedBooks, addedSeries, filled };
}
