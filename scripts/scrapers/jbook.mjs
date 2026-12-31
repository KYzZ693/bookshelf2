#!/usr/bin/env node
// JBOOK (เจบุ๊ค) - the Japanese / Asian fiction imprint of Bliss Publishing (closed): mystery novels and
// light novels (Kino no Tabi, Shakugan no Shana, Toradora!, Shonen Onmyouji, ...).
//
// Usage:
//   node scripts/scrapers/jbook.mjs                          crawl (cached) and write scripts/data/jbook.json
//   node scripts/scrapers/jbook.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/jbook.mjs --max 5                  only the first 5 products
//   node scripts/scrapers/jbook.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// Sources, all read from the Internet Archive's copies (web.archive.org):
//   1. Naiin's publisher page for JBOOK (/publisher/000529) and its product pages (lib/naiinarchive.mjs):
//      catalog facts only (coordinator decision cr-4: no Naiin synopsis or cover);
//   2. Phanpha's publisher page https://www.phanpha.com/cartoon/Jbook (listing pages 2010-2013, RSS feeds)
//      and item pages (lib/phanpha.mjs): adds books Naiin did not show, fills empty fields.
import { runNaiinPublisher } from './lib/naiinpub.mjs';
import { addPhanpha } from './lib/phanphapub.mjs';
import { mergeVariants } from './lib/variants.mjs';
import { normKey } from './lib/kit.mjs';

const publisherRe = /j\s*-?\s*book|เจบุ๊ค|bliss/i;

// One type per series. JBOOK published novels only; Phanpha files some light-novel volumes as การ์ตูน (Kino 8-9,
// Toradora 4, Shana 12-13), so "manga" from Phanpha is read as light novel, and a series with any light-novel
// volume is a light-novel series. Series that are the same title in two types are then made one type.
function unifyTypes(series, warn) {
  const relabeled = [];
  for (const s of series) {
    const lnish = s.series_type === 'light_novel' || s.series_type === 'manga' || s.books.some((b) => b.item_type === 'light_novel' || b.item_type === 'manga');
    const type = lnish ? 'light_novel' : s.series_type;
    if (s.series_type === 'manga' || s.books.some((b) => b.item_type === 'manga')) relabeled.push(s.title);
    s.series_type = type;
    for (const b of s.books) b.item_type = type;
  }
  const base = (t) => normKey(String(t).replace(/\s*(?:เล่ม|\[)\s*\d.*$/, ''));
  const lnTitles = new Set(series.filter((s) => s.series_type === 'light_novel').map((s) => base(s.title)));
  for (const s of series) {
    if (s.series_type !== 'light_novel' && [...lnTitles].some((k) => k.length >= 6 && (base(s.title).startsWith(k) || k.startsWith(base(s.title))))) {
      s.series_type = 'light_novel';
      for (const b of s.books) b.item_type = 'light_novel';
    }
  }
  if (relabeled.length) warn(`Phanpha filed volumes of these as การ์ตูน; typed light_novel (JBOOK published no comics): ${[...new Set(relabeled)].join('; ')}`);
  return series;
}

await runNaiinPublisher({
  key: 'jbook',
  publisher: 'JBOOK',
  naiinIds: ['000529'],
  publisherRe,
  defaultType: 'novel',
  extra: async (kit, series) => {
    const r = await addPhanpha({ kit, key: 'jbook', series, slugs: ['Jbook'], publisherRe, defaultType: 'novel', fuzzy: true });
    const merged = mergeVariants(unifyTypes(r.series, kit.warn), { warn: kit.warn });
    // "(พิมพ์ซ้ำ-เปลี่ยนปก)" = reprint with a new cover: a printing note, not part of the title. The reprint stays the only
    // printing in the catalog, so it remains a regular edition and the note moves to edition_notes.
    const REPRINT = /\s*\(พิมพ์ซ้ำ-เปลี่ยนปก\)/;
    const cleaned = [];
    for (const s of merged) {
      if (!REPRINT.test(s.title)) continue;
      cleaned.push(s.title);
      s.title = s.title.replace(REPRINT, '').trim();
      for (const b of s.books) if (REPRINT.test(b.title)) { b.title = b.title.replace(REPRINT, '').trim(); b.edition_notes ??= 'พิมพ์ซ้ำ เปลี่ยนปก'; }
    }
    if (cleaned.length) kit.warn(`reprint tag "(พิมพ์ซ้ำ-เปลี่ยนปก)" moved from the title to edition_notes: ${cleaned.join('; ')}`);
    return { ...r, series: merged };
  },
});
