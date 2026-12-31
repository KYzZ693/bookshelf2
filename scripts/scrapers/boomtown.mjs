#!/usr/bin/env node
// Boomtown Commix (บูมทาวน์) - best-effort catalog of an inactive Thai manga label (~2014-2015).
//
// Usage:
//   node scripts/scrapers/boomtown.mjs                          crawl (cached) and write scripts/data/boomtown.json
//   node scripts/scrapers/boomtown.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/boomtown.mjs --max 5                  read only the first 5 item pages / titles
//   node scripts/scrapers/boomtown.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// Boomtown has no site or shop (Facebook only). Sources:
//   1. archived copies (web.archive.org) of Phanpha's publisher page
//      https://www.phanpha.com/cartoon/Boomtown-Commix---บูมทาวน์ and its RSS feed: ISBN, author,
//      licensor, synopsis and price per book (lib/phanpha.mjs, lib/phanphapub.mjs);
//   2. miimai (miimaiapp.com, no robots.txt): later Thai volumes of the same titles (lib/miimaimerge.mjs).
import { runPhanphaPublisher } from './lib/phanphapub.mjs';
import { addMiimai } from './lib/miimaimerge.mjs';

const publisherRe = /boomtown|บูมทาวน์/i;
await runPhanphaPublisher({
  key: 'boomtown',
  publisher: 'Boomtown',
  slugs: ['Boomtown-Commix'],
  publisherRe,
  defaultType: 'manga',
  notes: ['Boomtown ISBNs run 978-616-7875-00 to -27 (title numbers 00-27, about 28 books); the archived shop pages show 20 of them'],
  extra: async (kit, series) => (await addMiimai({ kit, key: 'boomtown', series, publisherRe })).series,
});
