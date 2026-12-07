// Builder for publishers whose only listing is an archived Naiin publisher page (lib/naiinarchive.mjs).
// Products -> series by title stem + volume number; ISBN, list price, writer / translator
// from the archived product page when it was archived.
//
// Covers: storage.naiin.com answers 403 to robots.txt, so no Naiin image is fetched or verified;
// cover_url stays null. Coordinator decision (cr-4, 7 Dec): Naiin archives are used for catalog facts only
// (title, volume, ISBN, credits, price); no synopsis and no cover URL is taken from them.
import { clean, normKey } from './kit.mjs';
import { arabic, findVolume, RANGE_RE, bookRow, SeriesSet } from './catalog.mjs';
import { publisherProducts, productDetail } from './naiinarchive.mjs';

const TYPE_TAG_RE = /\s*\((?:Mg|MG|mg|LN|Ln|ln|การ์ตูน|มังงะ|นิยาย|Novel|novel|Comic|comic|ฉบับการ์ตูน)\)\s*/g;

/** { stem, volume, edition, notes, type_hint } from a Naiin product name. */
export function parseNaiinTitle(name) {
  let t = clean(arabic(name)) ?? '';
  let type_hint = null;
  if (/\((?:Mg|การ์ตูน|มังงะ|Comic|ฉบับการ์ตูน)\)|\)\s*Mg$/i.test(t)) type_hint = 'manga';
  else if (/\(LN\)|\)\s*LN$/i.test(t)) type_hint = 'light_novel';
  t = clean(
    t
      .replace(TYPE_TAG_RE, ' ')
      .replace(/\(\s*(?:เล่ม\s*)?จบ\s*\)/g, ' ')
      .replace(/(?<=[)\s])(?:Mg|LN)$/i, ' ')
      .replace(/(^|\s)ต\.\s*(\d+)/, '$1ตอนที่ $2')
      // Dango Manga's short forms: "...ดาบเวทฯ ล.1" (ล. = เล่ม), "(เล่มเดียวจบ)" cut to "(เล่มเดียวจ"
      .replace(/(^|\s|ฯ)ล\.\s*(\d+)/, '$1 เล่ม $2')
      .replace(/\s*\(เล่มเดียวจ[^)]*\)?\s*$/, ' ')
      // Phanpha's JBOOK form "โชเน็น อนเมียวจิ จอมเวทปราบมาร [01] ตอน ล่าเงามรณะ"
      .replace(/\s\[(\d{1,3})\](?=\s|$)/, ' เล่ม $1'),
  ) ?? '';
  let edition = 'regular';
  const notes = [];
  if (/box\s?set|boxset|บ็อกซ์เซ็ต|บ๊อกซ์เซ็ต|\bset\b|ชุด\s*\d+\s*เล่ม/i.test(t)) edition = 'boxset';
  else if (/limited|ลิมิเต็ด/i.test(t)) edition = 'limited';
  else if (/special|ฉบับพิเศษ|พิมพ์พิเศษ/i.test(t)) edition = 'special';
  const range = t.match(RANGE_RE) ?? t.match(/\s(\d+)\s*[-–]\s*(\d+)\s*(?:\(จบ\)|จบ)?\s*$/);
  if (range) {
    if (edition === 'regular') edition = 'boxset';
    notes.push(`เล่ม ${range[1]}-${range[2]}`);
    return { stem: clean(t.slice(0, range.index).replace(/[\s:,-]+$/, '')) ?? t, volume: null, edition, notes, type_hint };
  }
  const v = findVolume(t);
  if (v) {
    // The text after the marker is the volume's own subtitle ("ตอนที่ 31 ปีศาจฆาตกร"): not part of the series.
    const before = clean(t.slice(0, v.index).replace(/[\s:,-]+$/, ''));
    const after = clean(t.slice(v.index + v.length).replace(/\(จบ\)|^\s*จบ\b/g, ' ').replace(/^[\s:,-]+|[\s:,-]+$/g, ''));
    return { stem: before || after || t, volume: v.volume, edition, notes, subtitle: before ? after || null : null, type_hint };
  }
  const tail = t.match(/^(.*\S)\s+(\d{1,3}(?:\.\d)?)\s*(?:\(จบ\)|จบ)?$/);
  if (tail && !/^\d+$/.test(tail[1])) return { stem: clean(tail[1].replace(/[\s:,-]+$/, '')), volume: Number(tail[2]), edition, notes, type_hint };
  // "คินดะอิจิยอดนักสืบ 32 ภ.ปฐมบท กระดิ่งลม": series, number, the volume's own title.
  const mid = t.match(/^(\D*[^\d\s])\s+(\d{1,3})\s+(\D.*)$/);
  if (mid) return { stem: clean(mid[1].replace(/[\s:,-]+$/, '')), volume: Number(mid[2]), edition, notes, subtitle: clean(mid[3]), type_hint };
  return { stem: clean(t.replace(/\(จบ\)/g, ' ')) ?? t, volume: null, edition, notes, type_hint };
}

/** Naiin category -> our series type. */
export function typeOfCategory(cat, hint) {
  if (hint) return hint;
  const c = String(cat ?? '');
  if (/ไลท์โนเวล|light novel/i.test(c)) return 'light_novel';
  if (/การ์ตูน|มังงะ|comic|manga/i.test(c)) return 'manga';
  if (/นิยาย|วรรณกรรม|fiction|novel|เรื่องสั้น/i.test(c)) return 'novel';
  if (/artbook|อาร์ตบุ๊ค/i.test(c)) return 'artbook';
  return null;
}

/**
 * Builds series from archived Naiin publisher pages.
 *   publisherIds: Naiin publisher ids; publisherRe: data-pub / product publisher must match
 *   seriesFix(product, parsed) -> optional { stem, volume, type } overrides
 */
export async function buildFromNaiin({ kit, key, publisherIds, publisherRe, defaultType = 'manga', seriesFix = () => null, details = true, status = () => {} }) {
  const set = new SeriesSet(key);
  const coverCandidates = {};
  const listed = new Map();
  const pagesRead = [];
  for (const pid of publisherIds) {
    status({ doing: `Reading archived Naiin publisher page ${pid}`, series: null });
    const { items, pages } = await publisherProducts(kit, pid);
    pagesRead.push(...pages);
    for (const [id, it] of items) if (!listed.has(id)) listed.set(id, it);
  }
  if (!pagesRead.length) kit.warn(`no archived copy of Naiin publisher page(s) ${publisherIds.join(', ')}`);
  let n = 0;
  const others = [];
  for (const it of listed.values()) {
    if (n >= kit.MAX) break;
    n++;
    if (it.pub && !publisherRe.test(it.pub)) {
      others.push(`${it.name} (${it.pub})`);
      continue;
    }
    status({ doing: `Reading archived Naiin product pages (${n}/${listed.size})`, series: it.name });
    const d = details ? await productDetail(kit, it.id) : null;
    if (d?.publisher && !publisherRe.test(d.publisher)) {
      others.push(`${it.name} (product page publisher ${d.publisher})`);
      continue;
    }
    // some Naiin names carry invisible control characters (U+007F seen): dropped
    const name = (d?.title || it.name || '').replace(/[\u0000-\u001f\u007f-\u009f​-‍﻿]/g, '');
    const p = parseNaiinTitle(name);
    const fix = seriesFix(it, p) ?? {};
    const type = fix.type ?? (/photo\s?book|โฟโต้บุ๊ก|travel|journey|cookbook/i.test(name) ? 'other' : null) ?? typeOfCategory(it.cat, p.type_hint) ?? defaultType;
    const stem = fix.stem ?? p.stem;
    const volume = fix.volume !== undefined ? fix.volume : p.volume;
    const s = set.get(stem, type);
    const ref = `${key}:naiin-${it.id}`;
    const synopsis = null; // cr-4: never from Naiin
    s.books.push(
      bookRow({
        ref,
        title: volume != null && p.edition === 'regular' ? clean(`${stem} เล่ม ${volume} ${fix.stem ? '' : p.subtitle ?? ''}`) : clean(name.replace(TYPE_TAG_RE, ' ')),
        volume_number: volume,
        item_type: type,
        edition_type: p.edition,
        edition_notes: p.notes.length ? p.notes.join('; ') : null,
        synopsis,
        price: d?.price ?? null, // listing data-price is the discounted sale price: not used
        isbn: d?.isbn ?? null,
        product_url: `https://www.naiin.com/product/detail/${it.id}`,
        authors: d?.writers?.length ? d.writers : it.writer ? [it.writer] : [],
        translators: d?.translators ?? [],
      }),
    );
    // cr-4: no Naiin cover URL is kept, so coverCandidates stays empty here
    if (!d) kit.warn(`${name}: product page never archived; title and author only (${ref})`);
  }
  if (others.length) kit.warn(`left out ${others.length} item(s) of other publishers on the page: ${others.slice(0, 10).join('; ')}`);
  return { series: set.finish(), coverCandidates, listed: listed.size, pagesRead };
}
