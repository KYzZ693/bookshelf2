#!/usr/bin/env node
// JLN - Jamsai Light Novel (แจ่มใส ไลท์โนเวล), Jamsai's line of translated (mostly Japanese) light novels
// (~2010-2016). Kept under publisher "Jamsai" with its own data key; refs start with "jamsailn:" so they
// cannot collide with scripts/data/jamsai.json, and books that file already has are left out.
//
// Usage:
//   node scripts/scrapers/jamsailn.mjs                          crawl (cached) and write scripts/data/jamsailn.json
//   node scripts/scrapers/jamsailn.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/jamsailn.mjs --max 5                  read only the first 5 item pages / titles
//   node scripts/scrapers/jamsailn.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// jamsai.com no longer sells any JLN title. Sources:
//   1. archived copies (web.archive.org) of Phanpha's publisher page
//      https://www.phanpha.com/cartoon/Jamsai---แจ่มใส (a comic shop: it carried Jamsai's translated light
//      novels, filed as "นวนิยายแปล", and a few Jamsai comics) with its RSS feed and item pages
//      (lib/phanpha.mjs, lib/phanphapub.mjs);
//   2. miimai (miimaiapp.com, no robots.txt), publisher "Jamsai Light Novel": confirms titles and adds
//      volumes Phanpha did not show (lib/miimaimerge.mjs).
import { runPhanphaPublisher } from './lib/phanphapub.mjs';
import { addMiimai } from './lib/miimaimerge.mjs';
import { dropKnown } from './lib/dedupe.mjs';

const comics = new Set();
await runPhanphaPublisher({
  key: 'jamsailn',
  publisher: 'Jamsai',
  slugs: ['Jamsai---'],
  publisherRe: /jamsai|แจ่มใส/i,
  defaultType: 'light_novel',
  // Jamsai's comics on the same page (e.g. Princess Hours, a Korean manhwa) are not JLN: left out.
  seriesFix: (it, p) => {
    if (/การ์ตูน/.test(`${it.title} ${it.category ?? ''}`)) {
      comics.add(p.stem.replace(/\s*\(การ์ตูน\)\s*/, ' ').trim());
      return { skip: true };
    }
    return { type: 'light_novel' };
  },
  notes: [
    'JLN line: the translated novels on Phanpha\'s Jamsai page (category "นวนิยายแปล", 2012-2014) are taken as JLN light novels; titles also found on miimai under "Jamsai Light Novel" are confirmed, the rest are inferred from the page',
  ],
  extra: async (kit, series) => {
    if (comics.size) kit.warn(`left out Jamsai comics listed on the same Phanpha page (not JLN): ${[...comics].join('; ')}`);
    const out = (await addMiimai({ kit, key: 'jamsailn', series, publisherRe: /jamsai light novel|\bjln\b/i, defaultType: 'light_novel' })).series;
    return dropKnown({ kit, series: out, dataKey: 'jamsai' });
  },
});
