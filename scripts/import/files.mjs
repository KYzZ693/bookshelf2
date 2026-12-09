// File-based adapter: imports a publisher catalog that a scraper already wrote to
// scripts/data/<key>.json (see scripts/scrapers/<key>.mjs). Nothing is downloaded here.
//
//   node scripts/import.mjs --publisher=tama --dry-run     read the file, normalise, write a preview
//   node scripts/import.mjs --publisher=files --dry-run    every ready file-based publisher
//
// The file has the same shape the network adapters return from collect():
//   { publisher, key, source, generated_at, summary, warnings, series: [ { ref, title, original_title,
//     series_type, genres, books: [...], merchandise: [...] } ] }
//
// At load time the data goes through SAFE normalisation (see normalizeFile): values the database would
// reject or mangle are repaired or dropped, and every change is counted in `warnings`; every row that
// is dropped is counted in `skipped` with a reason. Nothing is clamped silently.
//
// import_catalog() creates a publisher that does not exist yet (case-insensitive name match), so the
// name below only has to be spelled the way the owner wants it to appear in the catalog.
import fs from 'node:fs'
import path from 'node:path'
import { ALL_TYPES, ROOT, coverOverrides, decode, fail, htmlToText, norm, normalizeCredit, normalizeGenres, squash, stripShopNotice } from './core.mjs'

export const DATA_DIR = process.env.BOOKSHELF_DATA_DIR || path.join(ROOT, 'scripts', 'data')

/** Publisher name per file key. It must match `publisher` in the file (case-insensitive). */
export const PUBLISHERS = {
  amarin: 'Amarin',
  bitomo: 'BiTOMO Manga',
  burapat: 'Burapat',
  dex: 'DEX',
  firstpagepro: 'First Page Pro',
  giftbook: 'Gift Book',
  hongsamut: 'Hongsamut',
  jamsai: 'Jamsai',
  sataporn: 'Satapornbooks',
  siaminter: 'Siam Inter Comics',
  tama: 'TAMA STUDIO',
  zenshu: 'Zenshu',
  bongkoch: 'Bongkoch',
  vibulkij: 'Vibulkij',
  palo: 'Palo Publishing',
  punica: 'Punica',
  salmonbooks: 'SALMON BOOKS',
  tmcx: 'Tomorrow Comix',
  p13357: '13357 Publishing',
  animatejma: 'animate JMA',
  cloverbook: 'Clover Book',
  firstlovepro: 'FirstLove Pro',
  lilyhouse: 'Lily House',
  // levon: not imported. Its 5 series were already on the site under Amarin; on 2026-12-07 the owner had them
  // moved to "Levon Publishing" and scripts/data/levon.json only supplied their ISBNs (.pipeline/tmp/levon-move.sql).
  ned: 'NED Comics',
  tko: 'TKO',
  mangahouse: 'Manga House',
  talent1: 'Talent1',
  beyondmanga: 'Beyond Manga',
  dangomanga: 'Dango Manga',
  boomtown: 'Boomtown',
  negibose: 'Negibose',
  nida: 'Nida Publishing',
  hachi: 'Hachi',
  jamsailn: 'Jamsai', // Jamsai light-novel line, imports under the existing publisher
  eln: 'Jamsai', // Enter Light Novel (Jamsai / Enter Books), same publisher
  jbook: 'JBOOK',
  seed: 'SE-ED',
}
export const INTERIM = new Set() // file publishers whose data is still being written: dry runs only (none right now)

const SERIES_TYPES = ['light_novel', 'manga', 'novel', 'artbook', 'other'] // public.book_format
const EDITION_TYPES = ['regular', 'special', 'limited', 'exclusive', 'boxset', 'other'] // public.edition_type
const MERCH_TYPES = ['acrylic_stand', 'poster', 'keychain', 'figure', 'art_collection', 'postcard', 'bookmark', 'tapestry', 'art_print', 'character_goods', 'collectible', 'other'] // public.merch_type

// ---------------------------------------------------------------------------
// Normalisation helpers (pure; tested in supabase/tests/files-adapter.mjs)
// ---------------------------------------------------------------------------
const HAS_TAG = /<\/?[a-z][a-z0-9]*(?:\s[^<>]*)?\/?>|<!--/i
const HAS_ENTITY = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i
const isBlank = (v) => v == null || (typeof v === 'string' && v.trim() === '')

// Named entities core.decode() does not know (it also lower-cases names, so "Uuml" needs its own entry).
const EXTRA_ENTITIES = {
  hearts: '♥', spades: '♠', clubs: '♣', diams: '♦', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', pi: 'π', omega: 'ω',
  Uuml: 'Ü', uuml: 'ü', Auml: 'Ä', auml: 'ä', Ouml: 'Ö', ouml: 'ö', szlig: 'ß', eacute: 'é', Eacute: 'É', egrave: 'è', agrave: 'à', aacute: 'á',
  iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', ccedil: 'ç', deg: '°', hellip: '…', laquo: '«', raquo: '»', infin: '∞', rarr: '→', larr: '←',
}
const decodeExtra = (s) => s.replace(/&([A-Za-z][A-Za-z0-9]*);/g, (m, n) => EXTRA_ENTITIES[n] ?? m)

function stripMarkup(s) {
  let changed = false
  for (let i = 0; i < 2 && (HAS_TAG.test(s) || HAS_ENTITY.test(s)); i++) {
    s = decodeExtra(s)
    s = HAS_TAG.test(s) ? htmlToText(s) : decode(s)
    changed = true
  }
  return { s, changed }
}

/** One-line text: tags and entities removed, whitespace squashed. Returns { text, changed }. */
export function cleanLine(v) {
  if (isBlank(v)) return { text: null, changed: false }
  const { s, changed } = stripMarkup(String(v))
  return { text: squash(s.replace(/\s*\n+\s*/g, ' ')) || null, changed }
}

/** Multi-line text (synopsis, descriptions): tags and entities removed, line breaks kept. */
export function cleanBlock(v) {
  if (isBlank(v)) return { text: null, changed: false }
  const { s, changed } = stripMarkup(String(v).replace(/\r\n?/g, '\n'))
  return { text: s.split('\n').map(squash).join('\n').replace(/\n{3,}/g, '\n\n').trim() || null, changed }
}

/** ISBN-13 with a valid check digit (dashes / spaces allowed), digits only, else null. */
export function validIsbn13(v) {
  if (isBlank(v)) return { isbn: null, reason: null }
  const d = String(v).replace(/[\s-]/g, '')
  if (!/^\d{13}$/.test(d)) return { isbn: null, reason: 'not 13 digits' }
  if (!/^97[89]/.test(d)) return { isbn: null, reason: 'not 978/979' }
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1)
  if ((10 - (sum % 10)) % 10 !== Number(d[12])) return { isbn: null, reason: 'bad check digit' }
  return { isbn: d, reason: null }
}

// Same test as public.is_http_url(): a value that fails it makes a whole import batch fail.
const DB_URL = /^https?:\/\/[^\s/$.?#].[^\s]*$/i
/** URL as the database accepts it. Returns { url, notes[] }; notes: multi, protocol, space, invalid. */
export function cleanUrl(v) {
  if (isBlank(v)) return { url: null, notes: [] }
  let s = String(v).trim()
  const notes = []
  if (/,\s*(?:https?:)?\/\//i.test(s)) {
    s = s.split(/,\s*(?=(?:https?:)?\/\/)/i)[0].trim()
    notes.push('multi')
  }
  if (s.startsWith('//')) {
    s = `https:${s}`
    notes.push('protocol')
  }
  if (/\s/.test(s)) {
    s = s.replace(/\s/g, '%20')
    notes.push('space')
  }
  if (!DB_URL.test(s) || s.length > 2048) return { url: null, notes: [...notes, 'invalid'] }
  return { url: s, notes }
}

function cleanDate(v) {
  if (isBlank(v)) return { date: null, bad: false }
  const m = String(v).trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/)
  if (!m) return { date: null, bad: true }
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (y < 1900 || y > 2100 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return { date: null, bad: true }
  return { date: `${m[1]}-${m[2]}-${m[3]}`, bad: false }
}

/** number, numeric string -> number; null / '' -> null; anything else NaN. */
const numberOrNull = (v) => (v == null || v === '' ? null : typeof v === 'number' ? v : /^\s*-?\d+(?:\.\d+)?\s*$/.test(String(v)) ? Number(v) : NaN)

// ---------------------------------------------------------------------------
// Normalise a whole file
// ---------------------------------------------------------------------------
export class FileAdapterError extends Error {}

const RULE_TEXT = {
  scraper: 'warning(s) carried over from the scraper',
  cover_multi: 'URL field held several URLs: kept the first',
  url_space: 'URL contained spaces: encoded as %20',
  url_protocol: 'protocol-relative URL: https: added',
  url_invalid: 'URL the database would reject: set to null',
  empty_to_null: 'empty string: set to null',
  isbn_dropped: 'ISBN is not a valid ISBN-13: set to null',
  isbn_dashes: 'ISBN written with dashes / spaces: digits only',
  html_cleaned: 'HTML tags / entities removed from text',
  type_unknown: 'unknown type value: set to "other"',
  type_missing: 'missing item_type: taken from the series type',
  volume_invalid: 'volume_number not usable: set to null',
  volume_rounded: 'volume_number rounded to 1 decimal (numeric(6,1) column)',
  price_zero: 'price 0 (unknown): set to null so a re-import cannot overwrite a real price with 0',
  price_invalid: 'price not usable: set to null',
  currency_invalid: 'currency is not a 3-letter code: set to THB',
  date_invalid: 'publication_date is not a valid YYYY-MM-DD: set to null',
  bonus_capped: 'more than 30 bonus items: kept the first 30',
  list_cleaned: 'credit / genre / bonus lists tidied (blanks, duplicates, over-long or non-string entries removed)',
  text_long: 'text longer than the database limit (import_catalog cuts it)',
  volume_dupe: 'books of one series share volume number, edition AND edition notes (kept; check print / e-book / reprint)',
  isbn_shared: 'one ISBN on several books of the same volume (kept; the database has no unique ISBN)',
  isbn_shared_nulled: 'same ISBN on books of different volumes: set to null on all of them',
  synopsis_short: 'synopsis shorter than 20 characters / "ทดลองอ่าน" / ".": set to null',
  credit_junk: 'author / illustrator / translator string that is a synopsis fragment (over 40 characters, quotes, "!" ...): dropped',
  credit_tag: 'leading [TH] removed from a credit',
  genre_dropped: 'genre that is not a genre (publisher imprint label / scraper default): dropped',
  genre_aliased: 'series whose genres were renamed / merged / dropped through GENRE_ALIASES (typos, Thai labels, person names)',
  credit_normalised: 'credit field changed: label ("โดย :"), romaji copy, trailing "(Other Work)" removed, joined names split, digits / times dropped',
  synopsis_notice_removed: 'shop notice (pre-order, shipping, defect policy) removed from the start of a synopsis',
  range_set_boxset: 'regular "เล่ม 1-4" / "Combo Set" title without a volume number: stored as a boxset',
  series_ref_to_prod: 'series pointed at an existing prod series of the same work (new volumes join it)',
  amarin_move_missing: 'AMARIN_MOVES target series not found in this run (the book stays where the shop lists it)',
  book_moved: 'book moved into its real series by a per-publisher rule (split-off series of the shop)',
  series_merged: 'series of the same type and normalised title merged (books moved into the larger one)',
  cover_override: 'cover taken from scripts/cover-overrides.json',
  series_merge_refused: 'series with the same normalised title NOT merged: they share a volume + edition (different works / parts)',
  series_title_dupe: 'series of the same type share a title (kept; separate source refs)',
  series_title_types: 'one title used by series of different types (kept)',
  filtered_types: 'rows outside --types',
}

/**
 * Validates and normalises one parsed file.
 * Returns { series, warnings, skipped, notes, skippedRefs, pairs, stats }:
 *   warnings     ["[rule] N × description (ref, ref, ref ...)"]
 *   skipped      { reason: count }   rows removed
 *   notes        { rule: { count, refs: [first 50] } }
 *   skippedRefs  { reason: [first 50 refs] }
 *   pairs        { rule: [[refs that clash]] }
 * Throws FileAdapterError when the file is not usable at all.
 */
export function normalizeFile(data, key, { types = ALL_TYPES, rules = RULES, covers = {} } = {}) {
  const expected = PUBLISHERS[key]
  if (!expected) throw new FileAdapterError(`No publisher is registered for key "${key}" in scripts/import/files.mjs`)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new FileAdapterError('the JSON root must be an object')
  if (typeof data.publisher !== 'string' || !data.publisher.trim()) throw new FileAdapterError('"publisher" is missing')
  if (data.publisher.trim().toLowerCase() !== expected.toLowerCase()) {
    throw new FileAdapterError(`the file names the publisher "${data.publisher}" but ${key} is registered as "${expected}". Fix the file or PUBLISHERS in scripts/import/files.mjs (import_catalog creates a publisher it does not know).`)
  }
  if (data.key != null && data.key !== key) throw new FileAdapterError(`file key "${data.key}" does not match "${key}"`)
  if (!Array.isArray(data.series)) throw new FileAdapterError('"series" must be an array')

  const rule = rules[key] ?? {}
  const selected = new Set([...types, 'other'])
  const notes = {}
  const skipped = {}
  const skippedRefs = {}
  const pairs = {}
  const note = (r, ref) => {
    const n = (notes[r] ??= { count: 0, refs: [] })
    n.count++
    if (ref && n.refs.length < 50) n.refs.push(ref)
  }
  const skip = (reason, ref, n = 1) => {
    skipped[reason] = (skipped[reason] ?? 0) + n
    const l = (skippedRefs[reason] ??= [])
    if (ref && l.length < 50) l.push(ref)
  }
  const prefix = `${key}:`
  const refOk = (r) => typeof r === 'string' && r.length >= 3 && r.length <= 200 && r.startsWith(prefix)

  const line = (v, ref) => {
    if (v === '') note('empty_to_null', ref)
    const c = cleanLine(v)
    if (c.changed) note('html_cleaned', ref)
    return c.text
  }
  const block = (v, ref, limit) => {
    if (v === '') note('empty_to_null', ref)
    const c = cleanBlock(v)
    if (c.changed) note('html_cleaned', ref)
    if (c.text && c.text.length > limit) note('text_long', ref)
    return c.text
  }
  const url = (v, ref) => {
    if (v === '') note('empty_to_null', ref)
    const c = cleanUrl(v)
    for (const n of c.notes) note({ multi: 'cover_multi', space: 'url_space', protocol: 'url_protocol', invalid: 'url_invalid' }[n], ref)
    return c.url
  }
  const list = (v, ref, { max = Infinity, maxLen = 160, credit = false } = {}) => {
    if (v == null) return []
    const arr = Array.isArray(v) ? v : [v]
    const out = []
    const seen = new Set()
    let tidied = !Array.isArray(v)
    for (const x of arr) {
      const t = typeof x === 'string' ? cleanLine(x) : { text: null, changed: false }
      if (t.changed) note('html_cleaned', ref)
      if (credit && t.text && /^\[TH\]/i.test(t.text)) {
        t.text = t.text.replace(/^\[TH\]\s*/i, '') || null
        note('credit_tag', ref)
      }
      // A joined credit ("A, B, C" / labelled / with romaji copies) is longer than one name: judge the
      // pieces, but a text over 80 characters is a synopsis fragment whatever it contains.
      let names = [t.text]
      if (credit && t.text) {
        if (t.text.length > 80) names = [t.text]
        else {
          names = normalizeCredit(t.text)
          if (names.length !== 1 || names[0] !== t.text) note('credit_normalised', ref)
        }
      }
      if (!names.length) tidied = true
      for (const name of names) {
        if (credit && name && (name.length > 40 || /[“"”]|เรื่องราว|ยกย่อง|!/.test(name))) {
          note('credit_junk', ref)
          continue
        }
        if (!name || name.length > maxLen || seen.has(name.toLowerCase())) {
          tidied = true
          continue
        }
        seen.add(name.toLowerCase())
        out.push(name)
      }
    }
    if (tidied) note('list_cleaned', ref)
    if (out.length > max) {
      note('bonus_capped', ref)
      out.length = max
    }
    return out
  }
  const synopsisOf = (v, ref) => {
    let t = block(v, ref, 20000)
    if (t) {
      const body = stripShopNotice(t)
      if (body !== t) {
        note('synopsis_notice_removed', ref)
        t = body || null
      }
    }
    if (t && (t.length < 20 || t === 'ทดลองอ่าน' || t === '.')) {
      note('synopsis_short', ref)
      return null
    }
    return t
  }
  /** Genres through GENRE_ALIASES; counts a series whose list changed. */
  const aliasGenres = (genres, ref) => {
    const out = normalizeGenres(genres)
    if (out.length !== genres.length || out.some((g, i) => g !== genres[i])) note('genre_aliased', ref)
    return out
  }
  const countNames = (r, ref) => {
    for (const n of Array.isArray(r) ? r : r ? [r] : []) note(n, ref)
  }
  const money = (v, ref) => {
    let p = numberOrNull(v)
    if (Number.isNaN(p) || (p != null && (p < 0 || p >= 1e8))) {
      note('price_invalid', ref)
      return null
    }
    if (p === 0) {
      note('price_zero', ref)
      p = null
    }
    return p
  }
  const currencyOf = (v, ref) => {
    const c = isBlank(v) ? 'THB' : String(v).trim().toUpperCase()
    if (/^[A-Z]{3}$/.test(c)) return c
    note('currency_invalid', ref)
    return 'THB'
  }

  const seenSeries = new Set()
  const seenBooks = new Set()
  const seenMerch = new Set()
  let series = []
  let rowsIn = 0

  for (const [idx, raw] of data.series.entries()) {
    if (!raw || typeof raw !== 'object') {
      skip('series entry is not an object', `#${idx}`)
      continue
    }
    const sref = typeof raw.ref === 'string' ? raw.ref.trim() : null
    const rawBooks = Array.isArray(raw.books) ? raw.books : []
    const rawMerch = Array.isArray(raw.merchandise) ? raw.merchandise : []
    rowsIn += rawBooks.length + rawMerch.length
    const dropAll = (reason) => {
      skip(`${reason} (series)`, sref ?? `#${idx}`)
      if (rawBooks.length) skip(`${reason} (its books)`, sref ?? `#${idx}`, rawBooks.length)
      if (rawMerch.length) skip(`${reason} (its merchandise)`, sref ?? `#${idx}`, rawMerch.length)
    }
    if (!refOk(sref)) {
      dropAll(`series ref missing or without "${prefix}" prefix`)
      continue
    }
    if (seenSeries.has(sref)) {
      dropAll('duplicate series ref')
      continue
    }
    const title = line(raw.title, sref)
    if (!title) {
      dropAll('series without a title')
      continue
    }
    if (title.length > 300) {
      dropAll('series title over 300 characters')
      continue
    }
    let seriesType = raw.series_type
    if (!SERIES_TYPES.includes(seriesType)) {
      note('type_unknown', sref)
      seriesType = 'other'
    }
    const ot = line(raw.original_title, sref)
    const s = {
      ref: sref,
      title,
      original_title: ot && ot.length <= 300 ? ot : null,
      series_type: seriesType,
      genres: aliasGenres(list(raw.genres, sref, { maxLen: 60 }).filter((g) => !(rule.dropGenre?.(g) && (note('genre_dropped', sref), true))), sref),
      books: [],
      merchandise: [],
    }
    // brand / imprint are not part of the payload; they only feed the publisher rules
    if (SERIES_FIXES[sref]) {
      Object.assign(s, SERIES_FIXES[sref])
      note('record_fix', sref)
    }
    const why = rule.dropSeries?.(s, raw)
    if (why) {
      dropAll(why)
      continue
    }
    seenSeries.add(sref)

    for (const rb of rawBooks) {
      if (!rb || typeof rb !== 'object') {
        skip('book entry is not an object', sref)
        continue
      }
      const ref = typeof rb.ref === 'string' ? rb.ref.trim() : null
      if (!refOk(ref)) {
        skip(`book ref missing or without "${prefix}" prefix`, ref ?? sref)
        continue
      }
      if (seenBooks.has(ref)) {
        skip('duplicate book ref', ref)
        continue
      }
      const btitle = line(rb.title, ref)
      if (!btitle || btitle.length > 300) {
        skip(btitle ? 'book title over 300 characters' : 'book without a title', ref)
        continue
      }
      let itemType = rb.item_type
      if (isBlank(itemType)) {
        note('type_missing', ref)
        itemType = s.series_type
      } else if (!SERIES_TYPES.includes(itemType)) {
        note('type_unknown', ref)
        itemType = 'other'
      }
      let edition = rb.edition_type
      if (isBlank(edition)) edition = 'regular'
      else if (!EDITION_TYPES.includes(edition)) {
        note('type_unknown', ref)
        edition = 'other'
      }
      let volume = numberOrNull(rb.volume_number)
      if (Number.isNaN(volume) || (volume != null && (volume < 0 || volume >= 100000))) {
        note('volume_invalid', ref)
        volume = null
      } else if (volume != null && Math.abs(volume * 10 - Math.round(volume * 10)) > 1e-9) {
        note('volume_rounded', ref)
        volume = Math.round(volume * 10) / 10
      }
      // A range ("เล่ม 01-04") or a "Combo Set" is a set, not a volume: it must not sort among the single volumes.
      if (edition === 'regular' && volume == null && (/เล่ม\s*\d+\s*-\s*\d+/.test(btitle) || /^Combo Set/i.test(btitle))) {
        edition = 'boxset'
        note('range_set_boxset', ref)
      }
      let isbn = null
      if (rb.isbn === '') note('empty_to_null', ref)
      else if (!isBlank(rb.isbn)) {
        isbn = validIsbn13(rb.isbn).isbn
        if (!isbn) note('isbn_dropped', ref)
        else if (/[\s-]/.test(String(rb.isbn))) note('isbn_dashes', ref)
      }
      if (rb.publication_date === '') note('empty_to_null', ref)
      const date = cleanDate(rb.publication_date)
      if (date.bad) note('date_invalid', ref)
      const book = {
        ref,
        title: btitle,
        volume_number: volume,
        item_type: itemType,
        edition_type: edition,
        edition_notes: line(rb.edition_notes, ref),
        cover_url: url(rb.cover_url, ref),
        synopsis: synopsisOf(rb.synopsis, ref),
        price: money(rb.price, ref),
        currency: currencyOf(rb.currency, ref),
        isbn,
        product_url: url(rb.product_url, ref),
        publication_date: date.date,
        authors: list(rb.authors, ref, { credit: true }),
        illustrators: list(rb.illustrators, ref, { credit: true }),
        translators: list(rb.translators, ref, { credit: true }),
        bonus_items: list(rb.bonus_items, ref, { max: 30, maxLen: 300 }),
      }
      const bwhy = rule.dropBook?.(book, s, rb)
      if (bwhy) {
        skip(bwhy, ref)
        continue
      }
      countNames(rule.fixBook?.(book, s, rb), ref)
      if (BOOK_FIXES[ref]) {
        Object.assign(book, BOOK_FIXES[ref])
        note('record_fix', ref)
      }
      seenBooks.add(ref)
      if (!selected.has(book.item_type)) {
        skip(`type ${book.item_type} not selected`, ref)
        continue
      }
      s.books.push(book)
    }

    for (const rm of rawMerch) {
      if (!rm || typeof rm !== 'object') {
        skip('merchandise entry is not an object', sref)
        continue
      }
      const ref = typeof rm.ref === 'string' ? rm.ref.trim() : null
      if (!refOk(ref)) {
        skip(`merchandise ref missing or without "${prefix}" prefix`, ref ?? sref)
        continue
      }
      if (seenMerch.has(ref)) {
        skip('duplicate merchandise ref', ref)
        continue
      }
      const mtitle = line(rm.title, ref)
      if (!mtitle || mtitle.length > 300) {
        skip(mtitle ? 'merchandise title over 300 characters' : 'merchandise without a title', ref)
        continue
      }
      let mtype = rm.merch_type
      if (isBlank(mtype)) mtype = 'other'
      else if (!MERCH_TYPES.includes(mtype)) {
        note('type_unknown', ref)
        mtype = 'other'
      }
      const item = {
        ref,
        title: mtitle,
        merch_type: mtype,
        description: block(rm.description, ref, 10000),
        image_url: url(rm.image_url, ref),
        price: money(rm.price, ref),
        currency: currencyOf(rm.currency, ref),
        product_url: url(rm.product_url, ref),
      }
      const mwhy = rule.dropMerch?.(item, s, rm)
      if (mwhy) {
        skip(mwhy, ref)
        continue
      }
      countNames(rule.fixMerch?.(item, s, rm), ref)
      seenMerch.add(ref)
      if (!selected.has('merchandise')) {
        skip('type merchandise not selected', ref)
        continue
      }
      s.merchandise.push(item)
    }

    if (!s.books.length && !s.merchandise.length) {
      skip('series left without books or merchandise', sref)
      continue
    }
    series.push(s)
  }

  // ---- series-level rules, the generic in-file merge, shared ISBNs, covers
  const ctx = { key, note, skip, warnings: Array.isArray(data.warnings) ? data.warnings : [] }
  rule.pre?.(series, ctx)
  series = mergeSeries(series, rule, note)
  rule.post?.(series, ctx)

  const isbnOwners = new Map()
  for (const s of series) for (const b of s.books) if (b.isbn) (isbnOwners.get(b.isbn) ?? isbnOwners.set(b.isbn, []).get(b.isbn)).push({ s, b })
  for (const owners of isbnOwners.values()) {
    if (new Set(owners.map(({ s, b }) => `${s.ref}|${b.volume_number}`)).size < 2) continue
    for (const { b } of owners) {
      b.isbn = null
      note('isbn_shared_nulled', b.ref)
    }
  }

  series = series.filter((s) => {
    if (s.books.length || s.merchandise.length) return true
    skip('series left without books or merchandise', s.ref)
    return false
  })

  for (const s of series) {
    for (const b of s.books) {
      if (!covers[b.ref]) continue
      const c = cleanUrl(covers[b.ref])
      if (!c.url) continue
      b.cover_url = c.url
      note('cover_override', b.ref)
    }
  }

  // ---- cross checks (warnings only; rows are kept)
  const group = (r, refs) => {
    note(r, refs[0])
    ;(pairs[r] ??= []).push(refs)
  }
  const byIsbn = new Map()
  const byVolume = new Map()
  const byTitle = new Map()
  const push = (m, k, v) => (m.get(k) ?? m.set(k, []).get(k)).push(v)
  for (const s of series) {
    push(byTitle, norm(s.title), s)
    for (const b of s.books) {
      if (b.isbn) push(byIsbn, b.isbn, b.ref)
      if (b.volume_number != null) push(byVolume, `${s.ref}|${b.volume_number}|${b.edition_type}|${(b.edition_notes ?? '').toLowerCase()}`, b.ref)
    }
  }
  for (const refs of byIsbn.values()) if (refs.length > 1) group('isbn_shared', refs)
  for (const refs of byVolume.values()) if (refs.length > 1) group('volume_dupe', refs)
  for (const list of byTitle.values()) {
    if (list.length < 2) continue
    group(new Set(list.map((s) => s.series_type)).size === 1 ? 'series_title_dupe' : 'series_title_types', list.map((s) => s.ref))
  }

  const warnings = []
  for (const w of Array.isArray(data.warnings) ? data.warnings : []) warnings.push(`[scraper] ${typeof w === 'string' ? w : JSON.stringify(w)}`)
  for (const [r, n] of Object.entries(notes)) {
    warnings.push(`[${r}] ${n.count} × ${RULE_TEXT[r] ?? `publisher rule ${r.replace(/^rule_/, '')}`} (${n.refs.slice(0, 3).join(', ')}${n.count > 3 ? ' ...' : ''})`)
  }

  const stats = {
    rows_in: rowsIn,
    series_in: data.series.length,
    series_out: series.length,
    books_out: series.reduce((n, s) => n + s.books.length, 0),
    merchandise_out: series.reduce((n, s) => n + s.merchandise.length, 0),
  }
  return { series, warnings, skipped, notes, skippedRefs, pairs, stats }
}

// ---------------------------------------------------------------------------
// Generic in-file series merge
// ---------------------------------------------------------------------------
/**
 * Key that makes spelling variants of one series title equal: NFKC, lower case, spaces / punctuation and Thai tone
 * marks removed, trailing set words removed ("(ยังไม่จบ)", "(6 เล่มจบ)", "(ครบ ... เล่มจบ)", "(เล่มเดียวจบ)", "เล่ม 1-3").
 * "+" is kept, so "Citrus" and "Citrus+" (different works) stay apart.
 */
export function mergeKey(title) {
  let t = String(title ?? '').normalize('NFKC').toLowerCase()
  t = t.replace(/\(\s*(?:ยังไม่จบ|\d+\s*เล่มจบ|ครบ[^)]*เล่มจบ|เล่มเดียวจบ|ปกอ่อน\s*-\s*เล่มเดียวจบ|เซ็ตพิเศษ|เล่มต้น)\s*\)/g, ' ')
  t = t.replace(/เล่ม\s*\d+(?:\s*-\s*\d+)?/g, ' ')
  t = t.replace(/[่้๊๋]/g, '')
  return t.replace(/[^\p{L}\p{N}\p{M}+]/gu, '')
}

/** Moves the books of series that share a merge key and a series_type into the largest one (its ref and title win). */
export function mergeSeries(list, rule, note) {
  const groups = new Map()
  for (const s of list) {
    const k = mergeKey(rule.keyFix ? rule.keyFix(s.title) : s.title)
    if (!k) continue
    const g = `${k}|${s.series_type}`
    ;(groups.get(g) ?? groups.set(g, []).get(g)).push(s)
  }
  const gone = new Set()
  for (const g of groups.values()) {
    if (g.length < 2) continue
    // most books wins; on a tie the shorter title (the one without "(ยังไม่จบ)" and the like), then the first
    const ranked = [...g].sort((a, b) => b.books.length - a.books.length || a.title.length - b.title.length)
    const target = ranked[0]
    for (const s of ranked.slice(1)) {
      if (rule.canMerge && !rule.canMerge(target, s)) {
        note('series_merge_refused', `${s.ref}->${target.ref}`)
        continue
      }
      target.books.push(...s.books)
      target.merchandise.push(...s.merchandise)
      for (const genre of s.genres) if (!target.genres.some((x) => x.toLowerCase() === genre.toLowerCase())) target.genres.push(genre)
      target.original_title ??= s.original_title
      gone.add(s)
      note('series_merged', `${s.ref}->${target.ref}`)
    }
    target.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9))
  }
  return list.filter((s) => !gone.has(s))
}

// ---------------------------------------------------------------------------
// Catalogue corrections found while checking covers (2026-12-09). Keyed by source_ref; applied on every
// import after the publisher rules, so a corrected field stays corrected. Each entry says how it was checked.
// ---------------------------------------------------------------------------
const SERIES_FIXES = {
  // the covers read "MOBILE SUIT GUNDAM SEED DESTINY ASTRAY Re:Master Edition"; the shop title leaves out "Destiny Astray"
  'siaminter:series:mobile-suit-gundam-seed-re-master-edition': { title: 'Mobile Suit Gundam Seed Destiny Astray Re:Master Edition' },
}
const BOOK_FIXES = {
  'siaminter:47429:1': { title: 'Mobile Suit Gundam Seed Destiny Astray Re:Master Edition เล่ม 01' },
  'siaminter:47430:2': { title: 'Mobile Suit Gundam Seed Destiny Astray Re:Master Edition เล่ม 02' },
  'siaminter:47431:3': { title: 'Mobile Suit Gundam Seed Destiny Astray Re:Master Edition เล่ม 03' },
  'siaminter:47432:4': { title: 'Mobile Suit Gundam Seed Destiny Astray Re:Master Edition เล่ม 04(จบ)' },
  // the shop lists ISBN 9786160117413 (volume 7) for volume 6; Phanpha's volume 6 page and its cover give 9786160117406
  'siaminter:47443:6': { isbn: '9786160117406' },
  // the shop variation for this ISBN is "เล่ม 8.5" and the cover reads 8.5
  'dex:12754:8': { volume_number: 8.5, title: 'Re: Monster ราชันชาติอสูร เล่ม 8.5 (จบภาค)' },
  // 9789743484001 is Tokyo Toy Box volume 1 (Phanpha picture under that ISBN reads "TOKYO TOY BOX Volume 1", no "GIGA"),
  // not Giga Tokyo Toy Box volume 1
  'tko:B0LgqslLyfoVbsv3ROfA1A:1': { isbn: null },
  'tko:DrFyXVvYxX+HNvogOGnL8w:1': { isbn: '9789743484001' },
}
// ---------------------------------------------------------------------------
// Per-publisher rules: the one place for publisher specific handling (from the scrape review).
// Every hook is optional. Hooks that change or drop something say so: a returned name is counted in the
// warnings ("[<name>] N x ..."), a returned reason / ctx.skip() reason is counted in `skipped`.
//   dropGenre(name)                  -> true: the genre is removed from every series
//   dropSeries(series, raw)          -> reason | null    whole series skipped (with its books and merchandise)
//   dropBook(book, series, raw)      -> reason | null    one book skipped      (raw = the row as in the file)
//   dropMerch(item, series, raw)     -> reason | null    one merchandise item skipped
//   fixBook(book, series, raw) / fixMerch(item, series, raw)   mutate in place; return a name (or names) to count
//   pre(series[], ctx)               series-level changes BEFORE the generic in-file series merge
//   keyFix(title)                    spelling fix applied to a series title only for the merge key
//   canMerge(target, series)         false: this pair of same-key series is NOT merged (counted as series_merge_refused)
//   post(series[], ctx)              series-level changes AFTER the merge
// ctx = { key, note(name, ref), skip(reason, ref, n), warnings: [the scraper's own warnings] }
// ---------------------------------------------------------------------------
const tidy = (s) => squash(String(s ?? ''))
const strip = (title, re) => tidy(String(title).replace(re, ' '))
const pad2 = (n) => String(n).padStart(2, '0')
const IMPRINT_GENRE = (g) => /^imprint\s*:/i.test(g) // "Imprint: ROSE" is a label of the publisher's own, not a genre
/** refs named in the scraper's own warnings that match `re` (the warning text is "...: <ref> <title>"). */
const warnedRefs = (ctx, re) => {
  const out = new Set()
  for (const w of ctx.warnings) {
    if (typeof w !== 'string' || !re.test(w)) continue
    const m = w.match(new RegExp(`(?:^|[\\s:])(${ctx.key}:[^\\s]+)`))
    if (m) out.add(m[1])
  }
  return out
}
const regularSibling = (s, b) => s.books.find((x) => x !== b && x.edition_type === 'regular' && x.volume_number != null && x.volume_number === b.volume_number)
const retitle = (series, fn, name, ctx) => {
  for (const s of series) {
    const t = fn(s.title, s)
    if (t && t !== s.title) {
      s.title = t
      ctx.note(name, s.ref)
    }
  }
}

const PRE_ORDER = /\s*[({]\s*pre-?order\s*[)}]\s*/gi
const AMARIN_REVISED = /\s*\(?\s*ฉ\.(เปลี่ยนปก|ปรับปรุง)\s*\)?/
const SIAM_SPECIAL = /\s*\+?\s*Special\s*(?:Set|Booklet)\s*(?:\(\s*ปกพิเศษ\s*\))?\s*$/i
const SIAM_NOISE = [/\s*\(\s*ลดจ\.?\s*\)/g, /\s+ลดจ\.?(?=\s|\(|$)/g, /\s*\(เข้าร่วม\s*(?:Weekly\s*)?Buffet Manga\)/gi, /\s*\(การ์ตูน\)\s*$/, /\s*\(ไม่ขีดสี\)/g]
// ---- Vibulkij (scrape review round 2): refs below are vibulkij:<product id> / vibulkij:series:<id>
const V_DROP = {
  // sets that only repackage volumes listed on their own (the scraper missed them: the singles sat in another series)
  'vibulkij:5421': 'range set repackaging volumes listed separately', // ผ่าพิภพไททัน Full Color เซ็ต 1-4 (1,400 = 4 x 350)
  'vibulkij:3233': 'range set repackaging volumes listed separately', // Before The Fall (comic)1-17
  'vibulkij:3171': 'range set repackaging volumes listed separately', // โหดไม่ถามชื่อ The Fable 1-22 ปรับราคา
  'vibulkij:1739': 'range set repackaging volumes listed separately', // จอมโจรอัจฉริยะ TREASURED 1-5
  'vibulkij:6797': 'range set repackaging volumes listed separately', // ที่รักอยากขุนผมให้เป็นหมี 1-4
  'vibulkij:6969': 'range set repackaging volumes listed separately', // ฝ่าฝูงนรกกลายพันธุ์ Rights 1-3
  'vibulkij:6706': 'range set repackaging volumes listed separately', // รวมเรื่องสั้น ฟูจิตะ 1-2
  'vibulkij:6571': 'range set repackaging volumes listed separately', // โตเกียว รีเวนเจอร์ FULL COLOR SHORT STORIES 1-2
  'vibulkij:7126': 'range set repackaging volumes listed separately', // BLUELOCK Full color selection 1-2
  'vibulkij:6264': 'range set repackaging volumes listed separately', // โอซาว่า ฮาฮอทฮิต 1-9
  'vibulkij:6753': 'range set repackaging volumes listed separately', // เซเลอร์มูน Edition 1-10+Box A+Box B (7,000 = sum of v1-10)
  'vibulkij:6946': 'SALE STAMP clearance listing', // มิยูกิ 1-5 ขาดเล่ม (1,4) ไม่รับเคลม
}
// ref -> [target series ref, volume (undefined = keep), new book title (undefined = keep)]
const V_MOVE = {
  'vibulkij:7062': ['vibulkij:series:c458', 3, 'ฝ่าฝูงนรกกลายพันธุ์ Rights 3'],
  'vibulkij:3154': ['vibulkij:series:c267', 6, 'วีว่า! คัลโช่ 6'],
  'vibulkij:4544': ['vibulkij:series:c41', 31, 'โอซาว่า ฮายกครัว 31'],
  'vibulkij:7197': ['vibulkij:series:c502', 7, 'WORST เวอร์ส New Edition 7'],
  'vibulkij:2500': ['vibulkij:series:c36', 1],
  'vibulkij:2501': ['vibulkij:series:c36', 2],
  'vibulkij:219': ['vibulkij:series:c36', 3],
  'vibulkij:272': ['vibulkij:series:c36', 4],
  'vibulkij:5451': ['vibulkij:series:c36', 5],
  'vibulkij:6877': ['vibulkij:series:c240'], // ROUGH Collection Box 1-6 (2,200 > 6 x 280: the box is extra): boxset, in ROUGH
  'vibulkij:3691': ['vibulkij:series:c295'], // ไอ้หนูซูชิ แข่งทั่วประเทศ 1-17 (v4 not listed alone): boxset, in its series
}
// loose one-book series joined: [series ref that survives, its title, { book ref: volume | null }]
const V_JOIN = [
  ['vibulkij:series:t12f060738478', 'โตเกียว รีเวนเจอร์ FULL COLOR SHORT STORIES', { 'vibulkij:5836': 1, 'vibulkij:5837': 2 }],
  ['vibulkij:series:tb304c399a9d0', 'รวมเรื่องสั้นของ คาสุฮิโร่ ฟูจิตะ', { 'vibulkij:5531': 1, 'vibulkij:5765': 2 }],
  ['vibulkij:series:t9b3715101ae8', 'BLUELOCK ขังดวลแข้ง Full color selection', { 'vibulkij:7121': 1, 'vibulkij:7122': 2 }],
  // Kindaichi Case Files = the shop's categories 54 (CASE) and 53 (FILE). Halves (ภาคต้น / ภาคจบ) share one number: no volume numbers.
  ['vibulkij:series:t3471586b5b4d', 'คินดะอิจิกับคดีฆาตกรรมปริศนา CASE', Object.fromEntries(['306', '307', '299', '305', '308', '309', '310', '311', '312'].map((r) => ['vibulkij:' + r, null]))],
  ['vibulkij:series:ted50f1a16625', 'คินดะอิจิกับคดีฆาตกรรมปริศนา FILE', Object.fromEntries(['314', '315', '316', '317', '318', '319', '320', '321', '333', '334', '340', '341', '342'].map((r) => ['vibulkij:' + r, null]))],
]
const V_SERIES_TITLE = { 'vibulkij:series:c140': 'จอมโจรอัจฉริยะ TREASURED EDITION' }
const V_TAIL = /\s+(?:ลดจ\.?|เล่มเดียวจบ)\s*$/ // shop tags left at the end of a title
const V_COVER_NULL = new Set(['vibulkij:2551', 'vibulkij:2554', 'vibulkij:2071', 'vibulkij:3763', 'vibulkij:531', 'vibulkij:2422'])
const V_ORDER = (t) => t.replace(/(?:ภาค)?ต้น/, ' 0 ').replace(/ภาคจบ/, ' 1 ') // first half before second half
// ---- Bongkoch (scrape review, rebuilt file): the rescrape already removed sale prefixes, condition notes, cut-off synopsis HTML,
// most re-bundles and the series split; the rules below are the safety nets plus what only the importer can do.
const BK_SALE_PREFIX = /^[A-Z]{1,3}\d{0,4}_/
const BK_TAG_RES = [
  /\s*\*{1,2}\s*รบกวน[^*]*\*{0,2}/g, // condition note "**รบกวนเลื่อนดูสภาพ...**" (other "*" are real: ฤดู*รัก, SUGAR * SOLDIER)
  /\s*\((?:สินค้ามีสติ๊กเกอร์ติดหลังปก|ขายแพ็กเซต)\)/g,
  /\s*[[(](?:ไม่ร่วมโปร|เฉพาะลูกค้าซื้อครบ|ซื้อครบ)[^\])]*[\])]/g,
  /^SPECIAL PRICE!\s*/i,
  /\s*\(\s*\)/g,
]
const BK_NOTE_TAG = /\s*\[(จำนวนหน้าหนา[^\]]*|ขนาดรูปเล่มใหญ่กว่าปกติ)\]|\s*\((จำนวนหน้าหนา[^)]*|ขนาดรูปเล่มใหญ่กว่าปกติ)\)/
const BK_REPRINT = /\s*\(?\s*(ฉบับ(?:จัด)?พิมพ์ใหม่|ฉบับจัดทำใหม่|ฉบับปรับปรุงใหม่)\s*\)?/
const BK_PLACEHOLDER_DATES = new Set(['2006-08-01', '1970-01-01']) // shop bulk-import default / epoch from a missing date
const BK_SET_RE = /(?:PACK|BOX|GIFT)\s*SET/i
const BK_RANGE = /(\d+(?:\.\d+)?)\s*[-–]\s*(\d+)/g
const BK_NONFICTION = /^ปะฉะดะกับมะเร็ง|^สารคดีชุดท่องโลกพิศวง|โซ้ยไต๋ซุป'ตาร์/
const BK_MERCH_DROP = { 'bongkoch:20761': 'S50 re-listing of bongkoch:7369 (same item twice)' }
const BK_MERCH_TYPE = { 'bongkoch:7369': 'character_goods', 'bongkoch:2865': 'art_collection' }
const BK_SALE = new WeakSet() // books whose raw title carried a sale prefix (S50_ ...)
const bkClean = (t) => {
  let x = String(t).replace(BK_SALE_PREFIX, '')
  for (const re of BK_TAG_RES) x = x.replace(re, ' ')
  if ((x.match(/~/g) ?? []).length % 2) x = x.replace(/\s*~\s*/g, ' ') // a lone "~" is junk; "~Sub~" pairs are subtitles
  return tidy(x.replace(/\*{2,}/g, ' '))
}
const bkVolumeKey = (b) => (b.volume_number == null ? null : `${b.volume_number}|${b.edition_type}`)
const bkSub = (title) => (String(title).match(/~([^~]+)~/) ?? [])[1]?.trim() ?? null
const bkStripVolume = (t) => tidy(t.replace(/\s*(?:เล่ม\s*)?\d+(?:\.\d+)?\s*(?:\((?:เล่มจบ|จบ)\))?\s*$/, ''))
const bkId = (ref) => ref.replace(/^bongkoch:/, '').replace(/:/g, '-')
const bkKey = (t) => bkClean(t).replace(/\s*~[^~]*~/g, ' ').replace(new RegExp(BK_REPRINT.source, 'g'), ' ').replace(/\s*\(นิยาย\)\s*$/, '')
const bkVolumeOf = (title) => {
  // "เล่ม N", or a trailing number ("X 3", "X 3 (เล่มจบ)"); "ภาค N" is a part, not a volume
  const m = title.match(/เล่ม\s*(\d+(?:\.\d+)?)/) ?? title.match(/(?<!ภาค\s?)\s(\d+(?:\.\d+)?)\s*(?:\((?:เล่มจบ|จบ)\))?\s*(?:\(นิยาย\))?$/)
  return m ? Number(m[1]) : null
}
const TAMA_SPECIAL = { 'tama:11001027733000278:4': 'ชุดพิเศษ' } // regular listing of volume 4 priced 995 (a set)

// Books the shop files under a split-off series (another spelling, a "พาร์ต" box), moved into the real series.
// Merged on prod on 2026-12-07 (Levon Publishing titles); the empty split series are then dropped.
const AMARIN_MOVES = {
  'amarin:745309:3': { to: 'amarin:series:a92c9280f96a' }, // รีเซตชีวิตมาเป็นพนักงานใหม่ฯ เล่ม 3
  'amarin:748595:1': { to: 'amarin:series:886cfe10de45', edition_type: 'boxset', volume_number: null }, // Vbox อันธพาลแห่งตระกูลเคานต์ พาร์ต 1
  // ผมแค่อยากเป็นพนักงานธรรมดา แต่ดันเกิดมา(มี)ชะตาเป็นร่างทรง: vols 4-8 listed under a second spelling
  'amarin:721058:4': { to: 'amarin:series:a831498c67cf' },
  'amarin:721597:5': { to: 'amarin:series:a831498c67cf' },
  'amarin:724928:6': { to: 'amarin:series:a831498c67cf' },
  'amarin:727110:8': { to: 'amarin:series:a831498c67cf' },
}
function moveBooks(series, moves, ctx) {
  const byRef = new Map(series.map((s) => [s.ref, s]))
  for (const s of series) {
    s.books = s.books.filter((b) => {
      const m = moves[b.ref]
      const target = m && byRef.get(m.to)
      if (m && !target) ctx.note('amarin_move_missing', b.ref)
      if (!target || target === s) return true
      const { to, ...fields } = m
      target.books.push(Object.assign(b, fields))
      ctx.note('book_moved', b.ref)
      return false
    })
  }
}

// Jamsai lists each Rick Riordan book as its own series. Owner 2026-12-07: group them as on prod
// (.pipeline/tmp/percy-merge.sql). Each group keeps the prod series ref; volumes come from the book title.
const RIORDAN = [
  {
    ref: 'jamsai:series:เพอร-ซ-ย-แจ-กส-น-ก-บสายฟ-าท-หายไป-ปกใหม-novel',
    title: 'เพอร์ซีย์ แจ็กสัน',
    original_title: 'Percy Jackson and the Olympians',
    vols: [[/สายฟ้าที่หายไป/, 1], [/อาถรรพ์ทะเลปีศาจ/, 2], [/คำสาปแห่งไททัน/, 3], [/ปริศนาเขาวงกต/, 4], [/เทพองค์สุดท้าย/, 5], [/ถ้วยแห่งทวยเทพ/, 6], [/โทสะแห่งเทพีสามเศียร/, 7]],
  },
  {
    ref: 'jamsai:series:the-heroes-of-olympus-1-ว-รบ-ร-ษผ-สาบส-ญ-novel',
    title: 'The Heroes of Olympus',
    original_title: 'The Heroes of Olympus',
    vols: [[/วีรบุรุษผู้สา[บป]สูญ/, 1], [/บุตรแห่งสมุทรเทพ/, 2], [/รอยตราอาธีน่า/, 3], [/เคหาสน์แห่งฮาเดส/, 4], [/โลหิตแห่งโอลิมปัส/, 5]],
  },
  {
    ref: 'jamsai:series:เพอร-ซ-ย-แจ-กส-น-ก-บเร-องเล-าของเหล-าเทพ-novel',
    title: "Percy Jackson's Greek Gods",
    original_title: "Percy Jackson's Greek Gods",
    vols: [[/เรื่องเล่าของเหล่าเทพ/, 1], [/ตำนานยอดวีรชน/, 2]],
  },
]
function groupJamsaiRiordan(series, ctx) {
  for (const g of RIORDAN) {
    const hits = []
    for (const s of series) {
      for (const b of s.books) {
        const v = g.vols.find(([re]) => re.test(b.title))
        if (v) hits.push({ s, b, vol: v[1] })
      }
    }
    if (!hits.length) continue
    const target = series.find((s) => s.ref === g.ref) ?? hits[0].s
    target.ref = g.ref
    target.title = g.title
    target.original_title = g.original_title
    for (const { s, b, vol } of hits) {
      b.volume_number = vol
      if (!b.edition_notes && /\(ปกอ่อน\)/.test(b.title)) b.edition_notes = 'ปกอ่อน'
      if (s !== target) {
        s.books = s.books.filter((x) => x !== b)
        target.books.push(b)
      }
      ctx.note('book_moved', b.ref)
    }
    // one regular per volume: the older print stays regular, a "(ปกใหม่)" / "(New Edition)" reprint is "other";
    // a volume known only by its new cover is the regular one
    for (const vol of new Set(hits.map((h) => h.vol))) {
      const books = target.books.filter((b) => b.volume_number === vol)
      if (books.length === 1 && books[0].edition_type === 'other') books[0].edition_type = 'regular'
    }
  }
}

const SEED_NON_FICTION = {
  'seed:series:การ์ตูนเมเปิ้ลสตอรี่-ทะลุมิติพิชิตภาษาอังกฤษ': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // การ์ตูนเมเปิ้ลสตอรี่ ทะลุมิติพิชิตภาษาอังกฤษ (4)
  'seed:series:แซมกับบัดดี้-คู่ซี้เรียนอังกฤษ': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // แซมกับบัดดี้ คู่ซี้เรียนอังกฤษ (3)
  'seed:series:สนทนาอังกฤษเก่งเว่อร์ไปกับการ์ตูนลายเส้นสุดชิก-image-english-for-better-conversation': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // สนทนาอังกฤษเก่งเว่อร์ไปกับการ์ตูนลายเส้นสุดชิก Image English for Better Conversation (3)
  'seed:series:disney-english-let-s-sing': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Disney English Let's Sing! (3)
  'seed:series:kim-and-the-phoenix-คิม-หนุ่มน้อยแสนกลกับนกสายฟ้าฟีนิกซ์': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Kim and the Phoenix คิม หนุ่มน้อยแสนกลกับนกสายฟ้าฟีนิกซ์ (1)
  'seed:series:magic-english-อภินิหารการ์ดภาษาอังกฤษ-ถล่มโลกปีศาจ': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Magic English อภินิหารการ์ดภาษาอังกฤษ ถล่มโลกปีศาจ (1)
  'seed:series:maple-story-ศึกอภินิหารพิชิตคำศัพท์จีน': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Maple Story ศึกอภินิหารพิชิตคำศัพท์จีน (12)
  'seed:series:aladdin-and-the-magic-lamp-อะลาดินกับตะเกียงวิเศษ': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Aladdin and the Magic Lamp อะลาดินกับตะเกียงวิเศษ (1)
  'seed:series:cinderella-ซินเดอเรลลา-เจ้าหญิงรองเท้าแก้ว': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Cinderella ซินเดอเรลลา เจ้าหญิงรองเท้าแก้ว (1)
  'seed:series:hansel-and-gretel-ฮันเซลและเกรเทลผจญแม่มดร้าย': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Hansel and Gretel ฮันเซลและเกรเทลผจญแม่มดร้าย (1)
  'seed:series:peter-pan-ปีเตอร์-แพนผจญกัปตันฮุก': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Peter Pan ปีเตอร์ แพนผจญกัปตันฮุก (1)
  'seed:series:pinocchio-พินอคคิโอ-หุ่นไม้มหัศจรรย์': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Pinocchio พินอคคิโอ หุ่นไม้มหัศจรรย์ (1)
  'seed:series:snow-white-เจ้าหญิงสโนว์ไวต์-ผู้เลอโฉมกับแม่มดใจร้าย': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Snow White เจ้าหญิงสโนว์ไวต์ ผู้เลอโฉมกับแม่มดใจร้าย (1)
  'seed:series:the-adventures-of-tom-sawyer-ทอม-ซอว์เยอร์-เจ้าหนูจอมซนผจญภัย': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // The Adventures of Tom Sawyer ทอม ซอว์เยอร์ เจ้าหนูจอมซนผจญภัย (1)
  'seed:series:the-little-match-girl-เด็กหญิงไม้ขีดไฟ': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // The Little Match Girl เด็กหญิงไม้ขีดไฟ (1)
  'seed:series:the-little-mermaid-เจ้าหญิงเงือกน้อย': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // The Little Mermaid เจ้าหญิงเงือกน้อย (1)
  'seed:series:the-little-prince-เจ้าชายน้อย': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // The Little Prince เจ้าชายน้อย (1)
  'seed:series:the-snow-queen-ราชินีหิมะ': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // The Snow Queen ราชินีหิมะ (1)
  'seed:series:thumbelina-การผจญภัยของสาวน้อยทัมเบลินา': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Thumbelina การผจญภัยของสาวน้อยทัมเบลินา (1)
  'seed:series:treasure-island-เกาะมหาสมบัติ': 'English/Chinese-language-learning comic (Magic English, +CD, vocab)', // Treasure Island เกาะมหาสมบัติ (1)
  'seed:series:กฎทองการค้าของเถาจูกง': 'finance / investing / business comic', // กฎทองการค้าของเถาจูกง (1)
  'seed:series:พ่อจ๋า-แม่จ๋า-หนูอยากรวย': 'finance / investing / business comic', // พ่อจ๋า แม่จ๋า หนูอยากรวย (1)
  'seed:series:เรียนรู้จากมังงะ-เทคนิคการลงทุนของเบนจามิน-เกรแฮม-ฉบับการ์ตูนญี่ปุ่น': 'finance / investing / business comic', // เรียนรู้จากมังงะ เทคนิคการลงทุนของเบนจามิน เกรแฮม ฉบับการ์ตูนญี่ปุ่น (1)
  'seed:series:เรียนรู้จากมังงะ-เทคนิคการลงทุนของปีเตอร์-ลินช์-ฉบับการ์ตูนญี่ปุ่น': 'finance / investing / business comic', // เรียนรู้จากมังงะ เทคนิคการลงทุนของปีเตอร์ ลินช์ ฉบับการ์ตูนญี่ปุ่น (1)
  'seed:series:เรียนรู้จากมังงะ-เทคนิคการลงทุนของวอร์เรน-บัฟเฟตต์-ฉบับการ์ตูนญี่ปุ่น': 'finance / investing / business comic', // เรียนรู้จากมังงะ เทคนิคการลงทุนของวอร์เรน บัฟเฟตต์ ฉบับการ์ตูนญี่ปุ่น (1)
  'seed:series:เศรษฐีตัวน้อยร้อยล้าน': 'finance / investing / business comic', // เศรษฐีตัวน้อยร้อยล้าน (2)
  'seed:series:ศิลปะแห่งการชนะใจมิตรและผู้คน-ใช้ชีวิตอย่างเป็นสุขเลิกกังวลตามแบบเดล-คาร์เนกี-ฉบับการ์ตูนญี่ปุ่น': 'self-help comic', // ศิลปะแห่งการชนะใจมิตรและผู้คน & ใช้ชีวิตอย่างเป็นสุขเลิกกังวลตามแบบเดล คาร์เนกี ฉบับการ์ตูนญี่ปุ่น (1)
  'seed:series:atomic-habits-เพราะชีวิตดีได้กว่าที่เป็น-ฉบับการ์ตูนญี่ปุ่น': 'self-help comic', // Atomic Habits เพราะชีวิตดีได้กว่าที่เป็น ฉบับการ์ตูนญี่ปุ่น (1)
  'seed:series:chicken-soup-for-the-soul-1-เรื่องเล่าซาบซึ้งบำรุงใจ': 'self-help comic', // Chicken Soup for the Soul 1 เรื่องเล่าซาบซึ้งบำรุงใจ (1)
  'seed:series:ผจญพ่อมดคณิตศาสตร์': 'knowledge / science / study / career / biography comic for kids', // ผจญพ่อมดคณิตศาสตร์ (1)
  'seed:series:มหัศจรรย์ความรู้กับจาดูขี้สงสัย': 'knowledge / science / study / career / biography comic for kids', // มหัศจรรย์ความรู้กับจาดูขี้สงสัย (3)
  'seed:series:ยักษ์น้อยดิงดองชวนสนุกในโลกวิทยาศาสตร์': 'knowledge / science / study / career / biography comic for kids', // ยักษ์น้อยดิงดองชวนสนุกในโลกวิทยาศาสตร์ (4)
  'seed:series:อัจฉริยะวิทยาศาสตร์': 'knowledge / science / study / career / biography comic for kids', // อัจฉริยะวิทยาศาสตร์ (9)
  'seed:series:แอลเบิร์ต-ไอน์สไตน์-manga-jinbutsu-kagaku-no-rekishi': 'knowledge / science / study / career / biography comic for kids', // แอลเบิร์ต ไอน์สไตน์ : Manga Jinbutsu Kagaku No Rekishi (1)
  'seed:series:เรียนประถมยังไงให้เก่งยืนหนึ่ง': 'knowledge / science / study / career / biography comic for kids', // เรียนประถมยังไงให้เก่งยืนหนึ่ง (2)
  'seed:series:สาวน้อยมหัศจรรย์แนะนำอาชีพในฝัน': 'knowledge / science / study / career / biography comic for kids', // สาวน้อยมหัศจรรย์แนะนำอาชีพในฝัน (8)
  'seed:series:บทสนทนาของสรรพสิ่ง': 'non-fiction (photobook / memoir / how-to)', // บทสนทนาของสรรพสิ่ง (1)
  'seed:series:บันทึกศึกษา-หลักสูตรเร่ง-life': 'non-fiction (photobook / memoir / how-to)', // บันทึกศึกษา : หลักสูตรเร่ง Life (1)
  'seed:series:เรื่องเล่าจากร้อยเวร-ตัวจริง-เสียงจริง': 'non-fiction (photobook / memoir / how-to)', // เรื่องเล่าจากร้อยเวร (ตัวจริง เสียงจริง) (1)
}

export const RULES = {
  // Non-fiction exclusion decided on 2026-12-07 (Opus): the site is for story fiction. SE-ED's language-learning,
  // knowledge/science/study, finance, self-help and other non-fiction comics/books are dropped by explicit series ref.
  // Fiction, classics, BL/romance/Chinese novels and plainly fictional kids' comics are kept; doubtful ones stay (see review/seed.md).
  seed: {
    dropSeries: (s) => SEED_NON_FICTION[s.ref] || null,
  },

  // Coordinator 2026-12-07: travel zines, coffee books and a photobook are not part of the shelf (non-fiction).
  talent1: {
    dropSeries: (s) => (s.series_type === 'other' ? 'non-fiction (travel zine / coffee book / photobook)' : null),
  },

  // Coordinator 2026-12-07: two ELN series are already on prod under Jamsai (same work, other volumes).
  // Point them at the prod series ref so the import adds the new volumes there instead of a second series.
  eln: {
    pre(series, ctx) {
      const PROD = {
        'eln:series:ซากุราดะ-รีเซ็ต-ภารกิจฆ่าเวลา': 'jamsai:series:ซาก-ราดะ-ร-เซ-ต-ภารก-จฆ-าเวลา-novel',
        'eln:series:รัตติกาล-อันตราย': 'jamsai:series:no-hero-ร-ตต-กาล-อ-นตราย-novel',
      }
      for (const x of series) {
        if (!PROD[x.ref]) continue
        x.ref = PROD[x.ref]
        // The prod series are novels (the jamsai rule turns these light novels into novels): match it, so the
        // new volumes do not join as light_novel and the two imports do not flip the series type.
        if (x.series_type === 'light_novel') x.series_type = 'novel'
        for (const b of x.books) if (b.item_type === 'light_novel') b.item_type = 'novel'
        ctx.note('series_ref_to_prod', x.ref)
      }
    },
  },

  amarin: {
    dropGenre: IMPRINT_GENRE,
    dropMerch: (m, s, raw) => (Number(raw.price) === 0 || /^ของแถม/.test(m.title) ? 'free premium (price 0 / ของแถม), not a product' : null),
    fixBook(b) {
      const names = []
      if (b.edition_type === 'regular' && /^\s*[({]\s*pre-?order\s*[)}]/i.test(b.title) && /\+\s*พรีเมียม/.test(b.title)) {
        b.edition_type = 'special'
        b.edition_notes = 'พรีเมียม'
        names.push('amarin_premium_special')
      }
      let t = b.title.replace(PRE_ORDER, ' ').replace(/\s*\(พิมพ์ซ้ำแล้ว\)/g, '')
      const m = t.match(AMARIN_REVISED)
      if (m) {
        if (!b.edition_notes) b.edition_notes = `ฉ.${m[1]}`
        t = t.replace(m[0], ' ')
      }
      t = tidy(t)
      if (t !== b.title) {
        b.title = t
        names.push('amarin_title_cleaned')
      }
      return names
    },
    pre: (series, ctx) => retitle(series, (t) => strip(strip(t, PRE_ORDER), AMARIN_REVISED), 'amarin_title_cleaned', ctx),
    post: (series, ctx) => moveBooks(series, AMARIN_MOVES, ctx),
  },

  bitomo: {
    // one-shots "(จบ)" without a number are volume 1 (optional rule of the review)
    fixBook: (b) => (b.volume_number == null && b.edition_type === 'regular' && /\(จบ\)/.test(b.title) ? ((b.volume_number = 1), 'bitomo_oneshot_volume_1') : null),
  },

  bongkoch: {
    // P3: a points reward / shipping round is not a book; 4 non-fiction titles are out of scope
    dropBook: (b) =>
      /บีพอยท์|แลกแต้ม|รอบจัดส่งทางไปรษณีย์/.test(b.title) || b.price > 20000 ? 'points reward / shipping round, not a book'
      : BK_NONFICTION.test(b.title) ? 'non-fiction (memoir / documentary)'
      : null,
    // P7: bundles of books + premiums are not merchandise; the S50 re-listing of the diary is dropped
    dropMerch: (m) => BK_MERCH_DROP[m.ref] ?? (/(?:GIFT|PACK)\s*SET!/i.test(m.title) ? 'book + premium bundle (the books are listed separately)' : null),
    fixMerch(m) {
      const names = []
      const t = bkClean(m.title)
      if (t !== m.title) {
        m.title = t
        names.push('bongkoch_title_cleaned')
      }
      if (BK_MERCH_TYPE[m.ref] && m.merch_type !== BK_MERCH_TYPE[m.ref]) {
        m.merch_type = BK_MERCH_TYPE[m.ref]
        names.push('bongkoch_merch_type')
      }
      return names
    },
    fixBook(b, s, raw) {
      const names = []
      // P2 titles (the rescrape removed these; kept as a safety net)
      if (BK_SALE_PREFIX.test(String(raw.title ?? ''))) BK_SALE.add(b)
      let t = bkClean(b.title)
      const note = t.match(BK_NOTE_TAG)
      if (note) {
        t = tidy(t.replace(BK_NOTE_TAG, ' '))
        b.edition_notes = b.edition_notes ? `${b.edition_notes} · ${note[1] ?? note[2]}` : (note[1] ?? note[2])
      }
      if (t !== b.title) {
        b.title = t
        names.push('bongkoch_title_cleaned')
      }
      // P5: placeholder dates (2006-08-01 bulk import; 1970-01-01 epoch from a missing date)
      if (BK_PLACEHOLDER_DATES.has(b.publication_date)) {
        b.publication_date = null
        names.push('bongkoch_placeholder_date')
      }
      // P1: a synopsis cut inside a tag or running into the related-products carousel (safety net)
      if (typeof raw.synopsis === 'string' && /tab-pane|\nสินค้าที่คล้ายกัน\n|\nTrending Now\n|\n<[a-z!/][^\n]*$/i.test(raw.synopsis)) {
        const x = raw.synopsis.replace(/\n?<div class="tab-pane[^\n]*$/, '').replace(/\n(?:สินค้าที่คล้ายกัน|Trending Now)\n[\s\S]*$/, '').replace(/\n?<[a-z!/][^\n]*$/i, '')
        const c = cleanBlock(x).text
        b.synopsis = c && c.length >= 20 ? c : null
        names.push('bongkoch_synopsis_cut')
      }
      // P8: credits rebuilt from the raw field: anthologies split on " . ", the "click the author" suffix removed, MAJIKO! is a pen name
      const pieces = (Array.isArray(raw.authors) ? raw.authors : raw.authors ? [raw.authors] : [])
        .flatMap((a) => (typeof a === 'string' ? a.split(/\s+\.\s*|\.\s+(?=[A-Z])/) : []))
        .map((a) => cleanLine(a.replace(/\s*\(คลิก[^)]*\)/g, '')).text)
        .filter((a) => a && a.length <= 60 && !/[“"”]/.test(a))
      const authors = [...new Map(pieces.map((a) => [a.toLowerCase(), a])).values()]
      if (pieces.length && authors.join('|') !== b.authors.join('|')) {
        b.authors = authors
        names.push('bongkoch_credits')
      }
      // P4 (kept sets): a set is not a volume: no volume number, ISBN or (3D mock-up) cover; the range goes to the notes
      if (b.edition_type === 'boxset') {
        const ranges = [...b.title.matchAll(BK_RANGE)]
        const before = [b.volume_number, b.isbn, b.cover_url, b.edition_notes]
        b.volume_number = null
        b.isbn = null
        b.cover_url = null
        if (!b.edition_notes && ranges.length) b.edition_notes = `เล่ม ${ranges[0][1]}-${ranges[0][2]}`
        if (before.join('|') !== [b.volume_number, b.isbn, b.cover_url, b.edition_notes].join('|')) names.push('bongkoch_set_nulls')
      }
      return names
    },
    keyFix: bkKey,
    // P10 safe merge: never merge two series that both have the same (volume, edition): they are different works / parts
    canMerge(target, s) {
      const seen = new Set(target.books.map(bkVolumeKey).filter(Boolean))
      if (s.books.some((b) => seen.has(bkVolumeKey(b)))) return false
      // two different "~Subtitle~" sets are two different works (อลวนคนไร้ปีก ~Prelude~ / ~Rhapsody~ / ~berceuse~)
      const subs = (x) => new Set(x.books.filter((b) => b.edition_type !== 'boxset').map((b) => bkSub(b.title)).filter(Boolean))
      const [a, b] = [subs(target), subs(s)]
      return !(a.size && b.size && [...b].some((v) => !a.has(v)))
    },
    pre(series, ctx) {
      // P2 series titles; lone "~" and "****" junk; the reprint phrase leaves the series title (it is kept on the books, see post)
      for (const s of series) {
        let t = bkClean(s.title).replace(/^[!~\s]+(?=\S)/, '')
        t = tidy(t.replace(new RegExp(BK_REPRINT.source, 'g'), ' ')) || t
        if (t !== s.title) {
          s.title = t
          ctx.note('bongkoch_title_cleaned', s.ref)
        }
      }
      // P7: รักฉบับกระเป๋า (a one-shot manga) was typed as merchandise
      for (const s of series) {
        const i = s.merchandise.findIndex((m) => m.ref === 'bongkoch:1768')
        if (i < 0) continue
        const [m] = s.merchandise.splice(i, 1)
        s.books.push({ ref: m.ref, title: m.title, volume_number: null, item_type: 'manga', edition_type: 'regular', edition_notes: null, cover_url: m.image_url, synopsis: m.description, price: m.price, currency: m.currency, isbn: null, product_url: m.product_url, publication_date: null, authors: [], illustrators: [], translators: [], bonus_items: [] })
        if (!s.books.length || s.books.length === 1) s.series_type = 'manga'
        ctx.note('bongkoch_merch_to_book', m.ref)
      }
      for (const s of series) {
        // merchandise-only series of postcard books are art books
        if (!s.books.length && s.merchandise.length && s.merchandise.every((m) => m.merch_type === 'postcard') && s.series_type === 'other') {
          s.series_type = 'artbook'
          ctx.note('bongkoch_postcard_artbook', s.ref)
        }
        // P6: Japanese light novels (romanised authors; not BL, not Chinese / Thai transliterations) were typed novel
        if (s.series_type === 'novel' && !s.genres.includes("Boys' Love") && s.books.length) {
          const names = s.books.flatMap((b) => b.authors)
          if (names.length && s.books.every((b) => b.authors.every((a) => /^[\x20-\x7e]+$/.test(a)))) {
            s.series_type = 'light_novel'
            for (const b of s.books) if (b.item_type === 'novel') b.item_type = 'light_novel'
            ctx.note('bongkoch_light_novel', s.ref)
          }
        }
        // P11: a regular book without a volume number in a series that is numbered
        if (s.books.some((b) => b.volume_number != null)) {
          for (const b of s.books) {
            if (b.volume_number != null || b.edition_type !== 'regular') continue
            const v = bkVolumeOf(b.title)
            if (v != null && !s.books.some((x) => x.volume_number === v && x.edition_type === 'regular')) {
              b.volume_number = v
              ctx.note('bongkoch_volume_from_title', b.ref)
            }
          }
        }
      }
      // P9 under-split: [Heaven's Feel] is its own work; "<title> ภาค" with books "ภาค N" is one series per part
      for (const s of [...series]) {
        const hf = s.books.filter((b) => /\[Heaven's Feel\]/i.test(b.title))
        if (hf.length && hf.length < s.books.length) {
          s.books = s.books.filter((b) => !hf.includes(b))
          series.push({ ...s, ref: 'bongkoch:series:fate-stay-night-heavens-feel', title: "Fate/stay night [Heaven's Feel]", genres: [...s.genres], books: hf, merchandise: [] })
          ctx.note('bongkoch_split_heavens_feel', hf[0].ref)
        }
        if (/\sภาค$/.test(s.title) && s.books.length) {
          const parts = new Map()
          for (const b of s.books) {
            const n = b.title.match(/ภาค\s*(\d+)/)?.[1]
            if (n) (parts.get(n) ?? parts.set(n, []).get(n)).push(b)
          }
          if (!parts.size) continue
          for (const [n, books] of parts) {
            s.books = s.books.filter((b) => !books.includes(b))
            series.push({ ...s, ref: `${s.ref}-${n}`, title: `${s.title} ${n}`, genres: [...s.genres], books, merchandise: [] })
            ctx.note('bongkoch_split_part', books[0].ref)
          }
        }
      }
      // series of one title key (the shop split them by its own search term) where a "~Subtitle~" tells the parts apart: the books move to
      // the series they belong to, and a series that is all one subtitle takes it into its title (CHROME SHELLED REGIOS ~MISSING MAIL~,
      // อลวนคนไร้ปีก ภาค ~Rhapsody~ / ~berceuse~, แชมเปี้ยนขนมปัง ~Super Real~). Merging is refused when volumes clash (canMerge).
      const groups0 = new Map()
      for (const s of series) {
        const k = `${mergeKey(bkKey(s.title))}|${s.series_type}`
        ;(groups0.get(k) ?? groups0.set(k, []).get(k)).push(s)
      }
      const clash = (to, books) => books.some((b) => bkVolumeKey(b) && to.books.some((x) => bkVolumeKey(x) === bkVolumeKey(b)))
      for (const g of groups0.values()) {
        if (g.length < 2) continue
        for (const s of g) {
          const subbed = s.books.filter((b) => b.edition_type !== 'boxset' && bkSub(b.title))
          const plain = s.books.filter((b) => b.edition_type !== 'boxset' && !bkSub(b.title))
          if (!subbed.length || !plain.length) continue
          for (const part of [plain, subbed]) {
            const to = g.find((x) => x !== s && !clash(x, part))
            if (!to) continue
            s.books = s.books.filter((b) => !part.includes(b))
            to.books.push(...part)
            ctx.note('bongkoch_book_moved', part[0].ref)
            break
          }
        }
        for (const s of g) {
          const subs = new Set(s.books.map((b) => (b.edition_type === 'boxset' ? '' : bkSub(b.title) ?? '')).filter((x) => x !== ''))
          if (subs.size !== 1 || s.books.some((b) => b.edition_type !== 'boxset' && !bkSub(b.title)) || /~/.test(s.title)) continue
          const first = [...s.books].filter((b) => bkSub(b.title)).sort((x, y) => (x.volume_number ?? 1e9) - (y.volume_number ?? 1e9))[0]
          const t = bkStripVolume(first.title)
          if (t && t !== s.title) {
            s.title = t
            ctx.note('bongkoch_title_subtitle', s.ref)
          }
        }
      }
      // same volume and edition twice with different "~Subtitle~" = different stories under one title (CHROME SHELLED REGIOS ~MISSING MAIL~,
      // 2 parts of อลวนคนไร้ปีก, แชมเปี้ยนขนมปัง ~Super Real~): the subtitled books become a series of their own
      for (const s of [...series]) {
        const seen = new Map()
        for (const b of s.books) {
          const k = bkVolumeKey(b)
          if (k) (seen.get(k) ?? seen.set(k, []).get(k)).push(b)
        }
        const clashing = [...seen.values()].filter((g) => g.length > 1).flat()
        if (!clashing.some((b) => bkSub(b.title))) continue
        const groups = new Map()
        for (const b of s.books) {
          const sub = b.edition_type === 'boxset' ? null : bkSub(b.title)
          if (sub) (groups.get(sub) ?? groups.set(sub, []).get(sub)).push(b)
        }
        for (const [sub, books] of groups) {
          const first = [...books].sort((x, y) => (x.volume_number ?? 1e9) - (y.volume_number ?? 1e9))[0]
          const title = bkStripVolume(first.title) || `${s.title} ~${sub}~`
          s.books = s.books.filter((b) => !books.includes(b))
          series.push({ ...s, ref: `bongkoch:series:sub-${bkId(first.ref)}`, title, genres: [...s.genres], books, merchandise: [], original_title: null })
          ctx.note('bongkoch_split_subtitle', first.ref)
        }
      }
    },
    post(series, ctx) {
      const byKey = new Map()
      for (const s of series) (byKey.get(mergeKey(bkKey(s.title))) ?? byKey.set(mergeKey(bkKey(s.title)), []).get(mergeKey(bkKey(s.title)))).push(s)
      const idOf = (ref) => Number(ref.split(':')[1])
      for (const s of series) {
        // P4 re-bundles: a PACK / BOX / GIFT SET whose every volume is listed is dropped; the others stay as boxsets of their series
        for (const b of [...s.books]) {
          if (b.edition_type !== 'boxset' && !BK_SET_RE.test(b.title)) continue
          const ranges = [...b.title.matchAll(BK_RANGE)]
          if (!ranges.length) continue
          const stripped = b.title.replace(/^(?:PACK|BOX|GIFT)\s*SET!?\s*/i, '').replace(/^ชุด\S*\s*(?:BLY\s*)?\d*\s*/, '')
          const text = stripped.slice(0, stripped.search(BK_RANGE)).replace(/[\s(]+$/, '')
          const home = (byKey.get(mergeKey(bkKey(text))) ?? []).find((x) => x.books.some((y) => y.edition_type === 'regular'))
          if (!home) continue
          const have = new Set(home.books.filter((y) => y.edition_type === 'regular' && y.volume_number != null).map((y) => y.volume_number))
          const complete = ranges.every((r) => {
            for (let v = Number(r[1]); v <= Number(r[2]); v++) if (!have.has(v)) return false
            return true
          })
          if (complete) {
            s.books = s.books.filter((x) => x !== b)
            ctx.skip('re-bundle of listed volumes (pack / gift set)', b.ref)
          } else if (home !== s) {
            s.books = s.books.filter((x) => x !== b)
            home.books.push(b)
            ctx.note('bongkoch_set_moved', b.ref)
          }
        }
      }
      for (const s of series) {
        // S50 re-listing of a volume that is also listed normally; the same volume listed twice with the same title and price
        const seen = new Map()
        for (const b of [...s.books].sort((x, y) => idOf(x.ref) - idOf(y.ref))) {
          if (b.volume_number == null || b.edition_type !== 'regular') continue
          const k = `${b.volume_number}|${b.title}|${b.price}`
          if (seen.has(k)) {
            s.books = s.books.filter((x) => x !== b)
            ctx.skip('same volume listed twice (same title and price): higher product id dropped', b.ref)
          } else seen.set(k, b)
        }
        for (const b of [...s.books]) {
          if (!BK_SALE.has(b) || b.volume_number == null) continue
          if (s.books.some((x) => x !== b && !BK_SALE.has(x) && x.edition_type === b.edition_type && x.volume_number === b.volume_number)) {
            s.books = s.books.filter((x) => x !== b)
            ctx.skip('sale re-listing of a volume that is also listed normally', b.ref)
          }
        }
        // P12 reprints: "(ฉบับจัดพิมพ์ใหม่)" next to an older listing of the same volume is another edition; otherwise only noted
        for (const b of s.books) {
          const m = b.edition_type === 'regular' ? b.title.match(BK_REPRINT) : null
          if (!m) continue
          const older = s.books.find((x) => x !== b && x.edition_type === 'regular' && x.volume_number != null && x.volume_number === b.volume_number && !BK_REPRINT.test(x.title))
          if (older) b.edition_type = 'other'
          b.edition_notes ??= m[1]
          ctx.note('bongkoch_reprint', b.ref)
        }
        s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9))
      }
    },
  },

  burapat: {
    // "แพ็คชุด ... ลด30%" are discount re-bundles of single volumes, not editions
    dropBook: (b) => (/แพ็คชุด/.test(b.title) && /ลด\s*\d+\s*%/.test(b.title) ? 'discount pack (แพ็คชุด ... ลด%), a re-bundle of single volumes' : null),
    fixBook(b) {
      const t = tidy(b.title.replace(/^(?:ชุด)?หนังสือการ์ตูน\s+/, '').replace(/\s*\(?\s*ลด\s*\d+\s*%\s*\)?\s*$/, ''))
      if (t === b.title) return null
      b.title = t
      return 'burapat_title_cleaned'
    },
    // ขุนพลประจัญบาน ตำนานโรงเรียนลูกผู้ชาย is merged into "... ภาค 3" only when its book is part 3: burapat:415:6 is
    // "ตำนานรร.ลูกผู้ชาย เล่ม 6 (เล่มจบ)" without a part number, so the two stay separate (nothing to do).
  },

  dex: {
    dropSeries: (s) =>
      /^One Piece$/i.test(s.title) ? 'One Piece goods (a Siam Inter licence, not a DEX product)'
      : /^Box Set หนังสือการ์ตูนซัทสึกิ/.test(s.title) ? 'empty storage box'
      : /^Handbook of มือใหม่หัดเล่นกันพลา/.test(s.title) ? 'Gunpla how-to (out of scope)'
      : null,
    fixBook(b) {
      if (b.edition_type === 'regular' && /\+\s*ฟิกเกอร์/.test(b.title)) {
        b.edition_type = 'special'
        b.edition_notes = '+ ฟิกเกอร์'
        return 'dex_bundle_special'
      }
      if (b.edition_type === 'regular' && /^\(เซ็ตพิเศษ\)/.test(b.title)) {
        b.edition_type = 'special'
        b.edition_notes = 'เซ็ตพิเศษ'
        return 'dex_bundle_special'
      }
      if (/ฉบับการ์ตูน\s*\+\s*Box Set/.test(b.title)) {
        b.edition_type = 'special'
        b.edition_notes = '+ Box Set'
        const v = b.title.match(/เล่ม\s*(\d+)/)
        if (v) b.volume_number = Number(v[1])
        return 'dex_bundle_special'
      }
      return null
    },
    pre(series, ctx) {
      // a spin-off ("ภาค <name>") listed inside the main series becomes its own series
      for (const s of series) {
        const spin = s.books.find((b) => /ภาค\s+จอมเวทผู้ตรอมตรม/.test(b.title))
        if (!spin || !/^เกิดชาตินี้พี่ต้องเทพ$/.test(s.title)) continue
        s.books = s.books.filter((b) => b !== spin)
        series.push({ ...s, ref: `dex:series:spinoff-${spin.ref.split(':')[1]}`, title: 'เกิดชาตินี้พี่ต้องเทพ ภาค จอมเวทผู้ตรอมตรม', genres: [...s.genres], books: [spin], merchandise: [] })
        ctx.note('dex_spinoff_series', spin.ref)
      }
    },
    post(series, ctx) {
      // the same volume listed twice at the same price: keep the lower product id
      for (const s of series) {
        const seen = new Map()
        for (const b of [...s.books].sort((x, y) => Number(x.ref.split(':')[1]) - Number(y.ref.split(':')[1]))) {
          if (b.edition_type !== 'regular' || b.volume_number == null) continue
          const k = `${b.volume_number}|${b.price}`
          if (seen.has(k)) {
            s.books = s.books.filter((x) => x !== b)
            ctx.skip('same volume listed twice at the same price: higher product id dropped', b.ref)
          } else seen.set(k, b)
        }
      }
    },
  },

  firstpagepro: {
    pre(series, ctx) {
      // the Blue Archive artbook sets were split into five series by the SET label
      const parts = series.filter((s) => /Blue\s+Ar?ch?ive\s+Official Artworks/i.test(s.title))
      if (parts.length < 2) return
      const main = parts.find((s) => /^ARTBOOK/i.test(s.title)) ?? parts[0]
      for (const s of parts) {
        if (s === main) continue
        for (const b of s.books) {
          const label = b.title.match(/(COMPLETE SET|SET [A-Z])/i)
          if (label) b.edition_notes = label[1].toUpperCase()
          b.volume_number = null
          main.books.push(b)
        }
        series.splice(series.indexOf(s), 1)
        ctx.note('series_merged', `${s.ref}->${main.ref}`)
      }
      main.title = 'Blue Archive Official Artworks'
      ctx.note('firstpagepro_blue_archive', main.ref)
    },
    post(series, ctx) {
      // "(ฟรีโปสการ์ด)" next to a regular listing of the same volume is a bonus edition
      for (const s of series) {
        for (const b of s.books) {
          if (b.edition_type !== 'regular' || !/\(ฟรีโปสการ์ด\)/.test(b.title)) continue
          if (!regularSibling(s, b)) continue
          b.edition_type = 'special'
          b.edition_notes = 'ฟรีโปสการ์ด'
          ctx.note('firstpagepro_postcard_special', b.ref)
        }
      }
    },
  },

  giftbook: {
    keyFix: (t) => t.replace(/ปีศาจ/g, 'ปิศาจ'), // อิรุมะคุง ...ปิศาจ / ...ปีศาจ!
    fixBook(b, s, raw) {
      // boxset only for a real box / a volume combination; a "special cover" is a special edition
      if (b.edition_type !== 'boxset') return null
      if (/box|บ็อกซ์|\d+\s*\+\s*\d+/i.test(b.title)) return null
      b.edition_type = /ปกพิเศษ/.test(b.edition_notes ?? '') ? 'special' : 'regular'
      return 'giftbook_boxset_retyped'
    },
    pre(series, ctx) {
      // "... ภาค if mafia1/2/3", "... ภาค kalego gaiden1" are volumes of one series
      for (const s of series) {
        const m = s.title.match(/^(.*\sภาค\s+[A-Za-z][A-Za-z ]*?)\s*(\d+)$/)
        if (!m || !s.books.length || s.books.some((b) => b.volume_number != null)) continue
        s.title = tidy(m[1])
        for (const b of s.books) if (b.edition_type === 'regular') b.volume_number = Number(m[2])
        ctx.note('giftbook_part_volume', s.ref)
      }
      // covers the scraper itself flagged as "no flat portrait cover" (a book-fair poster)
      const flagged = warnedRefs(ctx, /no flat portrait cover/i)
      for (const s of series) for (const b of s.books) if (flagged.has(b.ref) && b.cover_url) ((b.cover_url = null), ctx.note('giftbook_cover_nulled', b.ref))
    },
    post(series, ctx) {
      // same series + volume + edition and the same notes: tell them apart by price (cheapest keeps its notes)
      for (const s of series) {
        const groups = new Map()
        for (const b of s.books) {
          if (b.volume_number == null) continue
          const k = `${b.volume_number}|${b.edition_type}|${b.edition_notes ?? ''}`
          ;(groups.get(k) ?? groups.set(k, []).get(k)).push(b)
        }
        for (const g of groups.values()) {
          if (g.length < 2) continue
          g.sort((x, y) => (x.price ?? 0) - (y.price ?? 0))
          for (const b of g.slice(1)) {
            if (b.price == null || b.price === g[0].price) continue
            b.edition_notes = tidy(`${b.edition_notes ?? ''} ชุดราคา ${b.price}`)
            if (b.edition_type === 'regular') b.edition_type = 'special'
            ctx.note('giftbook_price_variant', b.ref)
          }
        }
      }
    },
  },

  hongsamut: {
    // owner decision: print rows only
    dropBook: (b) => (b.edition_notes === 'e-book' ? 'e-book row (print only)' : b.edition_notes === 'episode (digital chapter)' ? 'digital chapter row (print only)' : null),
    dropSeries: (s) => (s.genres.includes('วรรณกรรมไทย') ? 'Thai-original literature (genre วรรณกรรมไทย)' : s.genres.includes('วิชาการ - ความรู้') ? 'academic / non-fiction (genre วิชาการ - ความรู้)' : null),
  },

  jamsai: {
    // owner decision: Thai-original novels are KEPT (the old brand rule is gone); Thai BL / romance are not light novels
    fixMerch(m) {
      if (/Acrylic Bag Charm/i.test(m.title) && m.merch_type !== 'keychain') {
        m.merch_type = 'keychain'
        return 'jamsai_merch_keychain'
      }
      return null
    },
    dropMerch: (m) => (/Special Set\s*แพ็กคู่/.test(m.title) || /^ชุดพรีเมี่ยม.*\+\s*BOX/i.test(m.title) ? 'book bundle (the books are listed separately)' : null),
    fixBook(b) {
      if (b.edition_type === 'boxset' && b.volume_number != null && /เล่ม\s*\d+\s*-\s*\d+/.test(b.title)) {
        b.volume_number = null // "(เล่ม10 - 11)+Box" is a bundle of two volumes
        return 'jamsai_boxset_volume_null'
      }
      return null
    },
    pre(series, ctx) {
      for (const s of series) {
        let t = s.title
        const marked = /\(\s*(?:ฉบับพิมพ์ใหม่|ฉบับปรับปรุงเนื้อหา|ส่งซีเอ็ด)\s*\)|\s+ฉบับ(?:พิมพ์ใหม่|ปรับปรุงเนื้อหา)\s*$/.test(t)
        t = tidy(t.replace(/\(\s*(?:ฉบับพิมพ์ใหม่|ฉบับปรับปรุงเนื้อหา|ส่งซีเอ็ด)\s*\)/g, ' ').replace(/\s+ฉบับ(?:พิมพ์ใหม่|ปรับปรุงเนื้อหา)\s*$/, ' ').replace(/\(\s*\d+\s*เล่มจบ\s*\)/g, ' ').replace(/\(\s*\)/g, ' '))
        const digits = marked ? t.match(/\s(\d{1,2})$/) : null
        if (digits) {
          t = tidy(t.slice(0, digits.index))
          for (const b of s.books) if (b.volume_number == null && b.edition_type === 'regular') b.volume_number = Number(digits[1])
        }
        if (/\(ปกใหม่\)/.test(t)) {
          // Percy Jackson "(ปกใหม่)": a new cover of the same books, merged into the base series as an "other" edition
          t = strip(t, /\(ปกใหม่\)/g)
          for (const b of s.books) if (b.edition_type === 'regular') ((b.edition_type = 'other'), (b.edition_notes = b.edition_notes ?? 'ปกใหม่'))
          ctx.note('jamsai_new_cover_edition', s.ref)
        }
        if (t !== s.title) {
          s.title = t
          ctx.note('jamsai_series_title_cleaned', s.ref)
        }
        // Jamsai prints few real light novels: Thai BL / romance and translated novels alike are "novel"
        if (s.series_type === 'light_novel' && !/ไลท์โนเวล|light novel/i.test(`${s.title} ${s.genres.join(' ')}`)) {
          s.series_type = 'novel'
          for (const b of s.books) if (b.item_type === 'light_novel') b.item_type = 'novel'
          ctx.note('jamsai_light_novel_to_novel', s.ref)
        }
      }
    },
    post(series, ctx) {
      groupJamsaiRiordan(series, ctx)
      // "(New Edition)" next to an older regular listing of the same volume
      const REVISED = /new edition|ฉบับพิมพ์ใหม่|ฉบับปรับปรุง(?:เนื้อหา)?/i
      const text = (x) => `${x.edition_notes ?? ''} ${x.title}`
      for (const s of series) {
        for (const b of s.books) {
          if (b.edition_type !== 'regular' || !REVISED.test(text(b))) continue
          const old = s.books.find((x) => x !== b && x.edition_type === 'regular' && x.volume_number != null && x.volume_number === b.volume_number && !REVISED.test(text(x)))
          if (!old) continue
          b.edition_type = 'other'
          b.edition_notes ??= text(b).match(REVISED)[0]
          ctx.note('jamsai_new_edition_other', b.ref)
        }
      }
    },
  },

  sataporn: {
    dropGenre: IMPRINT_GENRE,
  },

  siaminter: {
    dropGenre: (g) => g === 'Dark', // a scraper default (786 of 795 series), not a real genre
    dropSeries: (s) => (/\(สินค้าขีดสี\)/.test(s.title) ? 'marked / remaindered copy (สินค้าขีดสี)' : null),
    dropBook: (b) =>
      /\(สินค้าขีดสี\)/.test(b.title)
        ? 'marked / remaindered copy (สินค้าขีดสี)'
        : // Phoenix Next's ISBN prefixes: Siam resells some of their titles (e.g. บ้านวิกล); the catalog lists them under Phoenix Next
          /^(?:978616599|978616624)/.test(b.isbn ?? '')
          ? "another publisher's title (Phoenix Next ISBN prefix)"
          : null,
    fixBook(b) {
      if (b.ref === 'siaminter:5236:0' && /เล่ม0\s+7/.test(b.title)) {
        b.volume_number = 7 // "เล่ม0 7" is volume 7; the other volume 0 titles are real volume 0
        return 'siaminter_volume_fixed'
      }
      return null
    },
    pre(series, ctx) {
      for (const s of series) {
        let t = s.title
        let marker = null
        const sp = t.match(SIAM_SPECIAL)
        if (sp) {
          marker = tidy(sp[0].replace(/^\s*\+\s*/, '')).replace(/\(/, ' (').replace(/\s+/g, ' ')
          t = t.slice(0, sp.index)
        }
        for (const re of SIAM_NOISE) t = t.replace(re, ' ')
        t = tidy(t)
        if (marker) {
          for (const b of s.books) {
            if (b.edition_type === 'regular') b.edition_type = 'special'
            if (!b.edition_notes) b.edition_notes = marker
          }
          ctx.note('siaminter_special_set_series', s.ref)
        }
        if (t !== s.title) {
          s.title = t
          ctx.note('siaminter_series_title_cleaned', s.ref)
        }
      }
      // the badge listed as its own series goes to the EXEcutional series
      for (const s of [...series]) {
        if (s.books.length || !/^เข็มกลัดสุ่มลาย EXE/.test(s.title)) continue
        const target = series.find((x) => x !== s && /^EXEcutional/.test(x.title))
        series.splice(series.indexOf(s), 1)
        if (!target) {
          ctx.skip('badge without a series to join', s.ref)
          continue
        }
        for (const m of s.merchandise) target.merchandise.push({ ...m, merch_type: 'character_goods' })
        ctx.note('siaminter_badge_attached', s.ref)
      }
    },
    post(series, ctx) {
      // the book title repeats the series name ("X Y X เล่ม 01"): rebuild it from the series title
      for (const s of series) {
        for (const b of s.books) {
          if (b.volume_number == null || b.edition_type !== 'regular' || !b.title.startsWith(s.title)) continue
          const rest = b.title.slice(s.title.length).replace(/\s*เล่ม(?:ที่)?\s*\d+.*$/s, '').trim()
          if (!rest) continue
          b.title = `${s.title} เล่ม ${pad2(b.volume_number)}${/จบ\s*\)?\s*$/.test(b.title) ? ' (จบ)' : ''}`
          ctx.note('siaminter_book_title_rebuilt', b.ref)
        }
      }
    },
  },

  tama: {
    fixBook(b) {
      const names = []
      if (b.item_type === 'other') {
        b.item_type = 'manga'
        names.push('tama_type_manga')
      }
      if (TAMA_SPECIAL[b.ref] && b.edition_type === 'regular') {
        b.edition_type = 'special'
        b.edition_notes = TAMA_SPECIAL[b.ref]
        names.push('tama_set_special')
      }
      return names
    },
    pre(series, ctx) {
      for (const s of series) {
        if (s.series_type === 'other' && s.books.length && s.books.every((b) => b.item_type === 'manga')) {
          s.series_type = 'manga'
          ctx.note('tama_type_manga', s.ref)
        }
        const t = strip(s.title, /\s+Sleeve SET\s*$/i)
        if (t !== s.title) {
          s.title = t
          ctx.note('tama_series_title_cleaned', s.ref)
        }
      }
    },
    post(series, ctx) {
      for (const s of series) {
        // the only unnumbered regular / hologram rows are volume 1 of a manga (the review says: set 1)
        for (const b of s.books) {
          if (b.volume_number != null || !(b.edition_type === 'regular' || (b.edition_type === 'special' && /hologram/i.test(b.edition_notes ?? '')))) continue
          if (s.books.some((x) => x.volume_number === 1 && x.edition_type === b.edition_type)) continue
          b.volume_number = 1
          ctx.note('tama_volume_1', b.ref)
        }
        // Hologram listings carry a 1:1 promo poster: use the regular volume's cover, else none
        for (const b of s.books) {
          if (b.edition_type === 'regular' || !/hologram/i.test(`${b.title} ${b.edition_notes ?? ''}`)) continue
          const reg = regularSibling(s, b)
          b.cover_url = reg?.cover_url ?? null
          ctx.note(reg?.cover_url ? 'tama_hologram_cover_from_regular' : 'tama_hologram_cover_nulled', b.ref)
        }
      }
    },
  },

  vibulkij: {
    dropGenre: (g) => /^(?:การ์ตูน|หนังสือ|มังงะ|comic|วิบูลย์กิจ|vibulkij)$/i.test(g),
    dropBook: (b) => V_DROP[b.ref] ?? null,
    fixBook(b, s) {
      const names = []
      if (b.publication_date) {
        b.publication_date = null
        names.push('vibulkij_listing_date')
      }
      if (b.edition_notes && /สินค้ามีจำนวนจำกัด/.test(b.edition_notes)) {
        b.edition_notes = b.edition_notes.split(' · ').filter((x) => x !== 'สินค้ามีจำนวนจำกัด').join(' · ') || null
        names.push('vibulkij_stock_note')
      }
      if (V_COVER_NULL.has(b.ref) && b.cover_url) {
        b.cover_url = null // phone photo of the back cover, no flat front among the product images
        names.push('vibulkij_cover_back_photo')
      }
      if (b.ref === 'vibulkij:5456') {
        b.bonus_items = ['Boxset แบบ A และ B', 'โปสเตอร์ A3 10 แบบ']
        names.push('vibulkij_bonus')
      }
      if (V_TAIL.test(b.title)) {
        b.title = b.title.replace(V_TAIL, '').trim()
        names.push('vibulkij_title_tag')
      }
      const n = b.authors.length
      b.authors = b.authors.filter((a) => a !== s.title)
      if (b.authors.length !== n) names.push('vibulkij_author_is_title')
      return names
    },
    pre(series, ctx) {
      const byRef = new Map(series.map((s) => [s.ref, s]))
      const take = (ref) => {
        for (const s of series) {
          const i = s.books.findIndex((b) => b.ref === ref)
          if (i >= 0) return s.books.splice(i, 1)[0]
        }
        return null
      }
      for (const [ref, [to, vol, title]] of Object.entries(V_MOVE)) {
        const t = byRef.get(to)
        const b = t ? take(ref) : null
        if (!b) {
          ctx.note('vibulkij_move_missing', ref)
          continue
        }
        if (vol !== undefined) b.volume_number = vol
        if (title) b.title = title
        t.books.push(b)
        ctx.note('vibulkij_moved', ref)
      }
      for (const [sref, title, books] of V_JOIN) {
        const t = byRef.get(sref)
        if (!t) {
          ctx.note('vibulkij_move_missing', sref)
          continue
        }
        t.title = title
        for (const [ref, vol] of Object.entries(books)) {
          const b = take(ref)
          if (!b) {
            ctx.note('vibulkij_move_missing', ref)
            continue
          }
          b.volume_number = vol
          t.books.push(b)
          ctx.note('vibulkij_joined', ref)
        }
      }
      for (const s of series) {
        if (V_SERIES_TITLE[s.ref]) s.title = V_SERIES_TITLE[s.ref]
        if (V_TAIL.test(s.title)) {
          s.title = s.title.replace(V_TAIL, '').trim()
          ctx.note('vibulkij_title_tag', s.ref)
        }
        s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || V_ORDER(a.title).localeCompare(V_ORDER(b.title), 'th', { numeric: true }))
      }
      // series emptied by the moves are dropped by normalizeFile ("series left without books or merchandise")
    },
  },

  zenshu: {
    fixBook(b, s, raw) {
      const names = []
      if (/ตำหนิ/.test(b.edition_notes ?? '')) {
        // a defective-copy listing at a clearance price, with a stamped template picture
        b.edition_notes = null
        b.price = null
        b.cover_url = null
        names.push('zenshu_defective_copy')
      }
      const t = tidy(b.title.replace(/(เล่ม\s*\d+)(?:\s+\1)+/g, '$1'))
      if (t !== b.title) {
        b.title = t
        names.push('zenshu_title_deduped')
      }
      if (b.synopsis && /^\[BOXSET\]\s*/i.test(b.synopsis)) {
        b.synopsis = b.synopsis.replace(/^\[BOXSET\]\s*/i, '').trim() || null
        names.push('zenshu_boxset_tag_removed')
      }
      return names
    },
    // the shop only has a watermarked 500x500 / 900x900 template for these (the scraper says so): no cover at all
    // here; real covers are added through scripts/cover-overrides.json (book ref -> url)
    pre(series, ctx) {
      const flagged = warnedRefs(ctx, /watermarked template|no cover image on the product page/i)
      for (const s of series) for (const b of s.books) if (flagged.has(b.ref) && b.cover_url) ((b.cover_url = null), ctx.note('zenshu_template_cover_nulled', b.ref))
    },
  },
}

// ---------------------------------------------------------------------------
// Adapter factory
// ---------------------------------------------------------------------------
export function readDataFile(key, dir = DATA_DIR) {
  const file = path.join(dir, `${key}.json`)
  const shown = path.relative(ROOT, file)
  if (!fs.existsSync(file)) throw new FileAdapterError(`${shown} not found. Run the scraper first: node scripts/scrapers/${key}.mjs`)
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    throw new FileAdapterError(`${shown} is not valid JSON (${e.message})`)
  }
}

/** Adapter for scripts/data/<key>.json with the same interface as the network adapters. */
export function createFileAdapter(key) {
  return {
    key,
    publisher: PUBLISHERS[key],
    local: true, // reads a file: no network and no database lookup is needed for a dry run
    interim: INTERIM.has(key), // data still being written: dry runs only
    async collect({ types = ALL_TYPES } = {}) {
      let result
      try {
        result = normalizeFile(readDataFile(key), key, { types, covers: coverOverrides() })
      } catch (e) {
        if (e instanceof FileAdapterError) fail(`${key}: ${e.message}`)
        throw e
      }
      const { notes, stats } = result
      console.log(`  ${stats.rows_in} rows in scripts/data/${key}.json -> ${stats.books_out} books + ${stats.merchandise_out} merchandise in ${stats.series_out} series`)
      const changed = Object.entries(notes).filter(([r]) => r !== 'scraper').map(([r, n]) => `${r} ${n.count}`)
      if (changed.length) console.log(`  normalised / flagged: ${changed.join(', ')}`)
      return result
    },
  }
}
