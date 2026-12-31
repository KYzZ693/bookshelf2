#!/usr/bin/env node
// TKO Comics (ทีเคโอคอมิกส์) - best-effort catalog of an inactive Thai manga label (~2007-2013).
//
// Usage:
//   node scripts/scrapers/tko.mjs                          crawl (cached) and write scripts/data/tko.json
//   node scripts/scrapers/tko.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/tko.mjs --max 5                  look up only the first 5 titles
//   node scripts/scrapers/tko.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// TKO has no site or shop. Sources (robots read 2026-12-07):
//   1. series list: B&b Comic Center "รวมรายชื่อหนังสือการ์ตูน ค่าย TKO" (retailer stock list, last updated
//      5 Aug 2016) https://www.bbcomiccenter.com/tko-comic-list/  robots: "Disallow: /wp-admin/" only;
//   2. per title: miimai (miimaiapp.com; no robots.txt): Thai title, romaji title, author, Thai volume count,
//      synopsis, volume list - only titles whose miimai publisher is "TKO";
//   3. archived copies (web.archive.org) of Phanpha's publisher page https://www.phanpha.com/cartoon/TKO-Comics
//      (listing pages 2011-2021, RSS feeds) and item pages (lib/phanpha.mjs): ISBN, list price (no synopsis: cr-5)
//      and author for the volumes it showed, matched by series title and volume; books miimai lacks are added.
// No date or cover is taken (Phanpha image URLs go to cover_candidates for stage 3).
import { createRestKit } from './lib/rest.mjs';
import { decodeEntities, clean } from './lib/kit.mjs';
import { summarize } from './lib/catalog.mjs';
import { buildFromSeeds } from './lib/seedbuild.mjs';
import { addPhanpha } from './lib/phanphapub.mjs';
import { mergeVariants } from './lib/variants.mjs';

const KEY = 'tko';
const PUBLISHER = 'TKO';
const LIST_URL = 'https://www.bbcomiccenter.com/tko-comic-list/';
const kit = createRestKit({ key: KEY, publisher: PUBLISHER });

// Extra search words for list titles that miimai spells differently (checked by hand).
const QUERY_HINTS = {
  'อิคิงามิ สาส์น สั่ง ตาย': ['อิคิงามิ'],
  'Red Graden': ['Red Garden', 'เรดการ์เดน'],
  'Giga Tokyo Toy Box ไอ้หนุ่มพันธุ์เกม ภาค2': ['Giga Tokyo Toy Box', 'ไอ้หนุ่มพันธุ์เกม'],
  'Tokyo Toy Box ไอ้หนุ่มพันธุ์เกม': ['Tokyo Toy Box', 'ไอ้หนุ่มพันธุ์เกม'],
  'โอตสึ อิจิ เดอะซีรี่ส์ ลำดับที่ 2 (โทรศัพท์สลับมิติ)': ['โอตสึ อิจิ', 'โทรศัพท์สลับมิติ'],
  'โอตสึ อิจิ เดอะซีรี่ส์ ลำดับที่ 3 (บาดแผล)': ['โอตสึ อิจิ', 'บาดแผล'],
  'Cherry หนุ่มบ้านนา กับ นางฟ้าจอมเปิ่น': ['เชอร์รี่ หนุ่มบ้านนา', 'เชอร์รี่'],
  'ซีรี่ส์นักฉายภาพมายา ภาพจากใจ ส่งให้เธอ': ['นักฉายภาพมายา', 'ภาพจากใจ ส่งให้เธอ', 'ภาพจากใจ'],
};

function parseList(html) {
  const start = html.indexOf('ขณะนี้มีทั้งหมด');
  const end = html.indexOf('</div>', html.indexOf('storycontent', start - 5000) > 0 ? start : 0);
  const body = html.slice(start, html.indexOf('Posted under', start) > 0 ? html.indexOf('Posted under', start) : end);
  const lines = body
    .replace(/<del>([\s\S]*?)<\/del>/g, '$1')
    .replace(/<em>\s*หมดแล้วค่า\s*<\/em>/g, '')
    .split(/<br\s*\/?>|<\/p>/i)
    .map((l) => clean(decodeEntities(l.replace(/<[^>]+>/g, ' '))))
    .filter(Boolean)
    .filter((l) => !/ขณะนี้มีทั้งหมด|^\(|อัพเดท|ที่มีในร้าน/.test(l));
  return [...new Set(lines)];
}

async function main() {
  kit.status({ doing: 'Reading the B&b TKO series list', series: null }, true);
  const html = await kit.getText(LIST_URL);
  if (!html) throw new Error(`series list not available: ${LIST_URL}`);
  const titles = parseList(html);
  console.log(`B&b list: ${titles.length} titles`);
  const seeds = titles.map((t) => ({ title: t, queries: QUERY_HINTS[t] ?? [] }));

  const built = await buildFromSeeds({ kit, key: KEY, seeds, publisherRe: /^TKO\b/i, defaultType: 'manga', status: kit.status });
  const { found, missing } = built;
  // 3. archived Phanpha TKO pages: ISBN, list price for the same volumes (no synopsis: cr-5); books miimai lacks
  const ph = await addPhanpha({ kit, key: KEY, series: built.series, slugs: ['TKO-Comics'], publisherRe: /tko|ทีเคโอ/i, defaultType: 'manga', fuzzy: true, itemPages: false,
    // Phanpha puts the author in one title: "เอมิล โครนิเคิล ออนไลน์ Asaga ภาค เดลต้า ซาก้า"
    seriesFix: (it, p) => (/\sAsaga\s/.test(p.stem ?? '') ? { stem: p.stem.replace(/\s+Asaga(?=\s)/, '') } : null) });
  const series = mergeVariants(ph.series, { warn: kit.warn });
  // Phanpha titles "Specialite du Chef Mitsuboshi ..." contain the word "special": regular volumes, not a special edition.
  for (const s of series) for (const b of s.books) if (b.edition_type === 'special' && /^Specialite du Chef/i.test(b.title) && !b.bonus_items?.length) b.edition_type = 'regular';
  // Fumble 5 is the one-shot "ผู้กล้าบ้าบ๊อง" (Phanpha: เล่มเดียวจบ); the miimai-only row of that title has no ISBN, price or volume: dropped as a duplicate.
  const fumble = series.find((s) => s.title === 'Fumble');
  const dupIdx = series.findIndex((s) => s.title === 'ผู้กล้าบ้าบ๊อง' && s.books.length === 1 && !s.books[0].isbn);
  if (fumble && dupIdx >= 0) { series.splice(dupIdx, 1); kit.warn('dropped miimai-only row ผู้กล้าบ้าบ๊อง (no ISBN, price or volume): same one-shot as Fumble vol 5 (Phanpha: เล่มเดียวจบ)'); }
  // Coordinator rule (2026-12-07): miimai is a fan database, so none of its synopses are kept (catalog facts only).
  let droppedSynopses = 0;
  for (const s of series) for (const b of s.books) if (b.synopsis) { b.synopsis = null; droppedSynopses++; }
  kit.warn(`synopses: ${droppedSynopses} synopses from miimai (fan database) were dropped; TKO books carry catalog facts only`);

  kit.warn('Source of titles: B&b Comic Center stock list (2016) - a retailer list, so TKO titles it never stocked are missing');
  kit.warn('Volumes, authors and synopses come from miimai (user-maintained collector database, ~2015-2019): volume counts are the Thai volumes miimai knew of, not checked against the books');
  for (const m of missing) kit.warn(`not found on miimai, left out: ${m.title} (${m.reason})`);

  const summary = summarize(series, { list_titles: titles.length, matched_on_miimai: found.length, not_found: missing.length });
  await kit.writeOutput({
    publisher: PUBLISHER,
    key: KEY,
    source: LIST_URL,
    sources: [LIST_URL, 'https://miimaiapp.com/', ...ph.pagesRead],
    generated_at: new Date().toISOString(),
    summary,
    warnings: kit.warnings,
    matched: found,
    cover_candidates: ph.coverCandidates,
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
