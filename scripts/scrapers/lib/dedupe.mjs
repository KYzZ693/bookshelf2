// Drops books another data file already has (same ISBN, or same series title + volume), so an
// imprint collected under its own key (jamsailn, eln) does not repeat rows of scripts/data/jamsai.json.
// The other file is only read.
import fs from 'node:fs';
import path from 'node:path';
import { normKey } from './kit.mjs';
import { SCRIPTS_DIR } from './kit.mjs';

export function dropKnown({ kit, series, dataKey }) {
  const file = path.join(SCRIPTS_DIR, 'data', `${dataKey}.json`);
  if (!fs.existsSync(file)) return series;
  const other = JSON.parse(fs.readFileSync(file, 'utf8'));
  const isbns = new Set();
  const vols = new Set();
  const titles = new Set();
  for (const s of other.series ?? []) {
    titles.add(normKey(s.title));
    for (const b of s.books ?? []) {
      if (b.isbn) isbns.add(b.isbn);
      vols.add(`${normKey(s.title)}|${b.volume_number ?? ''}`);
      titles.add(normKey(b.title));
    }
  }
  const dropped = [];
  const out = [];
  for (const s of series) {
    const keep = s.books.filter((b) => {
      const hit = (b.isbn && isbns.has(b.isbn)) || vols.has(`${normKey(s.title)}|${b.volume_number ?? ''}`) || titles.has(normKey(b.title));
      if (hit) dropped.push(b.title);
      return !hit;
    });
    if (keep.length) out.push({ ...s, books: keep });
  }
  if (dropped.length) kit.warn(`left out ${dropped.length} book(s) already in scripts/data/${dataKey}.json (same ISBN or title + volume): ${dropped.slice(0, 12).join('; ')}${dropped.length > 12 ? '; ...' : ''}`);
  return out;
}
