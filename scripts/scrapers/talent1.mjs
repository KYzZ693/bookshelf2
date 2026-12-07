#!/usr/bin/env node
// Talent1 Publishing (ทาเลนต์ วัน) - translated Japanese mystery / horror novels, inactive since ~2016.
//
// Usage:
//   node scripts/scrapers/talent1.mjs                          crawl (cached) and write scripts/data/talent1.json
//   node scripts/scrapers/talent1.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/talent1.mjs --max 5                  only the first 5 products
//   node scripts/scrapers/talent1.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// No own site or shop. Source: Naiin's publisher page for Talent1 (/publisher/004089) and its product
// pages, read from the Internet Archive's copies (lib/naiinarchive.mjs explains why).
import { createRestKit } from './lib/rest.mjs';
import { summarize } from './lib/catalog.mjs';
import { buildFromNaiin } from './lib/naiinbuild.mjs';

const KEY = 'talent1';
const PUBLISHER = 'Talent1';
const NAIIN_IDS = ['004089'];
const kit = createRestKit({ key: KEY, publisher: PUBLISHER });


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

async function main() {
  const { series, coverCandidates, listed, pagesRead } = await buildFromNaiin({
    kit,
    key: KEY,
    publisherIds: NAIIN_IDS,
    publisherRe: /talent\s*-?\s*1|talent\s*one|ทาเลนต์/i,
    defaultType: 'other', // non-fiction (travel zines, how-to) stays 'other'
    status: kit.status,
  });
  labelParts(series, kit);
  const other = series.filter((x) => x.series_type === 'other');
  if (other.length) kit.warn(`${other.length} non-fiction series (travel / photo books) typed 'other': ${other.map((x) => x.title).join('; ')}; import them only if the catalog wants non-fiction (--types)`);
  kit.warn('Volume numbers: a title without a number next to numbered volumes (e.g. บริษัทจัดส่งแมวขโมย) keeps volume_number null; not guessed');
  kit.warn('Source: archived copies (web.archive.org) of naiin.com/publisher/004089 and its product pages; books Naiin never listed, or listed only between captures, are missing');
  kit.warn(`no cover URL or synopsis is taken from Naiin or Phanpha: archived retailer pages are used for catalog facts only (coordinator decisions cr-4, cr-5); ${Object.keys(coverCandidates).length} unverified Phanpha image URLs are in cover_candidates for stage 3`);
  const summary = summarize(series, { naiin_products_listed: listed, archived_pages_read: pagesRead.length });
  await kit.writeOutput({
    publisher: PUBLISHER,
    key: KEY,
    source: 'https://www.naiin.com/publisher/004089',
    sources: pagesRead,
    generated_at: new Date().toISOString(),
    summary,
    warnings: kit.warnings,
    cover_candidates: coverCandidates,
    series,
  });
  console.log(JSON.stringify(summary, null, 1));
  kit.finish();
}

main().catch((err) => {
  console.error(err);
  kit.finish();
  process.exit(1);
});
