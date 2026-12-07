#!/usr/bin/env node
// ELN - Enter Light Novel (เอ็นเธอร์ ไลท์โนเวล), the translated light-novel line of Enter Books, a Jamsai
// brand (~2011-2016). Kept under publisher "Jamsai" with its own data key; refs start with "eln:" and
// books scripts/data/jamsai.json already has are left out.
//
// Usage:
//   node scripts/scrapers/eln.mjs                          crawl (cached) and write scripts/data/eln.json
//   node scripts/scrapers/eln.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/eln.mjs --max 5                  read only the first 5 item pages / titles
//   node scripts/scrapers/eln.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// Sources:
//   1. archived copies (web.archive.org) of Phanpha's publisher page
//      https://www.phanpha.com/cartoon/Enter---เอ็นเธอร์บุ๊คส์ (a comic shop: it carried Enter Books' translated
//      light novels, filed as "นวนิยายแปล", and a few comics) with its RSS feed and item pages
//      (lib/phanpha.mjs, lib/phanphapub.mjs);
//   2. miimai (miimaiapp.com, no robots.txt), publisher "Enter Light Novel" (lib/miimaimerge.mjs).
import { runPhanphaPublisher } from './lib/phanphapub.mjs';
import { addMiimai } from './lib/miimaimerge.mjs';
import { dropKnown } from './lib/dedupe.mjs';


// Two printed parts of one numbered volume (ภาคต้น/ภาคจบ, ภ.ปฐมบท/ภ.ปัจฉิมบท) share the volume number; the part goes in edition_notes.
function labelParts(series, kit) {
  let n = 0;
  for (const s of series) {
    const seen = new Map();
    for (const b of s.books) if (b.volume_number != null) seen.set(b.volume_number, (seen.get(b.volume_number) ?? 0) + 1);
    for (const b of s.books) {
      if (b.volume_number == null || seen.get(b.volume_number) < 2 || b.edition_notes) continue;
      const m = b.title.match(/\((ภาค[^)]+)\)|(ภ\.\s*(?:ปฐมบท|ปัจฉิมบท))/);
      if (m) { b.edition_notes = m[1] ?? m[2].replace(/^ภ\.\s*/, 'ภาค'); n++; }
    }
  }
  if (n) kit.warn(`${n} books of the same volume number carry their part in edition_notes (ภาคต้น / ภาคจบ, ปฐมบท / ปัจฉิมบท)`);
  return series;
}

const comics = new Set();
// Series whose Phanpha titles do not parse into one series (checked by hand).
const FIX = [
  // Hyouka: vol 1 is listed as "นักสืบแห่งชมรมวรรณกรรมคลาสสิก : ปริศนาความทรงจำ The niece of time"
  [/ชมรมวรรณกรรมคลาสสิก/, (p) => ({ stem: 'นักสืบแห่งชมรมวรรณกรรมคลาสสิก', volume: p.volume ?? 1, original_title: 'Hyouka (Koten-bu series)' })],
];

await runPhanphaPublisher({
  key: 'eln',
  publisher: 'Jamsai',
  slugs: ['Enter---'],
  publisherRe: /^enter\b(?!brain)|เอ็นเธอร์/i,
  defaultType: 'light_novel',
  // Every novel on the page is typed light_novel. Comics are not ELN and are left out: titles marked
  // "(การ์ตูน)" (the Legend of Sun Knight comic adaptation) and items at a comic price of 75 baht or less
  // (1/2 Prince: 16 volumes at 55 baht, ~176 pages, its own text calls it "การ์ตูน" - the manhua, not Yu Wo's novel).
  seriesFix: (it, p) => {
    if (/\(การ์ตูน\)|การ์ตูน$/.test(it.title ?? '') || /-การ์ตูน$/.test(it.url ?? '') || (it.list_price ?? it.price ?? 999) <= 75) {
      comics.add(p.stem);
      return { skip: true };
    }
    for (const [re, f] of FIX) if (re.test(it.title ?? '')) return { type: 'light_novel', ...f(p) };
    return { type: 'light_novel' };
  },
  notes: [
    'ELN line: the translated novels on Phanpha\'s Enter Books page (category "นวนิยายแปล", 2011-2016) are taken as ELN light novels; titles also found on miimai under "Enter Light Novel" are confirmed, the rest (e.g. Psychic Detective Yakumo) are inferred from the page',
  ],
  extra: async (kit, series) => {
    if (comics.size) kit.warn(`left out Enter Books comics listed on the same Phanpha page (not ELN): ${[...comics].join('; ')}`);
    const out = (await addMiimai({ kit, key: 'eln', series, publisherRe: /enter light novel|\beln\b/i, defaultType: 'light_novel' })).series;
    return labelParts(dropKnown({ kit, series: out, dataKey: 'jamsai' }), kit);
  },
});
