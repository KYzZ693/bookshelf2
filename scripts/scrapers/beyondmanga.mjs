#!/usr/bin/env node
// Beyond Manga (บียอนด์ มังงะ) - small licensed-manga publisher, first titles at the 2016 book fair.
//
// Usage:
//   node scripts/scrapers/beyondmanga.mjs                          crawl (cached) and write scripts/data/beyondmanga.json
//   node scripts/scrapers/beyondmanga.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/beyondmanga.mjs --max 5                  only the first 5 products
//   node scripts/scrapers/beyondmanga.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// No own site or shop (Facebook only). Source: Naiin's publisher page for Beyond Manga (/publisher/005573)
// and its product pages, plus Phanpha's publisher page https://www.phanpha.com/cartoon/Beyond-Manga---บียอนด์-มังงะ
// (listing, RSS feed, item pages), all read from the Internet Archive's copies (lib/naiinarchive.mjs, lib/phanpha.mjs).
import { runNaiinPublisher } from './lib/naiinpub.mjs';
import { addPhanpha } from './lib/phanphapub.mjs';

// Naiin spells some series differently from volume to volume (typos): series stem -> the spelling used
// by most volumes.
const STEM_FIX = {
  'ขบวนเล่าร้อยอสูร': 'ขบวนล่าร้อยอสูร',
  'เข้าใจเรื่องอายุกรรมทางจิตเวช ด้วยมังงะ': 'เข้าใจเรื่องอายุรกรรมทางจิตเวช ด้วยมังงะ',
  'เข้าใจเรื่องอายุกรรมทางจิตเวชด้วยมังงะ': 'เข้าใจเรื่องอายุรกรรมทางจิตเวช ด้วยมังงะ',
  'เข้าใจเรื่องอายุรกรรมทางจิตเวชฯ': 'เข้าใจเรื่องอายุรกรรมทางจิตเวช ด้วยมังงะ',
  'อย่ามาแย่ง! ข้าวกล่องเมื้อเที่ยงของผมนะ': 'อย่ามาแย่ง ข้าวกล่องมื้อเที่ยงของผมนะ',
};
// ISBNs already on prod under DEX (checked read-only 2026-12-07): not imported again.
const ON_DEX = new Set(['9786168076033', '9786168076026']);
// Naiin product id -> volume, for titles that carry no number (inferred: see warnings).
const VOLUME_FIX = { 221609: 3 };

await runNaiinPublisher({
  key: 'beyondmanga',
  publisher: 'Beyond Manga',
  naiinIds: ['005573'],
  publisherRe: /beyond|บียอนด์/i,
  defaultType: 'manga',
  seriesFix: (it, p) => ({ stem: STEM_FIX[p.stem], volume: VOLUME_FIX[it.id] }),
  // archived Phanpha Beyond-Manga pages: volumes Naiin did not show, empty fields by ISBN
  extra: async (kit, series) => {
    const r = await addPhanpha({ kit, key: 'beyondmanga', series, slugs: ['Beyond-Manga'], publisherRe: /beyond|บียอนด์/i, defaultType: 'manga', fuzzy: true });
    // The Phanpha title "NieR : Automata ฉบับย่อ" was split at the colon: the series became just "ฉบับย่อ".
    for (const s of r.series) if (s.title === 'ฉบับย่อ' && s.books.some((b) => /NieR/i.test(b.title))) { s.title = 'NieR : Automata ฉบับย่อ'; s.ref = 'beyondmanga:series:nier-automata-ฉบับย่อ'; kit.warn('series "ฉบับย่อ" renamed to its full title "NieR : Automata ฉบับย่อ"'); }
    // Coordinator decision (2026-12-07): both ISBNs are already on DEX books on prod, so they are not imported again here.
    let dropped = 0;
    for (const s of r.series) { const n = s.books.length; s.books = s.books.filter((b) => !ON_DEX.has(b.isbn)); dropped += n - s.books.length; }
    kit.warn(`${dropped} books dropped: ISBN ${[...ON_DEX].join(', ')} are already on prod under DEX`);
    return { ...r, series: r.series.filter((s) => s.books.length) };
  },
  notes: [
    `Series merged over Naiin spelling differences: ${Object.entries(STEM_FIX).map(([a, b]) => `"${a}" -> "${b}"`).join('; ')}`,
    'ISBN 9786168076033 (การแปลงโฉม ภาคผิวสวยสกินแคร์) and 9786168076026 (อายุรกรรมทางจิตเวช เล่ม 3) are also in scripts/data/dex.json (from the yumeyaclub.com shop); Naiin names Beyond Manga as their publisher and the whole 978-616-8076 run is Beyond\'s, so they were dropped here (already on prod under DEX)',
    'เสียงกระซิบรักจากคนข้างห้อง: Naiin product 221609 has no volume number; set to 3 (inferred: vols 1, 2 and 4 are listed, the product id falls between vol 2 and vol 4)',
  ],
});
