// Merges series that are one title written several ways by a shop: truncated with "ฯ", cut short,
// with or without a "-subtitle", or with a one-word typo ("ถ้าใจฉันฮีโร่" / "ถ้าใจฉันเป็นฮีโร่").
// Two series of the same type merge when, after dropping "ฯ" / "ล." and spaces, one title starts with
// the other (at least 8 letters), or they share a common start of at least 80% of the shorter title
// (at least 12 letters) - and their regular volume numbers do not collide.
import { normKey, clean } from './kit.mjs';

const base = (t) => normKey(String(t ?? '').replace(/ฯ.*$/, '').replace(/\s+ล\.?\s*\d*$/, '').replace(/\s+-.*$/, ''));
const commonStart = (a, b) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};

export function mergeVariants(series, { warn = () => {}, volumeTitle = (title, n) => `${title} เล่ม ${n}` } = {}) {
  const out = [...series];
  const merged = [];
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        if (a.series_type !== b.series_type) continue;
        const ka = base(a.title);
        const kb = base(b.title);
        const short = Math.min(ka.length, kb.length);
        const cs = commonStart(ka, kb);
        // a side series ("... S", "... 2", "... ex") is not a spelling variant
        const rest = (ka.length > kb.length ? ka : kb).slice(short);
        const prefix = short >= 8 && cs === short && !/^[a-z0-9]{1,3}$/.test(rest);
        const near = short >= 12 && cs >= 12 && cs / short >= 0.8;
        if (!prefix && !near) continue;
        const vols = (s) => s.books.filter((x) => x.edition_type === 'regular' && x.volume_number != null).map((x) => x.volume_number);
        const va = vols(a);
        if (vols(b).some((v) => va.includes(v))) continue;
        // keep the fuller spelling: more books, then no "ฯ", then the longer title
        const score = (s) => s.books.length * 1000 + (/ฯ|\sล\.?\s*\d*$/.test(s.title) ? 0 : 500) + s.title.length;
        const [keep, drop] = score(a) >= score(b) ? [a, b] : [b, a];
        const title = clean(keep.title.replace(/\s+ล\.?\s*\d*$/, ''));
        keep.title = title;
        for (const x of drop.books) {
          if (x.edition_type === 'regular' && x.volume_number != null) x.title = volumeTitle(title, x.volume_number);
          keep.books.push(x);
        }
        if (!keep.original_title && drop.original_title) keep.original_title = drop.original_title;
        for (const g of drop.genres ?? []) if (!keep.genres.includes(g)) keep.genres.push(g);
        keep.books.sort((x, y) => (x.volume_number ?? 1e9) - (y.volume_number ?? 1e9) || x.ref.localeCompare(y.ref, undefined, { numeric: true }));
        merged.push(`"${drop.title}" -> "${title}"`);
        out.splice(out.indexOf(drop), 1);
        changed = true;
        break outer;
      }
    }
  }
  if (merged.length) warn(`merged ${merged.length} title spelling variant(s) into one series each: ${merged.join('; ')}`);
  return out;
}
