// Shared parts of the publisher importers: environment, database client, text helpers and
// the import itself (one import_catalog() call per batch of series).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const CACHE_DIR = path.join(ROOT, 'scripts', '.cache')
export const ALL_TYPES = ['light_novel', 'manga', 'novel', 'artbook', 'merchandise']
const BATCH_SERIES = 40

export function fail(msg) {
  console.error(`\n✖ ${msg}\n`)
  process.exit(1)
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function parseArgs(argv) {
  return Object.fromEntries(
    argv.map((a) => {
      const [k, ...v] = a.replace(/^--/, '').split('=')
      return [k, v.length ? v.join('=') : true]
    }),
  )
}

/** .env then .env.local; real environment variables win. */
export function loadEnv() {
  const env = {}
  for (const file of ['.env', '.env.local']) {
    const p = path.join(ROOT, file)
    if (!fs.existsSync(p)) continue
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  return { ...env, ...process.env }
}

/** Service-role client for writes; null when only reading public data is possible. */
export function createDb(env, { write }) {
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith('VITE_') && /^(sb_secret_|eyJ)/.test(String(v)) && !/PUBLISHABLE|ANON/.test(k)) {
      fail(`${k} looks like a secret key. VITE_ variables are published in the website bundle — remove it now and rotate the key in Supabase.`)
    }
  }
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  const secret = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !/^https?:\/\//.test(url)) {
    if (write) fail('VITE_SUPABASE_URL is missing in .env')
    return null
  }
  if (/\/rest\/v1\/?$/.test(url)) fail('VITE_SUPABASE_URL must not end with /rest/v1/ — use https://<project-ref>.supabase.co')
  if (write) {
    if (!secret) fail('SUPABASE_SECRET_KEY is missing. Add it to .env.local (Dashboard → Project Settings → API Keys → Secret keys), or run with --dry-run.')
    if (secret.startsWith('sb_publishable_')) fail('SUPABASE_SECRET_KEY holds the publishable key. The importer needs a secret key (sb_secret_...).')
  }
  const key = secret || env.VITE_SUPABASE_PUBLISHABLE_KEY
  return key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null
}

/** source_refs already in the catalog for a prefix (public read; works in dry runs too). */
export async function existingRefs(db, prefix) {
  const refs = new Set()
  if (!db) return refs
  for (const table of ['books', 'merchandise']) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from(table).select('source_ref').like('source_ref', `${prefix}:%`).range(from, from + 999)
      if (error) return refs
      for (const r of data) refs.add(r.source_ref)
      if (data.length < 1000) break
    }
  }
  return refs
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'",
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', times: '×',
}
export function decode(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+|#39);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
}
export const squash = (s) => s.replace(/[ \t ]+/g, ' ').trim()

/** HTML -> plain paragraphs. */
export function htmlToText(html) {
  if (!html) return ''
  const text = decode(
    html
      .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
  return text.split('\n').map(squash).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export const splitNames = (s) =>
  s.split(/\s*[,/、，]\s*|\s+และ\s+|\s*&\s*/).map((n) => squash(n).replace(/[()（）]/g, '').trim()).filter((n) => n.length >= 2 && n.length <= 80)

export const norm = (s) => s.toLowerCase().normalize('NFKC').replace(/[\s\-–—:~!?.,'"“”‘’()[\]【】]+/g, '')
export const shortHash = (s) => {
  let h = 2166136261
  for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 16777619)
  return (h >>> 0).toString(36)
}

const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม']
/**
 * Thai date -> "YYYY-MM-DD" (Buddhist era years are converted). The day is optional:
 * "25 พฤศจิกายน 2569" -> "2026-11-25", "ตุลาคม 2569" (month and year only) -> "2026-10-01".
 */
export function thaiMonthDate(s) {
  const m = String(s ?? '').match(/(?:(\d{1,2})\s+)?(มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม)\s+(\d{4})/)
  if (!m) return null
  let year = Number(m[3])
  if (year > 2400) year -= 543
  const day = m[1] ? Number(m[1]) : 1
  if (year < 1900 || year > 2200 || day < 1 || day > 31) return null
  return `${year}-${String(THAI_MONTHS.indexOf(m[2]) + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Valid 13-digit ISBN (dashes allowed), else null. */
export function cleanIsbn(v) {
  const d = String(v ?? '').replace(/[^0-9Xx]/g, '')
  return /^97[89]\d{10}$/.test(d) ? d : null
}

// Order matters: the first match wins ("Acrylic Stand Key Chain" is a keychain).
const MERCH_RULES = [
  [/key ?chain|key ?holder|pendant|charm|strap|พวงกุญแจ/i, 'keychain'],
  [/acrylic (character |petit |big )?(stand|figure)|สแตนดี้|standee|diorama|sns plate/i, 'acrylic_stand'],
  [/nendoroid|figma|figure|q posket|luminasta|good ?smile|model kit|ฟิกเกอร์/i, 'figure'],
  [/tapestry|wall scroll|ผ้าแขวน/i, 'tapestry'],
  [/shikishi|bromide|art print|art board|canvas/i, 'art_print'],
  [/poster|โปสเตอร์/i, 'poster'],
  [/post ?card|โปสการ์ด/i, 'postcard'],
  [/bookmark|ที่คั่น/i, 'bookmark'],
  [/plush|\bnui\b|doll|mascot|blind box|ตุ๊กตา/i, 'collectible'],
  [/art collection|art ?book|illustration/i, 'art_collection'],
  [/badge|button|clear (file|folder)|sticker|t-shirt|\btee\b|bag|pouch|case|mouse ?pad|pillow|towel|magnet|card|ticket|clip|mask|note|mug|coaster|plate|panel|twilly|scrunchie|เข็มกลัด|แฟ้ม|สติ๊กเกอร์|กระเป๋า|เสื้อ|ผ้าผูกผม|ยางมัดผม|ที่รองแก้ว|แผ่นหินรองแก้ว/i, 'character_goods'],
]
export const merchType = (title) => MERCH_RULES.find(([re]) => re.test(title))?.[1] ?? 'other'

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------
export function summarize(series, warnings, skipped) {
  const count = (fn) => series.reduce((n, s) => n + fn(s), 0)
  return {
    series: series.length,
    books: count((s) => s.books.length),
    special_editions: count((s) => s.books.filter((b) => b.edition_type !== 'regular').length),
    merchandise: count((s) => s.merchandise.length),
    with_synopsis: count((s) => s.books.filter((b) => b.synopsis).length),
    with_isbn: count((s) => s.books.filter((b) => b.isbn).length),
    skipped,
    warnings: warnings.length,
  }
}

/** scripts/cover-overrides.json: book source_ref -> a cleaner cover than the shop's own picture. */
export function coverOverrides() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'cover-overrides.json'), 'utf8')).covers ?? {}
  } catch {
    return {}
  }
}

export async function importSeries(db, publisher, series, { overwrite }) {
  const totals = {}
  const covers = coverOverrides()
  for (const s of series) for (const b of s.books) if (covers[b.ref]) b.cover_url = covers[b.ref]
  for (let i = 0; i < series.length; i += BATCH_SERIES) {
    const batch = series.slice(i, i + BATCH_SERIES)
    const { data, error } = await db.rpc('import_catalog', { p_payload: { publisher, series: batch }, p_overwrite: overwrite })
    if (error) {
      if (/import_catalog/.test(error.message) && /(find|exist)/i.test(error.message)) {
        fail('The database has no import_catalog() function yet. Run: npx supabase db push --remote')
      }
      fail(`Batch ${i / BATCH_SERIES + 1} failed: ${error.message}${error.details ? ` (${error.details})` : ''}`)
    }
    for (const [k, v] of Object.entries(data ?? {})) totals[k] = (totals[k] ?? 0) + v
    process.stdout.write(`\r  imported ${Math.min(i + BATCH_SERIES, series.length)}/${series.length} series`)
  }
  process.stdout.write('\n')

  // Bonus items of special editions and release dates.
  const extras = series.flatMap((s) =>
    s.books
      .filter((b) => b.bonus_items?.length || b.publication_date)
      .map((b) => ({
        ref: b.ref,
        ...(b.bonus_items?.length ? { bonus_items: b.bonus_items } : {}),
        ...(b.publication_date ? { publication_date: b.publication_date } : {}),
      })),
  )
  let saved = 0
  for (let i = 0; i < extras.length; i += 500) {
    const { data, error } = await db.rpc('import_book_extras', { p_items: extras.slice(i, i + 500) })
    if (error) {
      console.warn(`  bonus items skipped: ${error.message} (run: npx supabase db push --remote)`)
      break
    }
    saved += data ?? 0
  }
  return { ...totals, bonus_items_updated: saved }
}

// ---------------------------------------------------------------------------
// Normalisation shared by every importer, so the weekly import does not recreate what the one-off
// clean-up removed (genre synonyms, labelled / joined credits, shop notices in synopses).
// ---------------------------------------------------------------------------

// [source genre, canonical genre | null]. null = not a genre (a person, a title, a shop label): dropped.
// A source can appear twice: it maps to two genres. Matching is case-insensitive.
const GENRE_ALIAS_PAIRS = [
  // Fantasy
  ['Fatasy', 'Fantasy'], ['แฟนตาซี', 'Fantasy'], ['แฟนตาชี', 'Fantasy'], ['แฟนซี', 'Fantasy'],
  ['แนวเรื่องแฟนตาซี', 'Fantasy'], ['250 แฟนตาซี', 'Fantasy'], ['แฟนตาซีMI TAGAWA', 'Fantasy'],
  // Action
  ['แอ็คชั่น', 'Action'], ['แอคชั่น', 'Action'], ['แอ๊คชั่น', 'Action'], ['แอ็คชั้น', 'Action'],
  ['แอ็คชั่นYOSUKE NAKAMARU', 'Action'], ['ต่อสู้', 'Action'], ['ยากุซ่า-นักเลง', 'Action'],
  ['แอ็คชั่นไซไฟ', 'Action'], ['แอ็คชั่นไซไฟ', 'Science Fiction'],
  // Comedy
  ['ตลก', 'Comedy'], ['ตลกเฮฮา', 'Comedy'], ['ตกล', 'Comedy'], ['ตกลเฮฮา', 'Comedy'],
  ['Love Comedy', 'Romantic Comedy'],
  // Mystery
  ['สืบสวน', 'Mystery'], ['นักสืบ', 'Mystery'], ['นักสืบ - สืบสวน', 'Mystery'], ['นักสืบ-สืบสวน', 'Mystery'],
  ['ปริศนา สืบสวน', 'Mystery'],
  // Drama
  ['ดราม่า', 'Drama'], ['ดราม่่า', 'Drama'], ['ชีวิต', 'Drama'], ['ชีวติ', 'Drama'], ['ปรัชญา+สังคม', 'Drama'],
  // Sport
  ['กีฬา', 'Sport'], ['กี่ฬา', 'Sport'], ['สปอร์ต', 'Sport'],
  // Horror / Sci-Fi / Supernatural / Psychological / Medical
  ['สยองขวัญ', 'Horror'],
  ['Sci-Fi', 'Science Fiction'], ['ไซไฟ', 'Science Fiction'], ['วิทยาศาสตร์', 'Science Fiction'], ['วิทยศาสตร์', 'Science Fiction'],
  ['พลังจิต', 'Supernatural'], ['Psychology', 'Psychological'], ['แพทย์', 'Medical'],
  // Romance / School
  ['Love Romantic', 'Romance'], ['โรแมนติค', 'Romance'],
  ['รัก+วัยรุ่น', 'Romance'], ['รัก+วัยรุ่น', 'School'], ['รัก + วัยรุ่น', 'Romance'], ['รัก + วัยรุ่น', 'School'],
  ['รัก+วันรุ่น', 'Romance'], ['รัก+วันรุ่น', 'School'], ['แนวเรื่อง รัก + วัยรุ่น', 'Romance'], ['แนวเรื่อง รัก + วัยรุ่น', 'School'],
  ['วัยรุ่น', 'School'], ['School Life', 'School'],
  // Adventure
  ['ผจญภัย', 'Adventure'], ['ผจญภัย + แฟนตาซี', 'Adventure'], ['ผจญภัย + แฟนตาซี', 'Fantasy'],
  ['ผจญภัย แฟนตาซี', 'Adventure'], ['ผจญภัย แฟนตาซี', 'Fantasy'],
  // Food / Harem / Shojo / Shounen / Yuri / Slice of life
  ['อาหาร', 'Food'], ['อาหา', 'Food'], ['Cooking', 'Food'], ['ฮาเร็ม', 'Harem'],
  ['Shoujo', 'Shojo'], ['โชโจ', 'Shojo'], ['shonen', 'Shounen'],
  ['Lily', 'Yuri'], ["Girls' Love", 'Yuri'], ['Girls’ Love', 'Yuri'], ['Diary', 'Slice of Life'],
  // Novel origin labels
  ['นิยายจีนโบราณ', 'Chinese Novel'], ['นิยายแปล', 'Translated Novel'],
  // Not genres: person names, a title, shop labels
  ['ATSUSHI NAMIKIRI', null], ['Hosokawa Chieko', null], ['ISUKE UMADA', null], ['Kazuhiro Fujita', null],
  ['KEN WAKUI', null], ['NANASHI', null], ['โจจิ โมริคาว่า', null], ['ADACHI MITSURU', null], ['MIX มิกซ์', null],
  ['คุณชายวิปริตกับเมดสาวรอบจัด', null], ['How To', null], ['Magazine', null],
]
/** lowercased source genre -> canonical genre names, or null (drop). Same table as block S1 of the data clean-up. */
export const GENRE_ALIASES = new Map()
for (const [src, dst] of GENRE_ALIAS_PAIRS) {
  const key = src.toLowerCase()
  if (dst === null) GENRE_ALIASES.set(key, null)
  else GENRE_ALIASES.set(key, [...(GENRE_ALIASES.get(key) ?? []), dst])
}

/** Genre names through GENRE_ALIASES: renamed, dropped, de-duplicated (case-insensitive), order kept. */
export function normalizeGenres(list) {
  const out = []
  const seen = new Set()
  for (const g of list ?? []) {
    const mapped = GENRE_ALIASES.has(String(g).trim().toLowerCase()) ? GENRE_ALIASES.get(String(g).trim().toLowerCase()) : [g]
    for (const name of mapped ?? []) {
      const k = name.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      out.push(name)
    }
  }
  return out
}

const CREDIT_LABEL = /^\s*(?:โดย|เรื่อง|ภาพโดย|ภาพ|illustration|illust|art|manga|story)\s*:\s*/i
// "ซุนงิคุ นากามุระ NAKAMURA Shungiku": Thai text followed by its romaji copy -> keep the Thai part
const ROMAJI_COPY = /^([^A-Za-z]*[^\sA-Za-z])\s+[A-Za-z][A-Za-z .'-]*$/

/**
 * One credit field -> the clean names in it: the label ("โดย :", "ภาพ :", "Illustration :"), a trailing
 * "(Other Work)" or " Illustrator" and everything after 📒 are cut; joined names are split on , • 、 & and " x ";
 * a romaji copy after Thai text is dropped; digits, ISBNs, times and single characters are not people.
 */
export function normalizeCredit(name) {
  const s = String(name ?? '')
    .replace(CREDIT_LABEL, '')
    .replace(/\s*📒.*$/su, '')
    .replace(/\s+Illustrator$/i, '')
    .replace(/\s*\([^()]*\)\s*$/, '')
  const out = []
  const seen = new Set()
  for (const raw of s.split(/\s*(?:,|•|、|\s&\s|\sx\s)\s*/)) {
    const part = squash(raw).replace(ROMAJI_COPY, '$1')
    if (!part || [...part].length < 2 || /^[\d-]{6,}$/.test(part) || /^\d+$/.test(part) || /^\d{1,2}:\d{2}$/.test(part)) continue
    if (seen.has(part.toLowerCase())) continue
    seen.add(part.toLowerCase())
    out.push(part)
  }
  return out
}

/**
 * Leading lines of a synopsis that are a shop notice (pre-order window, shipping, "report a defective copy",
 * order conditions), not the story. Same expression as block S3 of the data clean-up.
 */
export const SHOP_NOTICE = /^(?:[^\n]*(?:สินค้าพรีออเดอร์|เปิดพรีออเดอร์|PRE-ORDER|ทยอยจัดส่ง|โดยจะส่งให้|สามารถสั่งซื้อได้ตั้งแต่|เงื่อนไขการสั่งซื้อ|แจ้งเปลี่ยนสินค้าชำรุด|สินค้าโปรโมชั่น)[^\n]*(?:\r?\n|$)+)+/i
export const stripShopNotice = (text) => String(text ?? '').replace(SHOP_NOTICE, '').trim()
