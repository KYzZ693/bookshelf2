#!/usr/bin/env node
// Nida Publishing (นิดาพับลิชชิ่ง) with its light-novel label PENTO (เพนโตะ) - best-effort catalog of
// an inactive Thai manga / light-novel publisher (~2014-2019). PENTO books are kept under Nida.
//
// Usage:
//   node scripts/scrapers/nida.mjs                          crawl (cached) and write scripts/data/nida.json
//   node scripts/scrapers/nida.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/nida.mjs --max 5                  read only the first 5 item pages / titles
//   node scripts/scrapers/nida.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// Nida has only a Facebook page. Sources:
//   1. archived copies (web.archive.org) of Phanpha's publisher pages
//      https://www.phanpha.com/cartoon/Nida---นิดาพับลิชชิ่ง and https://www.phanpha.com/cartoon/PENTO
//      with their RSS feeds (lib/phanpha.mjs, lib/phanphapub.mjs);
//   2. miimai (miimaiapp.com, no robots.txt): Thai volumes of the same titles (lib/miimaimerge.mjs).
import { runPhanphaPublisher } from './lib/phanphapub.mjs';
import { addMiimai } from './lib/miimaimerge.mjs';

const publisherRe = /nida|นิดา|pento|เพนโตะ/i;
const pento = new Set();

// Titles Phanpha writes in ways the generic parser cannot read (checked by hand against the item pages).
function FIX(it, p) {
  const t = it.title ?? '';
  if (/AA \(Alpha Alternative\) Edition/i.test(t))
    return { stem: 'แก๊งป่วน ก๊วนโคม่า', volume: null, edition: 'special', notes: 'AA (Alpha Alternative) Edition + Drama CD RIN STORY', title: 'แก๊งป่วน ก๊วนโคม่า AA (Alpha Alternative) Edition + Drama CD RIN STORY' };
  if (/^AKOMA\s*-\s*0\b/i.test(t)) return { stem: 'AKOMA/0 เก๋ามาตั้งแต่รุ่นพ่อ', volume: null, type: 'light_novel', original_title: 'AKOMA/0' };
  if (/อลวนวุ่นรักสาวคอสเพลย์/.test(t)) return { stem: 'อลวนวุ่นรักสาวคอสเพลย์', original_title: 'Cos-Chu' };
  // "เพราะชั้นจนไงล่ะ variety" (no number) is volume 1 of "เพราะชั้นจนไงล่ะ variety เล่ม 02"
  if (/^เพราะชั้นจนไงล่ะ/.test(t)) return { stem: 'เพราะชั้นจนไงล่ะ', volume: p.volume ?? 1, original_title: 'variety' };
  if (/\(นิยาย\)/.test(t)) return { stem: p.stem.replace(/\s*\(นิยาย\)\s*/, ''), type: 'light_novel' };
  if (/HARD•NERD•DADDY/i.test(t)) return { stem: 'ป๊ะป๋า•พันธุ์•เนิร์ด HARD•NERD•DADDY —ทำงานเข้า! โอตาคุ!!—', volume: p.volume ?? 1 };
  return null;
}

await runPhanphaPublisher({
  key: 'nida',
  publisher: 'Nida Publishing',
  slugs: ['Nida', 'PENTO'],
  publisherRe,
  defaultType: 'manga',
  notes: [
    'เพราะชั้นจนไงล่ะ: the item listed without a number is taken as volume 1 (inferred)',
    'PENTO: its archived Phanpha pages listed no item of their own; any PENTO book Phanpha filed under Nida is included here, unmarked',
  ],
  seriesFix: (it, p) => {
    const fix = FIX(it, p);
    if (it.slugs?.includes('PENTO') || /pento|เพนโตะ/i.test(it.publisher ?? '')) pento.add(fix?.stem ?? p.stem);
    return fix;
  },
  extra: async (kit, series) => {
    const out = (await addMiimai({ kit, key: 'nida', series, publisherRe })).series;
    if (pento.size) kit.warn(`PENTO label (kept under Nida Publishing as decided): ${[...pento].join('; ')}`);
    return out;
  },
});
