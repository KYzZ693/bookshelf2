#!/usr/bin/env node
// Hachi Comics (ฮาจิ) - best-effort catalog of a small, inactive Thai comics label: Studio Ghibli film
// comics (ISBN 974-9344-xxx, ~2005) and Korean manhwa (ISBN 978-616-7819-xxx, ~2013).
//
// Usage:
//   node scripts/scrapers/hachi.mjs                          crawl (cached) and write scripts/data/hachi.json
//   node scripts/scrapers/hachi.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/hachi.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// Hachi has no site, shop or social page that we could find. Its only trace is two publisher entries on
// Phanpha ("Hachi Comics - ฮาจิ", "Hachi Comic"); this reads the archived copies (web.archive.org) of
// https://www.phanpha.com/cartoon/Hachi-Comic* (listing pages, RSS feeds) and of the item pages
// (lib/phanpha.mjs, lib/phanphapub.mjs).
import { runPhanphaPublisher } from './lib/phanphapub.mjs';

await runPhanphaPublisher({
  key: 'hachi',
  publisher: 'Hachi',
  slugs: ['Hachi-Comic'],
  publisherRe: /hachi|ฮาจิ/i,
  defaultType: 'manga',
  // The Cat Returns is listed as "The Cat Returns เล่ม 1" and as "The Cat Returns เดอะ แคท รีเทินร์ส เล่ม 01 - 04"
  seriesFix: (it) => (/cat returns/i.test(it.title ?? '') ? { stem: 'เดอะ แคท รีเทินร์ส', original_title: 'Neko no Ongaeshi (The Cat Returns)' } : null),
  notes: [
    'Hachi Comics identified from Phanpha only: Ghibli film comics (Howl\'s Moving Castle, The Cat Returns, 4 volumes each + box sets) and Korean manhwa (Beast 9, ENT.); the label had no other source',
    'The Cat Returns volumes have no ISBN on Phanpha; author credit "HAYAO MIYASAKI" is spelled as Phanpha wrote it',
  ],
});
