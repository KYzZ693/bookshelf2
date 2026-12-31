#!/usr/bin/env node
// Manga House (owner label "MH") - Thai comic imprint of the artist สิริน (IMP อิงฤทธิ์อารดา).
//
// Usage:
//   node scripts/scrapers/mangahouse.mjs                          crawl (cached) and write scripts/data/mangahouse.json
//   node scripts/scrapers/mangahouse.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/mangahouse.mjs --max 3                  only the first 3 products
//   node scripts/scrapers/mangahouse.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// No own site or shop. Source: Naiin's publisher page for Manga House (/publisher/007584) and its product
// pages, plus Phanpha's publisher page https://www.phanpha.com/cartoon/Manga-House (listing + RSS feed, item
// pages), all read from the Internet Archive's copies (lib/naiinarchive.mjs, lib/phanpha.mjs). Identity "MH" =
// Manga House is a medium-confidence guess (the only Phanpha / Naiin publisher with those initials).
import { createRestKit } from './lib/rest.mjs';
import { summarize } from './lib/catalog.mjs';
import { buildFromNaiin } from './lib/naiinbuild.mjs';
import { addPhanpha } from './lib/phanphapub.mjs';

const KEY = 'mangahouse';
const PUBLISHER = 'Manga House';
const NAIIN_IDS = ['007584'];
const kit = createRestKit({ key: KEY, publisher: PUBLISHER });

async function main() {
  const built = await buildFromNaiin({
    kit,
    key: KEY,
    publisherIds: NAIIN_IDS,
    publisherRe: /manga\s*house/i,
    defaultType: 'manga',
    status: kit.status,
  });
  const { listed } = built;
  // archived Phanpha Manga-House pages: volumes Naiin did not show, empty fields by ISBN
  const ph = await addPhanpha({ kit, key: KEY, series: built.series, slugs: ['Manga-House'], publisherRe: /manga\s*-?\s*house/i, defaultType: 'manga', fuzzy: true });
  const series = ph.series;
  const coverCandidates = { ...built.coverCandidates, ...ph.coverCandidates };
  const pagesRead = [...built.pagesRead, ...ph.pagesRead];
  kit.warn('Publisher identity: owner label "MH" read as Manga House (the only publisher with those initials on Phanpha / Naiin): medium confidence');
  kit.warn('Source: archived copies (web.archive.org) of naiin.com/publisher/007584 and its product pages; books Naiin never listed, or listed only between captures, are missing');
  kit.warn(`no cover URL or synopsis is taken from Naiin or Phanpha: archived retailer pages are used for catalog facts only (coordinator decisions cr-4, cr-5); ${Object.keys(coverCandidates).length} unverified Phanpha image URLs are in cover_candidates for stage 3`);
  const vols = series.flatMap((s) => s.books.map((b) => b.volume_number)).filter((v) => v != null);
  const max = Math.max(0, ...vols);
  const missing = Array.from({ length: max }, (_, i) => i + 1).filter((v) => !vols.includes(v));
  if (missing.length) kit.warn(`IMP อิงฤทธิ์อารดา: volumes ${missing.join(', ')} were not on any archived Naiin or Phanpha page (the series has at least ${max} volumes); not added`);
  const summary = summarize(series, { naiin_products_listed: listed, archived_pages_read: pagesRead.length });
  await kit.writeOutput({
    publisher: PUBLISHER,
    key: KEY,
    source: 'https://www.naiin.com/publisher/007584',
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
