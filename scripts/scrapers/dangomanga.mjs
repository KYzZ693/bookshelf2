#!/usr/bin/env node
// Dango Manga (ดังโงะมังงะ) - Thai manga label (isekai / fantasy adaptations, ~2021-).
//
// Usage:
//   node scripts/scrapers/dangomanga.mjs                          crawl (cached) and write scripts/data/dangomanga.json
//   node scripts/scrapers/dangomanga.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/dangomanga.mjs --max 5                  only the first 5 products
//   node scripts/scrapers/dangomanga.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// Sources, all read from the Internet Archive's copies (web.archive.org):
//   1. Naiin's publisher page for Dango Manga (/publisher/007110) and its product pages (lib/naiinarchive.mjs);
//   2. Phanpha's publisher page https://www.phanpha.com/cartoon/Dango-Manga---ดังโงะมังงะ and its RSS feed
//      (lib/phanpha.mjs): fills empty fields by ISBN and adds volumes Naiin did not show.
// Naiin shortens long titles ("...ฯ", "ล.1", cut subtitles); lib/variants.mjs merges those spellings.
import { runNaiinPublisher } from './lib/naiinpub.mjs';
import { addPhanpha } from './lib/phanphapub.mjs';
import { mergeVariants } from './lib/variants.mjs';

const publisherRe = /dango|ดังโงะ/i;
// Spellings too far apart for lib/variants.mjs (checked by hand).
const STEM_FIX = [[/^รักวุ่นวายของนายมืดมนกับ/, 'รักวุ่นวายของนายมืดมนกับแยงกี้ตัวร้าย สายแต่งหญิง']];

await runNaiinPublisher({
  key: 'dangomanga',
  publisher: 'Dango Manga',
  naiinIds: ['007110'],
  publisherRe,
  defaultType: 'manga',
  seriesFix: (it, p) => {
    for (const [re, stem] of STEM_FIX) if (re.test(p.stem)) return { stem };
    return null;
  },
  extra: async (kit, series) => {
    const r = await addPhanpha({ kit, key: 'dangomanga', series: mergeVariants(series, { warn: kit.warn }), slugs: ['Dango-Manga'], publisherRe, defaultType: 'manga' });
    return { ...r, series: mergeVariants(r.series, { warn: kit.warn }) };
  },
});
