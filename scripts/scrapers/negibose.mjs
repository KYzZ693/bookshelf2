#!/usr/bin/env node
// Negibose Comics (เนกิโบเซะ) - best-effort catalog of the small Thai manga line of Negibose, the
// Bangkok event company behind Comic Party Thailand (~2004-2010).
//
// Usage:
//   node scripts/scrapers/negibose.mjs                          crawl (cached) and write scripts/data/negibose.json
//   node scripts/scrapers/negibose.mjs --offline                rebuild from the on-disk cache only
//   node scripts/scrapers/negibose.mjs --status opus-find-rest  write .pipeline/agents/opus-find-rest.json
//
// Negibose has no shop or book list: negibose.jp (archived) is about its events only, negibose.com is an
// unrelated site, and no Phanpha / Naiin publisher page for it is archived. The only source is miimai
// (miimaiapp.com, no robots.txt), which lists 4 titles under publisher "Negibose"; they were found by
// searching miimai for the anime-era titles such a company licensed (the probes are cached).
import { runSeedPublisher } from './lib/seedpub.mjs';

await runSeedPublisher({
  key: 'negibose',
  publisher: 'Negibose',
  seeds: [
    { title: 'อาสึมังกะไดโอ โรงเรียนป่วนนักเรียนเป๋อ', queries: ['Azumanga'] },
    { title: 'พลีสทีชเชอร์สอนนักรักซะ', queries: ['Onegai Teacher', 'Onegai'] },
    { title: 'แฝดรักอลเวง', queries: ['Onegai Twin', 'Onegai'] },
    { title: 'พลพรรคป่วน ก๊วนการ์ตูน', queries: ['Comic Party'] },
  ],
  publisherRe: /negibose|เนกิ/i,
  defaultType: 'manga',
  source: 'https://miimaiapp.com/',
  notes: [
    'Only 4 Negibose titles could be found (miimai searches for about 30 likely titles); the real list is probably longer (recon estimated ~20 titles)',
  ],
});
