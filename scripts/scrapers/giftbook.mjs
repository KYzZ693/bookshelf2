// Gift Book Publishing adapter (https://www.giftbookpublishing.com).
//
// The shop runs LnwShop (v2): server-rendered pages, no public API. Products are listed in the
// sitemaps (sitemap.xml -> general + category/N sitemaps). Each product page carries its data in an
// inline `var payload = {...}` JSON object (name, price, price_old, code, images, short_description,
// category ...) plus the visible description block, which is read for ISBN and credits.
//
// Usage:
//   node scripts/scrapers/giftbook.mjs            crawl (cached), then write scripts/data/giftbook.json
//   node scripts/scrapers/giftbook.mjs --offline  rebuild from the cache only, no network
//   node scripts/scrapers/giftbook.mjs --max 20   limit to the first 20 products (quick tests)
//
// Politeness: User-Agent "BookShelfImporter/1.0 (catalog sync)", at most one request per second,
// robots.txt honoured (Disallow and Crawl-delay), 404s are not retried, other failures retried twice
// with backoff and then recorded as warnings. Raw responses are cached under scripts/.cache/giftbook.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const key = 'giftbook'
export const publisher = 'Gift Book'

const here = path.dirname(fileURLToPath(import.meta.url))
const SCRIPTS = path.resolve(here, '..')
const CACHE = path.join(SCRIPTS, '.cache', 'giftbook')
const OUT = path.join(SCRIPTS, 'data', 'giftbook.json')
const SITE = 'https://www.giftbookpublishing.com'
const UA = 'BookShelfImporter/1.0 (catalog sync)'
const LOW_RES_WIDTH = 300
const SKIP_REASONS = {
  gift: 'gift / shipping / wrapping service',
  unrelated: 'non-book unrelated goods',
  bundle: 'discount re-bundle of books already listed',
}

const args = process.argv.slice(2)
const OFFLINE = args.includes('--offline')
const MAX = args.includes('--max') ? Number(args[args.indexOf('--max') + 1]) : Infinity

const warnings = []
const warn = (msg) => {
  warnings.push(msg)
  console.warn(`  warning: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const squash = (s) => String(s ?? '').replace(/[\s\u00a0]+/g, ' ').trim()

// ---------------------------------------------------------------------------
// HTTP: cached, throttled, retried
// ---------------------------------------------------------------------------
let crawlDelay = 1000
let lastRequest = 0
async function throttle() {
  const wait = lastRequest + crawlDelay - Date.now()
  if (wait > 0) await sleep(wait)
  lastRequest = Date.now()
}

const cacheFile = (name) => path.join(CACHE, name)

/** Returns the body text, '' for a 404 (cached as such), or null when the request failed. */
async function getText(url, name) {
  const file = cacheFile(name)
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8')
  if (OFFLINE) return null
  for (let attempt = 1; attempt <= 3; attempt++) {
    await throttle()
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xml;q=0.9,*/*;q=0.5' } })
      if (res.status === 404 || res.status === 410) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, '')
        return ''
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = await res.text()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, body)
      return body
    } catch (e) {
      if (attempt === 3) {
        warn(`request failed (${e.message}): ${url}`)
        return null
      }
      await sleep(2000 * 2 ** (attempt - 1))
    }
  }
  return null
}

/** Reads the first bytes of an image (enough for the header) and returns its pixel size. */
async function probeImage(url) {
  if (OFFLINE) return null
  for (let attempt = 1; attempt <= 3; attempt++) {
    await throttle()
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'image/*', range: 'bytes=0-131071' } })
      if (!res.ok) return res.status === 404 ? { w: 0, h: 0 } : null
      const reader = res.body.getReader()
      const chunks = []
      let total = 0
      let size = null
      while (!size && total < 131072) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        total += value.length
        size = imageSize(Buffer.concat(chunks))
      }
      await reader.cancel().catch(() => {})
      return size ?? { w: 0, h: 0 }
    } catch (e) {
      if (attempt === 3) {
        warn(`image probe failed (${e.message}): ${url}`)
        return null
      }
      await sleep(2000 * 2 ** (attempt - 1))
    }
  }
  return null
}

/** Pixel size from a PNG / JPEG / WebP header. */
export function imageSize(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const fmt = buf.toString('ascii', 12, 16)
    if (fmt === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) }
    if (fmt === 'VP8L') {
      const b = buf.readUInt32LE(21)
      return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }
    }
    if (fmt === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff }
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++
        continue
      }
      const m = buf[i + 1]
      if (m === 0xff) {
        i++
        continue
      }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) }
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) i += 2
      else i += 2 + buf.readUInt16BE(i + 2)
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------
let disallow = []
async function readRobots() {
  const text = (await getText(`${SITE}/robots.txt`, 'robots.txt')) ?? ''
  let applies = false
  for (const raw of text.split('\n')) {
    const line = raw.split('#')[0].trim()
    const [field, ...rest] = line.split(':')
    const value = rest.join(':').trim()
    if (/^user-agent$/i.test(field)) applies = value === '*'
    else if (applies && /^disallow$/i.test(field) && value) disallow.push(value)
    else if (applies && /^crawl-delay$/i.test(field) && Number(value) > 0) crawlDelay = Math.max(crawlDelay, Number(value) * 1000)
  }
}
const allowed = (url) => {
  const p = new URL(url).pathname
  return !disallow.some((d) => p.startsWith(d))
}

// ---------------------------------------------------------------------------
// Sitemaps -> products (id, URL as listed, category id)
// ---------------------------------------------------------------------------
const decodeEntities = (s) =>
  String(s ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

export function sitemapLocs(xml) {
  return [...String(xml ?? '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeEntities(m[1]))
}

async function discoverProducts() {
  const products = new Map() // id -> { id, url, cat }
  const seenSitemaps = new Set()
  const queue = [{ url: `${SITE}/sitemap.xml`, name: 'sitemap.xml' }]
  while (queue.length) {
    const { url, name } = queue.shift()
    if (seenSitemaps.has(url)) continue
    seenSitemaps.add(url)
    if (!allowed(url)) continue
    const xml = await getText(url, `sitemaps/${name}`)
    if (!xml) continue
    const cat = url.match(/\/category\/(\d+)\/sitemap\.xml/)?.[1] ?? null
    for (const loc of sitemapLocs(xml)) {
      if (/\/sitemap\.xml$/.test(loc)) {
        queue.push({ url: loc, name: loc.replace(SITE, '').replace(/^\//, '').replace(/\//g, '_') })
        continue
      }
      const m = loc.match(/\/product\/(\d+)(?:\/|$|\?)/)
      if (m) {
        const id = Number(m[1])
        if (!products.has(id)) products.set(id, { id, url: loc, cat: cat ? Number(cat) : null })
      }
    }
  }
  return products
}

// ---------------------------------------------------------------------------
// Product page -> raw fields
// ---------------------------------------------------------------------------
/** Balanced JSON object starting at text[start] === '{' (string-aware). */
function jsonObjectAt(text, start) {
  let depth = 0
  let inStr = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      if (c === '\\') i++
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return JSON.parse(text.slice(start, i + 1))
  }
  return null
}

export function extractPayload(html) {
  const at = html.indexOf('var payload = ')
  if (at < 0) return null
  try {
    return jsonObjectAt(html, html.indexOf('{', at))?.pdata ?? null
  } catch {
    return null
  }
}

/** Visible text of the page (scripts, styles and tags removed), one line per block. */
export function visibleText(html) {
  const cut = html.indexOf('วิธีการสั่งซื้อสินค้า')
  let t = cut > 0 ? html.slice(0, cut) : html
  t = t
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  return decodeEntities(t)
    .split('\n')
    .map((l) => squash(l))
    .filter(Boolean)
}

// ---------------------------------------------------------------------------
// Parsing helpers (titles, credits, ISBN, dates)
// ---------------------------------------------------------------------------
export function cleanIsbn(text) {
  const digits = String(text ?? '').replace(/[^0-9]/g, '')
  return /^97[89]\d{10}$/.test(digits) ? digits : null
}

export function findIsbn(lines) {
  for (const line of lines) {
    if (!/ISBN|บาร์โค้ด|barcode|รหัส/i.test(line) && !/97[89][\d -]{9,16}/.test(line)) continue
    for (const m of line.matchAll(/97[89][\d-]{10,17}/g)) {
      const isbn = cleanIsbn(m[0])
      if (isbn) return isbn
    }
  }
  return null
}

const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม']
/** "1 ตุลาคม 2569", "ตุลาคม 2569" (Buddhist era) -> "2026-10-01"; ISO-like strings pass through. */
export function parseDate(text) {
  const s = squash(text)
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${Number(m[1]) > 2400 ? Number(m[1]) - 543 : m[1]}-${m[2]}-${m[3]}`
  const mi = THAI_MONTHS.findIndex((n) => s.includes(n))
  const y = s.match(/(\d{4})/)?.[1]
  if (mi < 0 || !y) return null
  const day = s.match(/(\d{1,2})\s*(?:ต\.ค\.|ม\.ค\.)?/)
  const year = Number(y) > 2400 ? Number(y) - 543 : Number(y)
  const d = day && Number(day[1]) <= 31 && s.indexOf(day[1]) < s.indexOf(THAI_MONTHS[mi]) ? Number(day[1]) : 1
  return `${year}-${String(mi + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export const money = (v) => {
  const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

const ROLE_WORDS = /^(?:เรื่อง|ภาพ|แปล|ผู้แต่ง|ผู้เขียน|นักเขียน|ผู้วาด|ภาพประกอบ|ออกแบบ|ตัวละคร|ผู้แปล|original|story|art|illustration|translation)\s*/i
export function splitCredits(value) {
  return [
    ...new Set(
      String(value ?? '')
        .replace(/\s*[(（][^)）]*[)）]/g, '')
        .split(/\s*[\/,、]\s*|\s+และ\s+/)
        .map((s) => squash(s.replace(ROLE_WORDS, '')))
        .filter((s) => s && s.length > 1 && !/^(?:-+|n\/?a|ไม่ระบุ)$/i.test(s)),
    ),
  ]
}

const LABEL = {
  authors: /^(?:ผู้แต่ง|ผู้เขียน|นักเขียน|เรื่อง)\s*[:：]?\s*(.+)$/,
  illustrators: /^(?:ผู้วาด|ภาพ(?:ประกอบ)?|วาดภาพ|ผู้วาดภาพประกอบ)\s*[:：]?\s*(.+)$/,
  translators: /^(?:ผู้แปล|แปล(?:โดย)?)\s*[:：]?\s*(.+)$/,
  date: /^(?:วันที่วางจำหน่าย|วางจำหน่าย|วันวางจำหน่าย)\s*[:：]?\s*(.+)$/,
}

export function credits(lines) {
  const out = { authors: [], illustrators: [], translators: [], date: null }
  for (const line of lines) {
    for (const [k, re] of Object.entries(LABEL)) {
      const m = line.match(re)
      if (!m) continue
      if (k === 'date') out.date ??= parseDate(m[1])
      else out[k].push(...splitCredits(m[1]))
    }
  }
  return { ...out, authors: [...new Set(out.authors)], illustrators: [...new Set(out.illustrators)], translators: [...new Set(out.translators)] }
}

// ---------------------------------------------------------------------------
// Titles
// ---------------------------------------------------------------------------
const PUBLISHER_TAG = /\s*[\[(（]?\s*Gift\s*Book(?:\s*Publishing)?\s*[\])）]?\s*/gi

/** Shop prefix and the form of the product: "(นิยาย) ..." light novel, "การ์ตูน ..." manga. */
export function formatOf(rawTitle) {
  const t = squash(rawTitle)
  if (/^[(（]\s*นิยาย\s*[)）]/.test(t)) return 'light_novel'
  if (/^การ์ตูน\b/.test(t)) return 'manga'
  return null
}

export function stripPrefix(rawTitle) {
  return squash(
    squash(rawTitle)
      .replace(/^[(（]\s*นิยาย\s*[)）]\s*/, '')
      .replace(/^การ์ตูน\s+/, '')
      .replace(PUBLISHER_TAG, ' '),
  )
}

const EDITION_RULES = [
  [/\bLimited\s*Edition\b|ฉบับ\s*limited|\bLimited\b|ลิมิเต็ด/i, 'limited'],
  [/\bBox\s*-?\s*set\b|บ็อกซ์เซ็ต|บ็อกซ์เซต|ชุดกล่อง/i, 'boxset'],
  [/ฉบับพิเศษ|\bSpecial\s*Edition\b|\bSpecial\b|พิเศษ/i, 'special'],
  [/\bExclusive\b|เฉพาะ(?:ที่)?ร้าน/i, 'exclusive'],
]

/**
 * Splits the cleaned title into the series name, the volume number and the edition words.
 * Volume forms seen in the shop: "NAME 01.subtitle", "NAME เล่ม 1", "NAME 1", "NAME 01 (ฉบับ...)".
 */
export function parseVolume(title) {
  let t = title
  const notes = []
  // Edition / variant wording inside brackets or at the end.
  const bonus = []
  t = t.replace(/[(（]\s*แถม\s*([^)）]+)[)）]/g, (_, b) => (bonus.push(squash(b)), ' '))
  t = t.replace(/\s*แถม\s+(.+?)$/, (_, b) => (bonus.push(squash(b)), ''))
  for (const m of t.match(/[(（]\s*(?:ปก[^)）]*)[)）]|ปก\S+/g) ?? []) notes.push(squash(m.replace(/[()（）]/g, '')))
  const cover = t.match(/ปก(?:ธรรมดา|พิเศษ|การ์ตูน|นิยาย)?/)
  if (cover) notes.push(cover[0])
  t = squash(t.replace(/\s*[(（]?\s*ปก[^)）]*[)）]?/g, ' '))
  let edition = 'regular'
  for (const [re, e] of EDITION_RULES) {
    if (re.test(t)) {
      edition = e
      break
    }
  }
  const m = t.match(/^(.*?)[\s.]*(?:เล่ม\s*)?(\d{1,3}(?:\.\d)?)(?=[\s.:]|$)(.*)$/)
  if (!m) return { series: t, volume: null, edition, notes, bonus, subtitle: '' }
  return {
    series: squash(m[1]).replace(/[\s:\-–]+$/, ''),
    volume: Number(m[2]),
    edition,
    notes,
    bonus,
    subtitle: squash(m[3]).replace(/^[.:\-–\s]+/, ''),
  }
}


// ---------------------------------------------------------------------------
// Product -> catalog rows
// ---------------------------------------------------------------------------
const GIFT_RE = /ค่าจัดส่ง|ค่าส่ง|ของขวัญ|ห่อของขวัญ|บริการห่อ|ค่าบริการ|shipping|gift wrap/i
const MERCH_TYPES = [
  ['acrylic_stand', /อะคริลิก|อะคริลิค|แอคคริลิค|แอคริลิค|acrylic|สแตนด์|stand/i],
  ['keychain', /พวงกุญแจ|keychain|key ?ring/i],
  ['poster', /โปสเตอร์|poster/i],
  ['tapestry', /ผ้าแขวน|tapestry|ผ้าแบนเนอร์/i],
  ['postcard', /โปสการ์ด|postcard/i],
  ['bookmark', /ที่คั่น|bookmark/i],
  ['figure', /ฟิกเกอร์|figure|ตุ๊กตา|nendoroid/i],
  ['art_print', /art ?print|อาร์ตพริ้นท์|อาร์ตปริ้นท์/i],
  ['art_collection', /artbook|อาร์ตบุ๊ค|art ?book|art ?collection/i],
  ['collectible', /badge|กล่องสุ่ม|สุ่ม|collectible|สติกเกอร์|sticker|clear ?file|แฟ้ม/i],
  ['character_goods', /ของที่ระลึก|goods|เครื่องเขียน|กระเป๋า|เสื้อ|แก้วมัค|mug/i],
]
export const merchType = (title) => MERCH_TYPES.find(([, re]) => re.test(title))?.[0] ?? 'other'

// "(นิยาย) ...", "[นิยาย] ...", "(การ์ตูน) ...", "(การ์ตูนBL) ...", or the spec form "การ์ตูน ..."
const BOOK_PREFIX = /^\s*(?:[(（\[]\s*(นิยาย|การ์ตูน\s*(?:BL|SET)?|การ์ตูน)\s*[)）\]]|(การ์ตูน|นิยาย)\s+)/i
// Edition wording: "(ปกธรรมดา)", "(ปกพิเศษ+โปสการ์ด)" as a whole bracket, or "ปกพิเศษ" / "ปก2ด้าน" glued to the name
const COVER_WORD = /\s*[(（]\s*ปก[^)）]*[)）]|ปก(?:ธรรมดา|พิเศษ|2ด้าน|2 ด้าน)/g
const BONUS_TAIL = /\s*แถม\s+(.+)$/

/** Splits one shop title into the parts the catalog needs, or null when it is not a book. */
export function parseBookName(raw) {
  const name = squash(decodeEntities(raw))
  const m = name.match(BOOK_PREFIX)
  if (!m) return null
  const kind = m[1] || m[2]
  const format = /นิยาย/.test(kind) ? 'light_novel' : 'manga'
  const bl = /BL/i.test(kind)
  let t = squash(name.slice(m[0].length))

  // Parts joined by " + " are bonuses ("+ clear card 3 ใบ"). A "+" glued to words is part of the title.
  const segs = t.split(/\s\+\s/).map(squash).filter(Boolean)
  let main = segs[0] ?? ''
  const bonus = segs.slice(1)
  const tail = main.match(BONUS_TAIL)
  if (tail) {
    bonus.unshift(squash(tail[1]))
    main = main.slice(0, tail.index)
  }

  const covers = []
  main = main.replace(COVER_WORD, (c) => {
    covers.push(c)
    return ' '
  })
  main = squash(main)

  // The option is the cover wording plus any bonus ("ปกพิเศษ แถม clear card 3 ใบ + โปสเตอร์ผ้า").
  // It goes into the title and the edition notes so that sibling products of one volume stay apart.
  const coverText = covers.map((c) => squash(c.replace(/[()（）]/g, ''))).join(' ')
  const option = [coverText, bonus.length ? `แถม ${bonus.join(' + ')}` : ''].filter(Boolean).join(' ') || null

  // special only for a special cover; boxset only for Box wording or a multi-volume combination (not "SET").
  let edition = 'regular'
  const wording = `${main} ${covers.join(' ')}`
  if (covers.some((c) => /พิเศษ/.test(c))) edition = 'special'
  if (/Limited|ลิมิเต็ด/i.test(wording)) edition = 'limited'
  if (/box\s*-?\s*set|บ็อกซ์/i.test(wording)) edition = 'boxset'

  const base = { main, option, notes: option ? [option] : [], bonus, format, bl, edition }

  // Several volumes in one product ("เล่ม 3+4", "เล่ม 22+23+24"): a boxset with no single volume number.
  const multi = main.match(/เล่ม\s*(\d+(?:\.\d+)?(?:\s*(?:\+|-|–|และ)\s*\d+(?:\.\d+)?)+)/)
  if (multi) {
    const nums = multi[1].split(/\s*(?:\+|-|–|และ)\s*/)
    return finish({ ...base, series: main.slice(0, multi.index), volume: null, edition: 'boxset', notes: [...base.notes, `เล่ม ${nums.join('+')}`] })
  }

  const v = main.match(/เล่ม\s*(\d+(?:\.\d+)?)/)
  if (v) return finish({ ...base, series: main.slice(0, v.index), volume: Number(v[1]) })

  // "NAME 01.subtitle", "NAME 8", "NAME 1 SUBTITLE": a standalone number, unless it follows "ที่" ("ชีวิตลูปที่ 7").
  for (const n of main.matchAll(/(^|\s)(\d{1,3})(?!\.\d)(?=[.\s]|$)/g)) {
    const before = main.slice(0, n.index + n[1].length)
    if (/ที่\s*$/.test(before)) continue
    return finish({ ...base, series: before, volume: Number(n[2]) })
  }
  // A number stuck to the end of the name: "ภาค if mafia1", "ภาค kalego gaiden1".
  const glued = main.match(/^(.*[A-Za-z\u0E00-\u0E7F])(\d{1,3})$/)
  if (glued) return finish({ ...base, main: `${glued[1]} ${glued[2]}`, series: glued[1], volume: Number(glued[2]) })
  return finish({ ...base, series: main, volume: null })
}

function finish(p) {
  const series = squash(p.series).replace(/[\s:\-–.]+$/, '') || squash(p.main)
  const title = squash(p.option ? `${p.main} (${p.option})` : p.main)
  return { title, series, volume: p.volume, format: p.format, bl: p.bl, edition: p.edition, notes: p.notes, bonus: p.bonus }
}

const norm = (s) =>
  squash(s)
    .replace(/\s*\(นิยาย\)$/, '')
    .replace(/ปิศาจ/g, 'ปีศาจ') // the shop spells it both ways
    .replace(/[\s\-–:.,!?"'“”]+/g, '')
    .toLowerCase()
// Series key: tolerant of a number stuck to the end of the part name ("ภาค kalego gaiden1").
const seriesKey = (s) => norm(s).replace(/\d+$/, '')
const mostCommon = (xs) => {
  const c = new Map()
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1)
  return [...c].sort((a, b) => b[1] - a[1])[0][0]
}

const slugOf = (s) =>
  squash(s)
    .toLowerCase()
    .replace(/[^a-z0-9ก-๙]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'x'

/** Regular price: the crossed-out price when there is one, else the price (price is the sale price). */
const regularPrice = (pd) => {
  const old = money(pd.price_old)
  const now = money(pd.price)
  if (old && now && old >= now) return old
  return now ?? old
}

const SYNOPSIS_HEAD = /^(?:เรื่องย่อ|ไฮไลท์)\s*$/
function synopsisOf(pd) {
  const lines = decodeEntities(pd.short_description ?? '').split('\n').map(squash)
  while (lines.length && (!lines[0] || SYNOPSIS_HEAD.test(lines[0]))) lines.shift()
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return text ? text.slice(0, 20000) : null
}

/**
 * Cover: the widest portrait image of the product's gallery. A flat front cover is portrait (~2:3);
 * anything with width/height above 0.9 (landscape posters such as the "รายละเอียดเซ็ต" art) is skipped.
 * No portrait image gives null and a warning.
 */
async function pickCover(images, dims, probe, warns, label) {
  const cands = [...new Set(images.filter(Boolean))]
  let best = null
  for (const url of cands) {
    if (!dims[url] && probe) {
      const got = await probeImage(url)
      if (got) dims[url] = got
    }
    const d = dims[url]
    if (!d || !d.w || !d.h) continue
    if (d.w / d.h > 0.9) continue
    if (!best || d.w > best.d.w) best = { url, d }
  }
  if (!best) {
    warns.push(`no portrait cover image in the gallery, cover left empty: ${label}`)
    return null
  }
  if (best.d.w < LOW_RES_WIDTH) warns.push(`low-resolution cover (${best.d.w}px wide): ${label}`)
  return best.url
}

/**
 * Two books of one series must not share (volume_number, edition_type). The variant without bonus items
 * keeps its type; a variant with bonus items ("แถม", "+ clear card") that shares a special or regular
 * type becomes `other`. Whatever still shares is reported.
 */
function separateEditions(rows, warns, label) {
  const byKey = (list) => {
    const m = new Map()
    for (const r of list) {
      const k = `${r.volume_number}|${r.edition_type}`
      m.set(k, [...(m.get(k) ?? []), r])
    }
    return m
  }
  // Extras: bonus items plus parts of a bracketed option ("ปกพิเศษ+ปั้มฟรอย+โปสการ์ด" has two).
  const extras = (r) => r.bonus_items.length + ((r.edition_notes ?? '').match(/\+/g) ?? []).length
  for (const group of byKey(rows).values()) {
    if (group.length < 2) continue
    const sorted = [...group].sort((a, b) => extras(a) - extras(b) || a.ref.localeCompare(b.ref))
    for (const r of sorted.slice(1)) {
      if (extras(r) && (r.edition_type === 'special' || r.edition_type === 'regular')) r.edition_type = 'other'
    }
  }
  for (const [k, group] of byKey(rows)) {
    if (group.length > 1) warns.push(`books still share volume and edition (${k}): ${group.map((r) => r.ref).join(', ')} in ${label}`)
  }
}

export async function buildCatalog({ pages, dims, probe }) {
  const warns = []
  const skipped = {}
  const skip = (why) => (skipped[why] = (skipped[why] ?? 0) + 1)
  const books = []
  const merch = []

  for (const [id, page] of [...pages].sort((a, b) => a[0] - b[0])) {
    const pd = extractPayload(page.html)
    if (!pd) {
      warns.push(`no product data on page ${id}: ${page.url}`)
      continue
    }
    const name = squash(decodeEntities(pd.name ?? ''))
    if (!name) {
      skip('no title')
      continue
    }
    if (GIFT_RE.test(name)) {
      skip('gift / shipping / wrapping service')
      continue
    }
    const lines = visibleText(page.html)
    const images = [].concat(pd.images?.length ? pd.images : [pd.image]).filter(Boolean)
    const parsed = parseBookName(name)
    if (parsed) {
      books.push({ id, pd, lines, images, parsed, url: page.url })
      continue
    }
    const mt = merchType(name)
    if (mt === 'other') {
      skip('non-book unrelated goods')
      continue
    }
    merch.push({ id, pd, images, title: name, merch_type: mt, url: page.url })
  }

  // Series: one per (format, work name). A work sold as both novel and manga: the novel gets " (นิยาย)".
  const groups = new Map()
  for (const b of books) {
    const sk = seriesKey(b.parsed.series)
    const key = `${b.parsed.format}|${sk}`
    if (!groups.has(key)) groups.set(key, { format: b.parsed.format, bl: b.parsed.bl, sk, names: [], books: [] })
    const g = groups.get(key)
    g.names.push(b.parsed.series)
    g.books.push(b)
  }
  const formatsOf = new Map()
  for (const g of groups.values()) formatsOf.set(g.sk, new Set([...(formatsOf.get(g.sk) ?? []), g.format]))

  const series = []
  for (const g of groups.values()) {
    const name = mostCommon(g.names)
    const both = formatsOf.get(g.sk).size > 1
    const title = both && g.format === 'light_novel' ? `${name} (นิยาย)` : name
    const rows = []
    for (const b of g.books) {
      const { parsed: p, pd } = b
      const cover = await pickCover(b.images, dims, probe, warns, `giftbook:${b.id} ${p.title}`)
      const cr = credits(b.lines)
      rows.push({
        ref: `giftbook:${b.id}`,
        title: p.title,
        volume_number: p.volume,
        item_type: p.format,
        edition_type: p.edition,
        edition_notes: p.notes.length ? p.notes.join(' · ') : null,
        cover_url: cover,
        synopsis: synopsisOf(pd),
        price: regularPrice(pd),
        currency: 'THB',
        isbn: cleanIsbn(pd.barcode) ?? findIsbn(b.lines),
        product_url: b.url,
        publication_date: cr.date,
        authors: cr.authors,
        illustrators: cr.illustrators,
        translators: cr.translators,
        bonus_items: p.bonus,
      })
    }
    separateEditions(rows, warns, title)
    rows.sort((x, y) => (x.edition_type === 'regular' ? 0 : 1) - (y.edition_type === 'regular' ? 0 : 1) || (x.volume_number ?? 1e9) - (y.volume_number ?? 1e9))
    series.push({
      ref: `giftbook:series:${g.format === 'manga' ? 'manga' : 'novel'}:${slugOf(g.sk)}`,
      title: title.slice(0, 300),
      original_title: null,
      series_type: g.format,
      genres: g.bl ? ["Boys' Love"] : [],
      books: rows,
      merchandise: [],
      _norm: g.sk,
    })
  }

  // Merchandise: attached to the series whose name appears in its title (longest match wins).
  const byLength = [...series].sort((a, b) => b._norm.length - a._norm.length)
  for (const m of merch) {
    const host = byLength.find((s) => s._norm.length >= 2 && norm(m.title).includes(s._norm))
    const row = {
      ref: `giftbook:${m.id}`,
      title: m.title,
      merch_type: m.merch_type,
      description: synopsisOf(m.pd),
      image_url: m.images[0] ?? null,
      price: regularPrice(m.pd),
      currency: 'THB',
      product_url: m.url,
    }
    if (host) host.merchandise.push(row)
    else {
      series.push({
        ref: `giftbook:series:other:${slugOf(norm(m.title))}`,
        title: m.title.slice(0, 300),
        original_title: null,
        series_type: 'other',
        genres: [],
        books: [],
        merchandise: [row],
        _norm: norm(m.title),
      })
      warns.push(`merchandise without a matching series, made its own series: giftbook:${m.id} ${m.title}`)
    }
  }

  for (const s of series) {
    delete s._norm
    s.merchandise.sort((a, b) => a.ref.localeCompare(b.ref))
  }
  series.sort((a, b) => a.title.localeCompare(b.title, 'th'))

  const allBooks = series.flatMap((s) => s.books)
  return {
    series,
    warnings: warns,
    summary: {
      series: series.length,
      books: allBooks.length,
      merchandise: series.flatMap((s) => s.merchandise).length,
      with_isbn: allBooks.filter((b) => b.isbn).length,
      with_synopsis: allBooks.filter((b) => b.synopsis).length,
      skipped,
    },
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(CACHE, { recursive: true })
  await readRobots()
  console.log(`giftbook: ${OFFLINE ? 'offline (cache only)' : 'online'}, delay ${crawlDelay} ms`)

  const products = await discoverProducts()
  const ids = [...products.keys()].sort((a, b) => a - b)
  console.log(`  ${ids.length} products in the sitemaps`)

  const pages = new Map()
  const todo = ids.slice(0, Number.isFinite(MAX) ? MAX : undefined)
  let n = 0
  for (const id of todo) {
    const p = products.get(id)
    if (!allowed(p.url)) {
      warn(`robots.txt disallows ${p.url}`)
      continue
    }
    const html = await getText(p.url, `pages/${id}.html`)
    if (html) pages.set(id, { html, url: p.url })
    else warn(`no page for product ${id}`)
    if (++n % 50 === 0) console.log(`  read ${n}/${todo.length} pages`)
  }
  console.log(`  ${pages.size} product pages read`)

  const dimsFile = path.join(CACHE, 'images.json')
  const dims = fs.existsSync(dimsFile) ? JSON.parse(fs.readFileSync(dimsFile, 'utf8')) : {}
  const catalog = await buildCatalog({ pages, dims, probe: !OFFLINE })
  fs.writeFileSync(dimsFile, JSON.stringify(dims))

  const out = {
    publisher,
    key,
    source: SITE,
    generated_at: new Date().toISOString(),
    summary: catalog.summary,
    warnings: [...warnings, ...catalog.warnings],
    series: catalog.series,
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2))
  console.log(`  wrote ${OUT}`)
  console.log(JSON.stringify(catalog.summary, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
