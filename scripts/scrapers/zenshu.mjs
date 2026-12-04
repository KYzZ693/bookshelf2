// Zenshu Publishing adapter (https://www.zenshushop.com).
//
// The shop runs LnwShop (the same platform as the Animag shop). Every product page carries its data
// in an inline `var payload = {...}` JSON object (name, prices, images, category, tags, status) and in
// a Product JSON-LD block. Range products ("เล่ม 1-22") list one Product per volume in the JSON-LD,
// each with its own `?pid=` URL, image and price; those become one book per volume.
// Products are discovered through the sitemaps.
//
// Usage:
//   node scripts/scrapers/zenshu.mjs              crawl (cached pages are reused, new ones fetched)
//   node scripts/scrapers/zenshu.mjs --offline    rebuild scripts/data/zenshu.json from the cache only
//   node scripts/scrapers/zenshu.mjs --max 20     limit the number of products (quick tests)
//
// Politeness: User-Agent BookShelfImporter/1.0 (catalog sync), at most one request per second,
// robots.txt honoured (the `*` group; Disallow /api/ is never fetched). Every response is cached on
// disk under scripts/.cache/zenshu keyed by URL. A failed request is retried twice with backoff,
// then recorded as a warning and skipped.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const key = 'zenshu'
export const publisher = 'Zenshu'

const SITE = 'https://www.zenshushop.com'
const UA = 'BookShelfImporter/1.0 (catalog sync)'
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = path.join(SCRIPTS, '.cache', key)
const OUT = path.join(SCRIPTS, 'data', `${key}.json`)
const DELAY_MS = 1000
const LOW_RES_WIDTH = 300
const IMAGE_HOST = 'dr.lnwfile.com'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex')
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

const warnings = []
const warn = (msg) => warnings.push(msg)

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------
let disallow = []
let crawlDelay = DELAY_MS

/** Reads the `*` group of robots.txt: Disallow prefixes and Crawl-delay (ms). */
export function parseRobots(text) {
  const rules = []
  let delay = 0
  let inStar = false
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/)
    if (!m) continue
    const field = m[1].toLowerCase()
    const value = m[2].trim()
    if (field === 'user-agent') inStar = value === '*'
    else if (inStar && field === 'disallow' && value) rules.push(value)
    else if (inStar && field === 'crawl-delay') delay = (Number(value) || 0) * 1000
  }
  return { disallow: rules, delay }
}

const allowedPath = (p) => !disallow.some((rule) => p.startsWith(rule))

// ---------------------------------------------------------------------------
// Fetching with an on-disk cache (one JSON file per URL)
// ---------------------------------------------------------------------------
let lastRequest = 0
async function politeWait() {
  const wait = lastRequest + Math.max(DELAY_MS, crawlDelay) - Date.now()
  if (wait > 0) await sleep(wait)
  lastRequest = Date.now()
}

const cacheFile = (url) => path.join(CACHE, 'pages', `${sha1(url).slice(0, 24)}.json`)

function writeCache(file, rec) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(rec))
}

/** { url, status, fetched_at, body } from the cache or the network; null when unavailable. */
export async function fetchCached(url, { offline = false } = {}) {
  const file = cacheFile(url)
  if (fs.existsSync(file)) {
    try {
      const rec = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (rec.status === 200 || rec.status === 404 || rec.status === 410) return rec
    } catch {
      // unreadable cache entry: fetch it again
    }
  }
  if (offline) return null
  if (!allowedPath(new URL(url).pathname)) {
    warn(`robots.txt disallows ${new URL(url).pathname}, not fetched`)
    return null
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await politeWait()
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xml;q=0.9,*/*;q=0.5', 'accept-language': 'th' } })
      if (res.status === 404 || res.status === 410) {
        const rec = { url, status: res.status, fetched_at: new Date().toISOString(), body: '' }
        writeCache(file, rec)
        return rec
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const rec = { url, status: res.status, fetched_at: new Date().toISOString(), body: await res.text() }
      writeCache(file, rec)
      return rec
    } catch (e) {
      if (attempt === 3) {
        warn(`request failed after 3 attempts (${e.message}): ${url}`)
        return null
      }
      await sleep(2000 * 2 ** (attempt - 1))
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Discovery: sitemaps -> product URLs
// ---------------------------------------------------------------------------
const decodeXml = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")

/** <loc> values of a sitemap or a sitemap index. */
export function sitemapLocs(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeXml(m[1]))
}

/** Product URL per product id, as listed by the shop's sitemaps (first URL seen wins). */
export async function discoverProducts({ offline }) {
  const index = await fetchCached(`${SITE}/sitemap.xml`, { offline })
  if (!index) throw new Error('sitemap.xml is not cached (run once without --offline)')
  const products = new Map()
  for (const sm of sitemapLocs(index.body).filter((u) => u.startsWith(SITE))) {
    const rec = await fetchCached(sm, { offline })
    if (!rec) continue
    for (const loc of sitemapLocs(rec.body)) {
      const m = loc.match(/\/product\/(\d+)(?:[/?#]|$)/)
      if (m && !products.has(m[1])) products.set(m[1], loc)
    }
  }
  return products
}

// ---------------------------------------------------------------------------
// Product page: payload JSON, JSON-LD, description text
// ---------------------------------------------------------------------------
/** The `var payload = {...}` object of a product page (brace matching, then JSON.parse). */
export function payloadOf(html) {
  const i = html.indexOf('var payload = ')
  if (i < 0) return null
  const start = html.indexOf('{', i)
  let depth = 0
  let inStr = false
  let esc = false
  for (let k = start; k < html.length; k++) {
    const c = html[k]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, k + 1)).pdata ?? null
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/** Product objects of the JSON-LD blocks (the parent product first, then one per variant with ?pid=). */
export function productLd(html) {
  const out = []
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let j
    try {
      j = JSON.parse(m[1])
    } catch {
      continue
    }
    for (const o of [].concat(j)) if (o && o['@type'] === 'Product') out.push(o)
  }
  return out
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–' }
export function decodeHtml(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
      return Number.isFinite(n) ? String.fromCodePoint(n) : m
    }
    return ENT[e.toLowerCase()] ?? m
  })
}

/** HTML fragment -> non-empty text lines (line breaks kept, whitespace squashed). */
export function htmlToLines(html) {
  return decodeHtml(String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h[1-6]|table)\s*>/gi, '\n').replace(/<[^>]+>/g, ''))
    .split('\n')
    .map(squash)
    .filter(Boolean)
}

/** The shop's description block (รายละเอียดสินค้า), before the terms section, as text lines. */
export function descriptionLines(html) {
  const i = html.indexOf('<tr class="descTR"')
  if (i < 0) return []
  const stops = [html.indexOf('เงื่อนไขอื่นๆ', i), html.indexOf('</table>', i)].filter((x) => x > i)
  const end = stops.length ? Math.min(...stops) : Math.min(html.length, i + 60000)
  return htmlToLines(html.slice(i, end)).filter((l) => l !== 'รายละเอียดสินค้า')
}

// ---------------------------------------------------------------------------
// Titles
// ---------------------------------------------------------------------------
const TRAILING_WORD = /\s+(?:comic|novel)$/i

/**
 * Splits a shop title into its parts. Examples:
 *   "[COMIC] ถึงจะเข้าใจผิด... (เล่มเดียวจบ)"        -> manga, volume 1 (one-shot)
 *   "[COMIC-SET] สวยห้าว สาวซิ่ง (2 เล่มจบ)"          -> manga boxset, 2 volumes, no volume number
 *   "ตำหนิ [COMIC] the killer (เล่มเดียวจบ)"           -> defective copy
 *   "[NOVEL-BOXSET] มันผิดรึไง... ชุด 1 (เล่ม 1-5)"    -> novel boxset 1
 */
export function parseName(raw) {
  let t = squash(decodeHtml(raw))
  const f = { format: null, tag: null, defect: false, limited: false, special: false, boxset: false, oneshot: false, setCount: null, setPart: null, range: false, volume: null, bonus: null }
  if (/ตำหนิ/.test(t)) {
    f.defect = true
    t = t.replace(/มีตำหนิ|ตำหนิ/g, ' ')
  }
  // The format tag is a bracket holding COMIC / NOVEL / ART (e.g. "[COMIC]", "[FS-NOVEL]", "[BNK48 COMIC]").
  for (const m of t.matchAll(/\[\s*([^[\]]*?)\s*\]/g)) {
    if (/COMIC|NOVEL|ART|SET|BOX/i.test(m[1])) {
      f.tag = m[1].replace(/\s+/g, '').toUpperCase()
      t = t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)
      break
    }
  }
  if (/\[\s*limited\s*edition\s*\]/i.test(t)) {
    f.limited = true
    t = t.replace(/\[\s*limited\s*edition\s*\]/gi, ' ')
  }
  const pr = t.match(/\s+พร้อม(\S[^()]*?)\s*$/)
  if (pr) {
    f.bonus = squash(pr[1])
    t = t.slice(0, pr.index)
  }
  t = t.replace(/\[\s*pre-?order\s*\]|\(\s*pre-?order\s*\)/gi, ' ')
  if (/LIMITED\s*EDITION/i.test(t)) {
    f.limited = true
    t = t.replace(/LIMITED\s*EDITION/gi, ' ')
  }
  if (/ฉบับพิเศษ|SPECIAL\s*EDITION/i.test(t)) {
    f.special = true
    t = t.replace(/ฉบับพิเศษ|SPECIAL\s*EDITION/gi, ' ')
  }
  if (/\bBOX\s?SET\b/i.test(t)) {
    f.boxset = true
    t = t.replace(/\bBOX\s?SET\b/gi, ' ')
  }
  const tg = f.tag ?? ''
  if (/COMIC/.test(tg)) f.format = 'manga'
  if (/NOVEL/.test(tg)) f.format = 'light_novel'
  if (/ART/.test(tg)) f.format = 'artbook'
  if (/SET|BOX/.test(tg)) f.boxset = true

  const sc = t.match(/\(\s*(\d+)\s*เล่มจบ\s*\)/)
  if (sc) {
    f.setCount = Number(sc[1])
    t = t.replace(sc[0], ' ')
  }
  const one = t.match(/\(\s*(?:เล่มเดียวจบ|จบในเล่ม)\s*\)/)
  if (one) {
    f.oneshot = true
    t = t.replace(one[0], ' ')
  }
  const sp = t.match(/\s*ชุด\s*(\d+)(?![\d])/)
  if (sp && f.boxset) {
    f.setPart = Number(sp[1])
    t = t.replace(sp[0], ' ')
  }
  const rng = t.match(/\(?\s*เล่ม\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?[^()]*\)?/)
  if (rng) {
    f.range = true
    t = t.replace(rng[0], ' ')
  } else {
    const v = t.match(/เล่ม\s*(\d+(?:\.\d+)?)/)
    if (v) {
      f.volume = Number(v[1])
      t = t.replace(v[0], ' ')
    }
  }
  if (f.oneshot && f.volume == null) f.volume = 1
  t = t.replace(/\(\s*(?:จบ|เล่มจบ|มีต่อ|จบแล้ว|ครบ)\s*\)/g, ' ').replace(/(^|\s)(?:จบ|มีต่อ)(?=\s|$)/g, ' ').replace(/\(\s*\)/g, ' ')
  t = squash(t).replace(/\s+เล่ม$/, '')
  while (TRAILING_WORD.test(t)) t = t.replace(TRAILING_WORD, '')
  const series = squash(t).replace(/^[\s\-–:,/]+|[\s\-–:,/]+$/g, '')
  return { ...f, series }
}

/** Display title: the shop title without the [TAG], the ตำหนิ marker and the pre-order marker. */
export function bookTitle(raw) {
  return squash(decodeHtml(raw))
    .replace(/^\s*ตำหนิ\s*/, '')
    .replace(/^\s*\[[^\]]*\]\s*/, '')
    .replace(/\s*มีตำหนิ\s*$/, '')
    .replace(/\[\s*pre-?order\s*\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

/** Name without the SKU in brackets at its end ("... เล่ม 1 [Y00003]" -> "... เล่ม 1"). */
const stripSku = (s) => squash(String(s).replace(/\s*\[[^\]]*\]\s*$/, ''))

/** Shop title of a range product without its volume range: "[COMIC] X comic เล่ม 1-22 (จบ)" -> "X". */
export function rangeless(raw) {
  return squash(bookTitle(raw)
    .replace(/\s*\(?\s*เล่ม\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?[^()]*\)?/, ' ')
    .replace(/\s*\((?:จบ|มีต่อ)\)/g, ' ')
    .replace(/\s+(?:comic|novel)$/i, ''))
}

// ---------------------------------------------------------------------------
// Credits, dates, ISBN
// ---------------------------------------------------------------------------
const ROLE = 'เรื่อง|ผู้แต่ง|ภาพ|ผู้วาด|วาด|แปล|ผู้แปล|นักแปล'
// "เรื่อง/ภาพ: Name", "เรื่อง Name" (colon optional when a space follows the role word)
const CREDIT_LINE = new RegExp(`^((?:${ROLE})(?:\\s*[/,]\\s*(?:${ROLE}))*)(?:\\s*[:：]\\s*|\\s+)(.+)$`)
const NAME_PLACEHOLDER = /^(?:-+|n\/?a|ไม่ระบุ|ทีมงาน.*)$/i

/** "Takeshi Okamoto" / "A, B และ C" -> names (role words and brackets removed). */
export function splitNames(value) {
  return [...new Set(
    String(value ?? '')
      .replace(/\([^)]*\)/g, ' ')
      .split(/\s*[/,、]\s*|\s+และ\s+|\s+&\s+/)
      .map(squash)
      .filter((n) => n && !NAME_PLACEHOLDER.test(n)),
  )]
}

const MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม']
/** "10 ตุลาคม 2569" / "ตุลาคม 2569" (Buddhist era) -> "2026-10-10" / "2026-10-01". */
export function thaiDate(text) {
  const m = String(text).match(/(?:(\d{1,2})\s*)?(มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม)\s*(\d{4})/)
  if (!m) return null
  let y = Number(m[3])
  if (y > 2400) y -= 543
  const mo = MONTHS.indexOf(m[2]) + 1
  const d = m[1] ? Number(m[1]) : 1
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** 13-digit ISBN starting 978 / 979 from text, or null. */
export function isbnOf(text) {
  for (const m of String(text).matchAll(/97[89](?:[\s-]?\d){10}/g)) {
    const digits = m[0].replace(/\D/g, '')
    if (digits.length === 13) return digits
  }
  return null
}

// ---------------------------------------------------------------------------
// Description -> synopsis and credits
// ---------------------------------------------------------------------------
const BOILERPLATE = /เคลม|ได้รับสินค้าไม่ครบ|หนังสือมีสภาพ|สภาพเก่าตามเวลา|zenshu\s*shop|zenshuonline|^\*\*|^https?:\/\//i
const META_LINE = /^แนว\s*[:：]|^เหมาะสำหรับ|^(?:\d+\s*)?เล่ม(?:เดียว)?จบ$|^\d+\s*เล่ม$|^มีต่อ$|^วันวางจำหน่าย|^วันที่วางจำหน่าย/

/** Lines of the description -> { synopsis, authors, illustrators, translators, publication_date, isbn }. */
export function describe(lines, title = '') {
  const norm = (s) => squash(s).replace(/\s+/g, '').toLowerCase()
  const titleKey = norm(title)
  const authors = []
  const illustrators = []
  const translators = []
  const keep = []
  let dateText = null
  for (const line of lines) {
    if (BOILERPLATE.test(line) || META_LINE.test(line)) {
      if (/วางจำหน่าย/.test(line)) dateText = line
      continue
    }
    const c = line.match(CREDIT_LINE)
    if (c) {
      const roles = c[1].split(/\s*[/,]\s*/).map((r) => r.trim())
      const names = splitNames(c[2]).filter((n) => !/^\d+$/.test(n))
      for (const r of roles) {
        if (/^(?:เรื่อง|ผู้แต่ง)$/.test(r)) authors.push(...names)
        else if (/^(?:ภาพ|ผู้วาด|วาด)$/.test(r)) illustrators.push(...names)
        else translators.push(...names)
      }
      continue
    }
    if (titleKey && norm(line) === titleKey) continue
    keep.push(line)
  }
  const uniq = (a) => [...new Set(a)]
  const text = lines.join('\n')
  return {
    synopsis: keep.length ? keep.join('\n').slice(0, 20000) : null,
    authors: uniq(authors),
    illustrators: uniq(illustrators.filter((n) => !authors.includes(n))),
    translators: uniq(translators),
    publication_date: thaiDate(dateText ?? ''),
    isbn: isbnOf(text),
  }
}

// ---------------------------------------------------------------------------
// Images: size from the first bytes of a PNG / JPEG / WebP
// ---------------------------------------------------------------------------
export function imageSize(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16)
    if (chunk === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) }
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21)
      return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }
    }
    if (chunk === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff }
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

const sizesFile = () => path.join(CACHE, 'image-sizes.json')
const readSizes = () => {
  try {
    return JSON.parse(fs.readFileSync(sizesFile(), 'utf8'))
  } catch {
    return {}
  }
}

/** Pixel size of an image, read from its first bytes (cached); null when unknown. */
async function probeSize(url, sizes, { offline }) {
  if (sizes[url]) return sizes[url].w ? sizes[url] : null
  if (offline) return null
  let res = null
  for (let attempt = 1; attempt <= 3 && !res; attempt++) {
    try {
      await politeWait()
      res = await fetch(url, { headers: { 'user-agent': UA, accept: 'image/*', range: 'bytes=0-131071' } })
      if (res.status === 404 || res.status === 410) {
        res = null
        break
      }
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
    } catch (e) {
      res = null
      if (attempt === 3) warn(`image probe failed (${e.message}): ${url}`)
      else await sleep(2000 * 2 ** (attempt - 1))
    }
  }
  let size = null
  if (res) {
    const reader = res.body.getReader()
    const chunks = []
    let total = 0
    while (!size && total < 131072) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      total += value.length
      size = imageSize(Buffer.concat(chunks))
    }
    await reader.cancel().catch(() => {})
  }
  sizes[url] = size ? { w: size.w, h: size.h } : { w: 0, h: 0 }
  fs.mkdirSync(CACHE, { recursive: true })
  fs.writeFileSync(sizesFile(), JSON.stringify(sizes))
  return size
}

const isCoverScan = (u) => {
  try {
    const x = new URL(u)
    return x.hostname === IMAGE_HOST && x.pathname.startsWith('/_/dr/_raw/')
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Product pages -> books and merchandise
// ---------------------------------------------------------------------------
const GENRE_BL = "Boys' Love"
const GENRE_GL = "Girls' Love"

/** Genre from the shop category: Ai Comics are Boys' Love, the Girl's Love category is Girls' Love. */
export function genreOf(categoryName, categoryPath = '') {
  const s = `${categoryName} ${categoryPath}`
  if (/girl/i.test(s)) return GENRE_GL
  if (/\bai\b|boy/i.test(s)) return GENRE_BL
  return null
}

/** One product page -> { skip } or { kind, ... } records (one per volume for a range product). */
export function productRecords(id, loc, html) {
  const pd = payloadOf(html)
  if (!pd) return { skip: 'no product data' }
  const cat = pd.category ?? {}
  const catText = `${cat.name ?? ''} ${pd.name ?? ''}`
  if (/magazine/i.test(catText)) return { skip: 'magazine issue (Zenshu Anime Magazine)' }
  if (/กล่องเปล่า/.test(catText)) return { skip: 'empty box (กล่องเปล่า)' }
  if (pd.brand && !/zenshu/i.test(pd.brand)) return { skip: 'other publisher resold in this shop' }

  const parsed = parseName(pd.name ?? '')
  if (/limited/i.test(cat.name ?? '')) parsed.limited = true
  // Format: the title tag, else the Art Books category; untagged items take the format of their series (see build).
  const itemType = parsed.format ?? (/art/i.test(cat.name ?? '') ? 'artbook' : null)
  const packSet = /แพ็คเซ็ต|ปั้มสัน/.test(`${cat.name ?? ''} ${cat.itemprop_content ?? ''}`)

  const ld = productLd(html)
  const parent = ld.find((o) => !/[?&]pid=/.test(o.url ?? '')) ?? {}
  const desc = describe(descriptionLines(html), parsed.series)
  const genre = genreOf(cat.name ?? '', cat.itemprop_content ?? '')
  const genres = genre ? [genre] : []
  const common = { id, parsed, itemType, genres, desc, pd, loc, packSet }
  const regular = pd.price_old != null && typeof pd.price_old === 'number' && pd.price_old > (pd.price ?? 0) ? pd.price_old : pd.price

  const variants = ld.filter((o) => /[?&]pid=/.test(o.url ?? '') && o.sku)
  if (pd.has_sub && variants.length) {
    const rows = []
    const seen = new Set()
    for (const v of variants) {
      const name = squash(decodeHtml(v.name ?? ''))
      const pid = (v.url ?? '').match(/[?&]pid=(\d+)/)?.[1] ?? v.sku
      if (seen.has(pid)) continue
      seen.add(pid)
      // The volume is the last "เล่ม N" that is not the start of a range ("เล่ม 1-22" is the product's range).
      const hits = [...stripSku(name).matchAll(/(?:เล่ม|vol\.?)\s*(\d+(?:\.\d+)?)(?!\s*-)/gi)]
      const last = hits.length ? hits[hits.length - 1][1] : null
      const full = stripSku(name)
      const fullParent = stripSku(pd.name ?? '')
      rows.push({
        pid,
        volume: last != null ? Number(last) : null,
        // what is left of the name after the product title: "แพ็คเซ็ต 3 เล่มจบ" for a pack variant
        label: full.startsWith(fullParent) ? squash(full.slice(fullParent.length)) : '',
        defect: /ตำหนิ/.test(name),
        title: full,
        image: (v.image ?? []).find(isCoverScan) ?? null,
        images: (v.image ?? []).filter(isCoverScan),
        price: typeof v.offers?.price === 'number' ? v.offers.price : null,
        product_url: v.url,
        sku: v.sku,
      })
    }
    return { ...common, variants: rows, regular, parent }
  }
  return { ...common, variants: null, regular, parent }
}

/** Edition and notes of one book from its parsed title. */
function editionOf(p, volume) {
  const notes = []
  if (p.limited) notes.push('LIMITED EDITION')
  if (p.special) notes.push('ฉบับพิเศษ')
  if (p.setCount) notes.push(`${p.setCount} เล่มจบ`)
  if (p.setPart) notes.push(`ชุดที่ ${p.setPart}`)
  if (p.range && volume == null) notes.push('เล่มในชุด (ไม่มีข้อมูลรายเล่ม)')
  if (p.defect) notes.push('มีตำหนิ')
  let edition = 'regular'
  if (p.limited) edition = 'limited'
  else if (p.special) edition = 'special'
  else if (volume == null && (p.boxset || p.setCount > 1 || p.range)) edition = 'boxset'
  return { edition, notes }
}

// ---------------------------------------------------------------------------
// Build the catalog
// ---------------------------------------------------------------------------
export async function build({ products, pages, offline }) {
  const skipped = {}
  const skip = (why, n = 1) => (skipped[why] = (skipped[why] ?? 0) + n)
  const books = []
  let rangeProducts = 0

  const recs = []
  for (const id of [...products.keys()].sort((a, b) => Number(a) - Number(b))) {
    const page = pages.get(id)
    if (!page) {
      skip('product page not available')
      continue
    }
    const rec = productRecords(id, products.get(id), page)
    if (rec.skip) {
      skip(rec.skip)
      continue
    }
    recs.push(rec)
  }
  // An untagged product (e.g. a "Limited Edition" listing) takes the format of its series when that is unambiguous.
  const formatOf = new Map()
  for (const r of recs) if (r.itemType && r.parsed.series) formatOf.set(norm(r.parsed.series), new Set([...(formatOf.get(norm(r.parsed.series)) ?? []), r.itemType]))
  for (const r of recs) {
    if (r.itemType) continue
    const set = formatOf.get(norm(r.parsed.series ?? ''))
    if (set && set.size === 1) r.itemType = [...set][0]
    else skip('not a book (no COMIC / NOVEL tag, format unknown)')
  }

  for (const rec of recs) {
    if (!rec.itemType) continue
    const id = rec.id
    const p = rec.parsed
    const pdTitle = bookTitle(rec.pd.name)
    const seriesTitle = p.series
    if (!seriesTitle) {
      skip('empty title')
      continue
    }
    const common = {
      series: seriesTitle,
      type: rec.itemType,
      genres: rec.genres,
      desc: rec.desc,
      pd: rec.pd,
      packSet: rec.packSet,
      setCount: p.setCount,
      bonus: p.bonus,
    }
    const cleanPrice = (v) => (typeof v === 'number' && v > 0 ? v : null)

    if (rec.variants && rec.variants.length) {
      let noVolume = 0
      const base = rangeless(rec.pd.name)
      for (const v of rec.variants) {
        // A variant without a volume number is a pack of volumes ("แพ็คเซ็ต 3 เล่มจบ"): a boxset.
        if (v.volume == null) noVolume++
        const ed = v.volume == null ? { edition: 'boxset', notes: [v.label || 'Boxset'] } : editionOf({ ...p, defect: v.defect, range: false, boxset: false }, v.volume)
        if (v.defect && v.volume == null) ed.notes.push('มีตำหนิ')
        books.push({
          ...common,
          ref: v.volume != null ? `${key}:${id}:${v.volume}${v.defect ? `:${v.pid}` : ''}` : `${key}:${id}:${v.pid}`,
          productId: id,
          variantPid: v.pid,
          title: squash(`${base}${v.volume != null ? ` เล่ม ${v.volume}` : v.label ? ` ${v.label}` : ''}`).slice(0, 300),
          volume: v.volume,
          edition: ed.edition,
          notes: [...ed.notes],
          price: cleanPrice(v.price),
          regular_price: null,
          cover: v.images,
          product_url: v.product_url ?? rec.loc,
          code: v.sku,
          defect: v.defect,
          isRange: true,
        })
      }
      if (noVolume) warn(`range product ${id}: ${noVolume} variant(s) without a volume number: ${pdTitle}`)
      rangeProducts++
      continue
    }

    const ed = editionOf(p, p.volume)
    books.push({
      ...common,
      ref: p.volume != null ? `${key}:${id}:${p.volume}` : `${key}:${id}`,
      productId: id,
      variantPid: null,
      title: bookTitle(rec.pd.name),
      volume: p.volume,
      edition: ed.edition,
      notes: ed.notes,
      price: cleanPrice(rec.regular),
      regular_price: null,
      cover: [rec.pd.image, ...(rec.pd.images ?? []), ...(rec.parent.image ?? [])].filter((u, i, a) => u && isCoverScan(u) && a.indexOf(u) === i),
      product_url: rec.loc,
      code: rec.pd.code ?? null,
      defect: p.defect,
      isRange: false,
    })
  }

  if (rangeProducts) {
    warn(`${rangeProducts} range products: the per-volume price is the shop's current price (the regular price is not published per volume)`)
  }
  // Pack sets ("แพ็คเซ็ต ลด 30-50%") that only repackage volumes listed on their own are dropped.
  const drop = new Set()
  const listedVols = new Map()
  for (const b of books) if (!b.packSet && b.volume != null) listedVols.set(norm(b.series), new Set([...(listedVols.get(norm(b.series)) ?? []), b.volume]))
  for (const b of books.filter((x) => x.packSet)) {
    const have = listedVols.get(norm(b.series))?.size ?? 0
    if (have && (!b.setCount || have >= b.setCount)) {
      drop.add(b)
      skip('discount pack set repackaging volumes already listed')
    } else warn(`pack set kept as a boxset (volumes not listed separately): ${b.ref ?? b.series} ${b.title ?? ''}`)
  }

  // Same volume sold more than once: keep one, prefer a clean copy and a regular listing.
  const groups = new Map()
  for (const b of books) {
    if (b.volume == null) continue
    const k = `${b.series}|${b.type}|${b.volume}|${b.edition}`
    groups.set(k, [...(groups.get(k) ?? []), b])
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => Number(a.defect) - Number(b.defect) || Number(a.productId) - Number(b.productId))
    for (const b of list.slice(1)) {
      drop.add(b)
      if (b.defect) skip('defective copy (ตำหนิ) of a volume already listed')
      else skip('duplicate listing of a volume already listed')
    }
  }
  const kept = books.filter((b) => !drop.has(b))
  for (const b of kept) {
    if (b.defect && b.volume != null) {
      // Defective copy kept only when no clean copy of the same volume exists (warned below).
      warn(`only a defective copy (ตำหนิ) of volume ${b.volume} is listed: ${b.ref} ${b.title}`)
    }
  }

  // Covers: the flat front cover is the portrait image of the largest size; probe the sizes.
  // Shop notice images ("อ่านก่อนสั่งซื้อ", "หนังสือมีตำหนิ" ...) repeat across many products: they are not covers.
  const freq = new Map()
  for (const b of kept) for (const u of new Set(b.cover ?? [])) freq.set(u, (freq.get(u) ?? 0) + 1)
  const banner = new Set([...freq].filter(([, n]) => n > 5).map(([u]) => u))

  const sizes = readSizes()
  const coverStats = { flat: 0, square_or_other: 0, none: 0, unknown: 0, low_res: 0, banners_skipped: banner.size }
  for (const b of kept) {
    const cands = (b.cover ?? []).filter((u) => !banner.has(u)).slice(0, 2)
    const probed = []
    for (const u of cands) {
      const s = await probeSize(u, sizes, { offline })
      if (s) probed.push({ url: u, w: s.w, h: s.h })
    }
    b.cover_url = null
    b.cover_w = null
    if (!cands.length) {
      coverStats.none++
      warn(`no cover image on the product page: ${b.ref} ${b.title}`)
      continue
    }
    if (!probed.length) {
      b.cover_url = cands[0]
      coverStats.unknown++
      warn(`cover size unknown: ${b.ref} ${b.title} ${b.cover_url}`)
      continue
    }
    const flat = probed.filter((c) => c.h / c.w >= 1.2 && c.h / c.w <= 1.7)
    const pool = flat.length ? flat : probed
    pool.sort((x, y) => y.w * y.h - x.w * x.h)
    const best = pool[0]
    b.cover_url = best.url
    b.cover_w = best.w
    b.cover_h = best.h
    if (flat.length) coverStats.flat++
    else {
      coverStats.square_or_other++
      warn(`no flat front cover on the page; best image is a ${best.w}x${best.h} watermarked template (find the cover elsewhere): ${b.ref} ${b.title}`)
    }
    if (best.w < LOW_RES_WIDTH) {
      coverStats.low_res++
      warn(`low-resolution cover (${best.w}x${best.h}): ${b.ref} ${b.title}`)
    }
  }

  // Series: one per (title, format). A title that exists as manga and as novel gets " (นิยาย)" on the novel.
  const formatsOf = new Map()
  for (const b of kept) {
    const k = norm(b.series)
    formatsOf.set(k, new Set([...(formatsOf.get(k) ?? []), b.type]))
  }
  const seriesMap = new Map()
  for (const b of kept) {
    const k = norm(b.series)
    const both = formatsOf.get(k).size > 1 && b.type !== 'manga'
    const title = both && b.type === 'light_novel' ? `${b.series} (นิยาย)` : b.series
    const ref = `${key}:series:${sha1(`${k}|${b.type}`).slice(0, 12)}`
    let s = seriesMap.get(ref)
    if (!s) {
      s = { ref, title: title.slice(0, 300), original_title: null, series_type: b.type, genres: new Set(), books: [], merchandise: [] }
      seriesMap.set(ref, s)
    }
    b.genres.forEach((g) => s.genres.add(g))
    s.books.push({
      ref: b.ref,
      title: b.title,
      volume_number: b.volume,
      item_type: b.type,
      edition_type: b.edition,
      edition_notes: b.notes.length ? b.notes.join(' · ').slice(0, 1000) : null,
      cover_url: b.cover_url,
      synopsis: b.desc.synopsis,
      price: b.price,
      currency: 'THB',
      isbn: b.desc.isbn,
      product_url: b.product_url,
      publication_date: b.desc.publication_date,
      authors: b.desc.authors,
      illustrators: b.desc.illustrators,
      translators: b.desc.translators,
      bonus_items: b.bonus ? [b.bonus] : [],
    })
  }

  // Sort: volumes in order, regular editions first.
  const seriesList = [...seriesMap.values()]
    .map((s) => ({
      ...s,
      genres: [...s.genres],
      books: s.books.sort((a, b) => (a.edition_type === 'regular' ? 0 : 1) - (b.edition_type === 'regular' ? 0 : 1) || (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.ref.localeCompare(b.ref)),
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'th'))

  const allBooks = seriesList.flatMap((s) => s.books)
  return {
    series: seriesList,
    warnings,
    skipped,
    coverStats,
    summary: {
      series: seriesList.length,
      books: allBooks.length,
      merchandise: 0,
      with_isbn: allBooks.filter((b) => b.isbn).length,
      with_synopsis: allBooks.filter((b) => b.synopsis).length,
      skipped,
    },
  }
}

const norm = (s) => squash(s).replace(/ฯ$/, '').replace(/\s+/g, '').toLowerCase()

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = { offline: false, max: Infinity }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--offline') opts.offline = true
    else if (argv[i] === '--max') opts.max = Number(argv[++i])
  }
  return opts
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  fs.mkdirSync(CACHE, { recursive: true })
  const robots = await fetchCached(`${SITE}/robots.txt`, { offline: opts.offline })
  if (robots) {
    const r = parseRobots(robots.body)
    disallow = r.disallow
    crawlDelay = Math.max(DELAY_MS, r.delay)
  }
  const all = await discoverProducts(opts)
  const ids = [...all.keys()].sort((a, b) => Number(a) - Number(b)).slice(0, opts.max)
  const products = new Map(ids.map((id) => [id, all.get(id)]))
  console.log(`${products.size} product ids from the sitemaps${opts.offline ? ' (offline)' : ''}`)

  const pages = new Map()
  let n = 0
  for (const id of ids) {
    const rec = await fetchCached(products.get(id), { offline: opts.offline })
    if (rec && rec.status === 200) pages.set(id, rec.body)
    if (++n % 50 === 0 || n === ids.length) process.stdout.write(`\r  ${n}/${ids.length} product pages`)
  }
  process.stdout.write('\n')

  const out = await build({ products, pages, offline: opts.offline })
  const data = {
    publisher: 'Zenshu',
    key,
    source: `${SITE}/`,
    generated_at: new Date().toISOString(),
    summary: out.summary,
    warnings: [...new Set(out.warnings)],
    series: out.series,
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(data, null, 2))
  console.log(`wrote ${OUT}`)
  console.log(JSON.stringify(out.summary, null, 2))
  console.log(`covers: ${JSON.stringify(out.coverStats)}`)
  console.log(`warnings: ${data.warnings.length}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
