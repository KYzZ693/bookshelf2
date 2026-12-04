// First Page Pro scraper (https://www.firstpagepro.com), a LnwShop store like Animag.
//
// Usage:  node scripts/scrapers/firstpagepro.mjs [--offline] [--max N]
//   --offline  rebuild the output from the cache only (no network)
//   --max N    read at most N product pages (quick tests)
//
// Discovery: the category sitemaps (/category/<id>/sitemap.xml) form a tree. Starting from the
// top categories (1 Light Novel, 2 Manga, 155 Manga TL, 138 Artbook, 6 special goods) every child
// <category> entry is followed; products are the <product> entries. Only URL paths are matched
// (the domain contains "page").
// Product pages: JSON-LD Product (sku = ISBN, price, flat cover image), the product table and the
// description block. Covers are the LnwFile "_raw" originals.
//
// Politeness: User-Agent BookShelfImporter/1.0 (catalog sync), one request per second, robots.txt
// honoured (Disallow and Crawl-delay for "*"), every response cached under scripts/.cache/firstpagepro.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const key = 'firstpagepro'
export const publisher = 'First Page Pro'

const SITE = 'https://www.firstpagepro.com'
const SITE_HOST = 'www.firstpagepro.com'
const UA = 'BookShelfImporter/1.0 (catalog sync)'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPTS = path.resolve(HERE, '..')
const CACHE = path.join(SCRIPTS, '.cache', key)
const OUT = path.join(SCRIPTS, 'data', `${key}.json`)
const LOW_RES_WIDTH = 300
const ARGS = process.argv.slice(2)
const OFFLINE = ARGS.includes('--offline')
const MAX = ARGS.includes('--max') ? Number(ARGS[ARGS.indexOf('--max') + 1]) : Infinity
const TOP = new Map([
  [1, 'light_novel'],
  [2, 'manga'],
  [155, 'manga'],
  [138, 'artbook'],
  [6, 'merch'],
])

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex')
const warnings = []
const warn = (m) => {
  warnings.push(m)
  console.error(`  warning: ${m}`)
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…' }
export function decode(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
/** Fold a title for comparison: NFC, lower case, no spaces or punctuation. */
export const norm = (s) =>
  String(s ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s\-–—:：,.!?()[\]{}“”"'’‘~・/&+]/g, '')
const htmlToText = (html) =>
  decode(
    String(html ?? '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .split('\n')
    .map(squash)
    .filter(Boolean)
    .join('\n')

/** "ISBN" from the JSON-LD sku: 13 digits starting 978 / 979, anything else (internal SKUs) is dropped. */
export function isbnOf(sku) {
  const d = String(sku ?? '').replace(/\D/g, '')
  return /^97[89]\d{10}$/.test(d) ? d : null
}

/** Price in THB from "320.00" / "1,290". */
export function money(v) {
  const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

/** Largest original: LnwFile "_resize/W/H/" thumbnails become the "_raw" file. */
export function originalImage(url) {
  if (!url) return null
  return String(url).replace('/_resize/', '/_raw/').replace(/\/_raw\/\d+\/\d+\//, '/_raw/')
}

// ---------------------------------------------------------------------------
// Fetching (cached, throttled, robots-aware)
// ---------------------------------------------------------------------------
let crawlDelayMs = 1000
let disallow = []
let lastRequestAt = 0
const cacheFile = (url, ext) => path.join(CACHE, 'http', sha(url) + ext)

const allowed = (url) => {
  const u = new URL(url)
  if (u.host !== SITE_HOST) return true
  return !disallow.some((d) => d && u.pathname.startsWith(d))
}

async function pace() {
  const wait = lastRequestAt + crawlDelayMs - Date.now()
  if (wait > 0) await sleep(wait)
  lastRequestAt = Date.now()
}

async function readUpTo(res, limit) {
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  while (total < limit) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(Buffer.from(value))
    total += value.length
  }
  await reader.cancel().catch(() => {})
  return Buffer.concat(chunks)
}

/**
 * Body of a URL as a Buffer, from the cache when present. null for a 404 / 410 (remembered as a
 * .404 marker) or when the request failed after its retries (warned). With `range`, only the first
 * 128 KB are kept (enough for an image header).
 */
async function getCached(url, { range = false } = {}) {
  const bin = cacheFile(url, '.bin')
  if (fs.existsSync(bin)) return fs.readFileSync(bin)
  if (fs.existsSync(cacheFile(url, '.404'))) return null
  if (OFFLINE) return null
  if (!allowed(url)) {
    warn(`disallowed by robots.txt, skipped: ${url}`)
    return null
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await pace()
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*', ...(range ? { range: 'bytes=0-131071' } : {}) } })
      if (res.status === 404 || res.status === 410) {
        fs.mkdirSync(path.dirname(bin), { recursive: true })
        fs.writeFileSync(cacheFile(url, '.404'), '')
        return null
      }
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
      const buf = range ? await readUpTo(res, 131072) : Buffer.from(await res.arrayBuffer())
      fs.mkdirSync(path.dirname(bin), { recursive: true })
      fs.writeFileSync(bin, buf)
      return buf
    } catch (e) {
      if (attempt >= 2) {
        warn(`failed after 3 tries, skipped: ${url} (${e.message})`)
        return null
      }
      await sleep(2000 * 2 ** attempt)
    }
  }
}

function parseRobots(text) {
  let applies = false
  let inStar = false
  const out = { disallow: [], delay: null }
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/#.*/, '').trim()
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/)
    if (!m) continue
    const field = m[1].toLowerCase()
    const value = m[2].trim()
    if (field === 'user-agent') {
      if (!inStar) applies = value === '*'
      inStar = true
      if (value === '*') applies = true
      continue
    }
    inStar = false
    if (!applies) continue
    if (field === 'disallow' && value) out.disallow.push(value)
    if (field === 'crawl-delay' && Number(value) > 0) out.delay = Number(value)
  }
  return out
}

async function loadRobots() {
  const buf = await getCached(`${SITE}/robots.txt`)
  if (!buf) return
  const r = parseRobots(buf.toString('utf8'))
  disallow = r.disallow
  if (r.delay) crawlDelayMs = Math.max(crawlDelayMs, r.delay * 1000)
}

// ---------------------------------------------------------------------------
// Discovery: category sitemap tree
// ---------------------------------------------------------------------------
/** Sitemap <loc> entries -> [{ loc, lastmod }] (entities decoded). */
export function sitemapEntries(xml) {
  return [...String(xml).matchAll(/<(?:url|sitemap)>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)].map((m) => ({
    loc: decode(m[1]).trim(),
    lastmod: m[2] ?? null,
  }))
}

/**
 * Follows every category from the top categories down. Returns the products (pid -> record with
 * the categories it was listed under) and the parent map of the category tree.
 */
export async function discover() {
  const parents = new Map() // child category -> Set(parent categories)
  const products = new Map() // pid -> { pid, url, lastmod, cats: Set }
  const seen = new Set()
  const queue = [...TOP.keys()]
  while (queue.length) {
    const cat = queue.shift()
    if (seen.has(cat)) continue
    seen.add(cat)
    const buf = await getCached(`${SITE}/category/${cat}/sitemap.xml`)
    if (!buf) {
      if (TOP.has(cat)) warn(`top category ${cat} has no sitemap`)
      continue
    }
    for (const e of sitemapEntries(buf.toString('utf8'))) {
      const p = new URL(e.loc).pathname
      let m = p.match(/^\/product\/(\d+)(?:\/|$)/)
      if (m) {
        const pid = m[1]
        if (!products.has(pid)) products.set(pid, { pid, url: e.loc, lastmod: e.lastmod, cats: new Set() })
        products.get(pid).cats.add(cat)
        continue
      }
      m = p.match(/^\/category\/(\d+)(?:\/|$)/)
      if (m && Number(m[1]) !== cat) {
        const child = Number(m[1])
        if (!parents.has(child)) parents.set(child, new Set())
        parents.get(child).add(cat)
        if (!seen.has(child)) queue.push(child)
      }
    }
  }
  return { products, parents, categoriesRead: seen.size }
}

/** The category itself and every category above it. */
function ancestors(cat, parents) {
  const out = new Set([cat])
  const stack = [cat]
  while (stack.length) {
    const c = stack.pop()
    for (const p of parents.get(c) ?? []) {
      if (!out.has(p)) {
        out.add(p)
        stack.push(p)
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Product pages
// ---------------------------------------------------------------------------
const attrRows = (block) => {
  const rows = []
  for (const m of block.matchAll(/<tr[^>]*>\s*<td class="headTD">([\s\S]*?)<\/td>\s*<td class="bodyTD[^"]*">([\s\S]*?)<\/td>\s*<\/tr>/g)) {
    rows.push([squash(htmlToText(m[1])), squash(htmlToText(m[2]))])
  }
  return rows
}

/** Everything the builder needs from one product page. */
export function extractPage(html) {
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .flatMap((m) => {
      try {
        const j = JSON.parse(m[1])
        return Array.isArray(j) ? j : [j]
      } catch {
        return []
      }
    })
    .filter((o) => o && o['@type'] === 'Product')
  const main = ld[0] ?? {}
  const table = html.match(/<table[^>]*class="productData"[^>]*>([\s\S]*?)<\/table>/)?.[1] ?? ''
  const rows = attrRows(table)
  const tablePrice = money(rows.find(([k]) => k === 'ราคา')?.[1])
  const detailAt = html.indexOf('<div id="detail"')
  const howtoAt = html.indexOf('<div id="howto"')
  let detail = detailAt >= 0 ? html.slice(detailAt, howtoAt > detailAt ? howtoAt : detailAt + 60000) : ''
  // The block ends with the shop's order terms ("เงื่อนไขอื่นๆ"), which are not synopsis.
  const termsAt = detail.indexOf('เงื่อนไขอื่นๆ')
  if (termsAt >= 0) detail = detail.slice(0, termsAt)
  const category = html.match(/<tr class="categoryTR">[\s\S]*?<a [^>]*href="[^"]*\/category\/(\d+)[^"]*"[^>]*title="([^"]*)"/)
  return {
    name: decode(main.name ?? '').trim() || null,
    sku: main.sku ?? null,
    images: [].concat(main.image ?? []).filter(Boolean),
    price: money(main.offers?.price ?? main.offers?.lowPrice) ?? tablePrice,
    availability: String(main.offers?.availability ?? '').replace(/^.*\//, '') || null,
    category: category ? { id: Number(category[1]), label: decode(category[2]) } : null,
    attrs: rows,
    detailText: htmlToText(detail).split('\n').filter((l) => l !== 'รายละเอียดสินค้า').join('\n').trim().slice(0, 20000) || null,
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(CACHE, { recursive: true })
  await loadRobots()
  console.log(`robots.txt: ${disallow.length} disallow rules, delay ${crawlDelayMs} ms`)
  const { products, parents, categoriesRead } = await discover()
  console.log(`${products.size} products in ${categoriesRead} categories`)

  const list = [...products.values()].sort((a, b) => Number(a.pid) - Number(b.pid)).slice(0, MAX)
  const pages = new Map()
  let n = 0
  for (const p of list) {
    const buf = await getCached(p.url)
    if (buf) pages.set(p.pid, extractPage(buf.toString('utf8')))
    if (++n % 50 === 0 || n === list.length) console.log(`  read ${n}/${list.length} product pages`)
  }
  if (ARGS.includes('--fetch-only')) return
  const result = build({ list, parents, pages })
  await probeCovers(result)
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(result.doc, null, 2) + '\n')
  console.log(`wrote ${OUT}`)
  console.log(JSON.stringify(result.doc.summary, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}

// ---------------------------------------------------------------------------
// Titles: "นิยาย วันวานสุดอาภัพ เล่ม 02" -> series "วันวานสุดอาภัพ", volume 2
// ---------------------------------------------------------------------------
const EDITIONS = [
  ['limited', /\blimited(?:\s+edition)?\b|\blimit\b|ฉบับจำกัด|ลิมิเต็ด/i],
  ['boxset', /\bbox\s?set\b|บ็อกซ์เซ็ต|บ๊อกซ์เซ็ต|ชุดรวม/i],
  ['special', /\bspecial(?:\s+edition)?\b|ฉบับพิเศษ|ชุดพิเศษ/i],
  ['exclusive', /\bexclusive\b|เฉพาะร้าน/i],
]
// Words removed from the displayed series title (shop tags, edition words, completion marks).
const NOISE = [
  /\[(?:pre-?\s?order|พรีออเดอร์|novel|comic)\]/gi,
  /\((?:เล่มจบ|จบ|จบภาค)\)|\[(?:เล่มจบ|จบ)\]/g,
  /\b(?:NOVEL|COMIC)\b/g,
  /\blimited(?:\s+edition)?\b|\blimit\b|ฉบับจำกัด|ลิมิเต็ด/gi,
  /\bbox\s?set\b|บ็อกซ์เซ็ต|บ๊อกซ์เซ็ต/gi,
  /\bspecial(?:\s+edition)?\b|ฉบับพิเศษ|ชุดพิเศษ/gi,
  /\bexclusive\b/gi,
  /first\s*page\s*pro\w*/gi,
  /สำนักพิมพ์\s*\S*/g,
]
const TRIM_EDGE = /^[\s\-–—:,|/()[\] ]+|[\s\-–—:,|/()[\] ]+$/g

export function parseTitle(raw) {
  let t = squash(decode(raw))
  let prefix = null
  const pre = t.match(/^(นิยาย|การ์ตูน)\s+/)
  if (pre) {
    prefix = pre[1] === 'นิยาย' ? 'light_novel' : 'manga'
    t = t.slice(pre[0].length)
  }
  const editionFound = EDITIONS.filter(([, re]) => re.test(t)).map(([k]) => k)
  let volume = null
  let range = null
  let volIndex = -1
  let m = t.match(/(?:เล่ม|เล่มที่)\s*(\d+)\s*[-–]\s*(\d+)/)
  if (m) {
    range = `${m[1]}-${m[2]}`
    volIndex = m.index
  } else if ((m = t.match(/(?:เล่ม|เล่มที่)\s*(\d+(?:\.\d+)?)/))) {
    volume = Number(m[1])
    volIndex = m.index
  } else if ((m = t.match(/\s(0\d|\d{2})$/))) {
    // Bare trailing number with a leading zero: "ไหงมาอยู่นี่ครับ คุณครู!? 07"
    volume = Number(m[1])
    volIndex = m.index
  }
  let series = volIndex > 0 ? t.slice(0, volIndex) : t
  for (const re of NOISE) series = series.replace(re, ' ')
  series = squash(series).replace(TRIM_EDGE, '')
  const notes = []
  if (range) notes.push(`เล่ม ${range}`)
  const display = squash(t.replace(/\[(?:pre-?\s?order|พรีออเดอร์)\]/gi, ' ').replace(/\b(?:NOVEL|COMIC)\b/g, ' '))
  return {
    prefix,
    title: display || squash(raw),
    series: series || squash(raw),
    volume,
    range,
    edition: editionFound[0] ?? 'regular',
    editionWords: editionFound,
    notes,
  }
}

const MERCH_TYPES = [
  [/อะคริลิค|อคริลิค|acrylic/i, 'acrylic_stand'],
  [/พวงกุญแจ|keychain|key ?ring/i, 'keychain'],
  [/โปสเตอร์|poster/i, 'poster'],
  [/โปสการ์ด|postcard/i, 'postcard'],
  [/ที่คั่นหนังสือ|บุ๊กมาร์ก|bookmark/i, 'bookmark'],
  [/ผ้าแขวน|tapestry/i, 'tapestry'],
  [/ฟิกเกอร์|figure|nendoroid|figma/i, 'figure'],
  [/อาร์ตปริ้นท์|art ?print/i, 'art_print'],
  [/เข็มกลัด|\bbadge\b|\bpins?\b/i, 'collectible'],
  [/การ์ดสะสม|card set/i, 'collectible'],
]
const SKIP_GOODS = [
  [/ค่าจัดส่ง|ค่าส่ง|ค่าบริการ|ห่อของขวัญ|ของขวัญ|ห่อปก|shipping|gift wrap/i, 'gift, shipping or wrapping service'],
  [/กล่องเปล่า|เฉพาะกล่องเท่านั้น/i, 'empty box'],
]

const DATE_TH = { 'ม.ค.': 1, 'ก.พ.': 2, 'มี.ค.': 3, 'เม.ย.': 4, 'พ.ค.': 5, 'มิ.ย.': 6, 'ก.ค.': 7, 'ส.ค.': 8, 'ก.ย.': 9, 'ต.ค.': 10, 'พ.ย.': 11, 'ธ.ค.': 12 }
const MONTHS_RE = 'ม\\.ค\\.|ก\\.พ\\.|มี\\.ค\\.|เม\\.ย\\.|พ\\.ค\\.|มิ\\.ย\\.|ก\\.ค\\.|ส\\.ค\\.|ก\\.ย\\.|ต\\.ค\\.|พ\\.ย\\.|ธ\\.ค\\.'
/** "7 ต.ค. 2565" (Buddhist era) -> "2022-10-07"; month and year only -> first of the month. */
export function thaiDate(s) {
  const text = String(s ?? '')
  const pad = (n) => String(n).padStart(2, '0')
  const d = text.match(new RegExp(`(\\d{1,2})\\s+(${MONTHS_RE})\\s+(\\d{4})`))
  if (d) return `${Number(d[3]) - 543}-${pad(DATE_TH[d[2]])}-${pad(Number(d[1]))}`
  const mo = text.match(new RegExp(`(${MONTHS_RE})\\s+(\\d{4})`))
  if (mo) return `${Number(mo[2]) - 543}-${pad(DATE_TH[mo[1]])}-01`
  return null
}

const ROLE_WORDS = /^(?:เรื่อง|ภาพ|วาด|ภาพประกอบ|แปล|ผู้แต่ง|ผู้เขียน|ผู้วาด|ผู้แปล|นักเขียน|นักวาด)\s*/
/** "อ. A / B, C และ D" -> ["A", "B", "C", "D"] */
export function credits(value) {
  return [
    ...new Set(
      String(value ?? '')
        .replace(/\([^)]*\)/g, ' ')
        .split(/\s*[/,]\s*|\s+และ\s+/)
        .map((x) => squash(x).replace(ROLE_WORDS, '').trim())
        .filter((x) => x && x !== '-' && !/^(?:n\/?a|ไม่ระบุ)$/i.test(x)),
    ),
  ]
}

const imageSize = (buf) => {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++
        continue
      }
      const mk = buf[i + 1]
      if (mk === 0xff) {
        i++
        continue
      }
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) }
      if (mk === 0xd8 || (mk >= 0xd0 && mk <= 0xd7) || mk === 0x01) i += 2
      else i += 2 + buf.readUInt16BE(i + 2)
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Build the catalog
// ---------------------------------------------------------------------------
export function build({ list, parents, pages }) {
  const skipped = {}
  const skip = (why) => (skipped[why] = (skipped[why] ?? 0) + 1)
  const books = []
  const merch = []

  for (const p of list) {
    const page = pages.get(p.pid)
    if (!page) {
      skip('product page not available')
      continue
    }
    if (!page.name) {
      skip('no title')
      continue
    }
    const goods = SKIP_GOODS.find(([re]) => re.test(page.name))
    if (goods) {
      skip(goods[1])
      continue
    }
    const tops = new Set()
    for (const c of p.cats) for (const a of ancestors(c, parents)) if (TOP.has(a)) tops.add(a)
    const parsed = parseTitle(page.name)
    const common = { pid: p.pid, ref: `${key}:${p.pid}`, tops, page, parsed, url: p.url }
    if (tops.has(138) && !parsed.prefix) books.push({ ...common, itemType: 'artbook' })
    else if (parsed.prefix) books.push({ ...common, itemType: parsed.prefix })
    else if (parsed.volume != null || parsed.range) books.push({ ...common, itemType: tops.has(1) ? 'light_novel' : 'manga' })
    else merch.push(common)
  }

  // Which series names exist as both a novel and a comic (those get " (นิยาย)" on the novel).
  const formats = new Map()
  for (const b of books) {
    if (b.itemType === 'artbook') continue
    const k = norm(b.parsed.series)
    formats.set(k, new Set([...(formats.get(k) ?? []), b.itemType]))
  }
  const seriesMap = new Map()
  const getSeries = (k, title, type) => {
    if (!seriesMap.has(k)) seriesMap.set(k, { ref: `${key}:series:${sha(k).slice(0, 12)}`, title, original_title: null, series_type: type, genres: new Set(), books: [], merchandise: [] })
    return seriesMap.get(k)
  }
  for (const b of books) {
    const { parsed, page } = b
    let title = parsed.series
    if (b.itemType === 'light_novel' && formats.get(norm(parsed.series))?.has('manga')) title = `${title} (นิยาย)`
    const s = getSeries(`${b.itemType}|${norm(parsed.series)}`, title, b.itemType)
    if (b.tops.has(155)) s.genres.add('Teen Love')
    const notes = [...parsed.notes, ...parsed.editionWords]
    const authors = []
    const illustrators = []
    const translators = []
    for (const [label, value] of page.attrs) {
      if (/ผู้เขียน|ผู้แต่ง|นักเขียน/.test(label)) authors.push(...credits(value))
      else if (/ภาพ|ผู้วาด|นักวาด/.test(label)) illustrators.push(...credits(value))
      else if (/ผู้แปล|แปล/.test(label)) translators.push(...credits(value))
    }
    const publication = page.attrs.find(([label]) => /วางจำหน่าย/.test(label))
    s.books.push({
      ref: b.ref,
      title: parsed.title,
      volume_number: parsed.range ? null : parsed.volume,
      item_type: b.itemType,
      edition_type: parsed.range && parsed.edition === 'regular' ? 'boxset' : parsed.edition,
      edition_notes: notes.length ? notes.join(' · ') : null,
      cover_url: originalImage(page.images[0]) ?? null,
      synopsis: page.detailText ?? null,
      price: page.price,
      currency: 'THB',
      isbn: isbnOf(page.sku),
      product_url: b.url,
      publication_date: publication ? thaiDate(publication[1]) : null,
      authors: [...new Set(authors)],
      illustrators: [...new Set(illustrators)],
      translators: [...new Set(translators)],
      bonus_items: [],
    })
  }

  for (const m of merch) {
    const { page } = m
    const title = parseTitle(page.name).title
    const item = {
      ref: m.ref,
      title,
      merch_type: MERCH_TYPES.find(([re]) => re.test(page.name))?.[1] ?? 'other',
      description: page.detailText ?? null,
      image_url: originalImage(page.images[0]) ?? null,
      price: page.price,
      currency: 'THB',
      product_url: m.url,
    }
    const hay = norm(title)
    let target = null
    let best = 0
    for (const s of seriesMap.values()) {
      const t = norm(s.title.replace(/\s*\(นิยาย\)$/, ''))
      if (t.length >= 4 && t.length > best && hay.includes(t)) {
        target = s
        best = t.length
      }
    }
    if (!target) {
      target = getSeries(`merch|${norm(title)}`, title, 'other')
      warn(`merchandise without a matching series, kept as its own series: ${m.ref} ${title}`)
    }
    target.merchandise.push(item)
  }

  const seriesList = [...seriesMap.values()]
    .map((s) => ({ ...s, genres: [...s.genres] }))
    .sort((a, b) => a.title.localeCompare(b.title, 'th'))
  const allBooks = seriesList.flatMap((s) => s.books)
  const allMerch = seriesList.flatMap((s) => s.merchandise)
  const doc = {
    publisher,
    key,
    source: SITE,
    generated_at: new Date().toISOString(),
    summary: {
      series: seriesList.length,
      books: allBooks.length,
      merchandise: allMerch.length,
      with_isbn: allBooks.filter((b) => b.isbn).length,
      with_synopsis: allBooks.filter((b) => b.synopsis).length,
      skipped,
    },
    warnings,
    series: seriesList,
  }
  return { doc }
}

/** Reads the header of each book cover (first bytes only) and warns about small originals. */
async function probeCovers(result) {
  const dimsFile = path.join(CACHE, 'images.json')
  const dims = fs.existsSync(dimsFile) ? JSON.parse(fs.readFileSync(dimsFile, 'utf8')) : {}
  const urls = [...new Set(result.doc.series.flatMap((s) => s.books.map((b) => b.cover_url)).filter(Boolean))]
  let n = 0
  for (const url of urls) {
    if (!(url in dims)) {
      const buf = await getCached(url, { range: true })
      if (buf) dims[url] = imageSize(buf) || { w: 0, h: 0 }
      if (++n % 25 === 0) fs.writeFileSync(dimsFile, JSON.stringify(dims))
    }
  }
  fs.writeFileSync(dimsFile, JSON.stringify(dims))
  for (const s of result.doc.series) {
    for (const b of s.books) {
      const d = b.cover_url && dims[b.cover_url]
      if (!d) continue
      if (!d.w) warn(`cover size unknown: ${b.ref} ${b.title}`)
      else if (d.w < LOW_RES_WIDTH) warn(`low-resolution cover (${d.w}x${d.h}): ${b.ref} ${b.title}`)
    }
  }
  result.doc.warnings = warnings
  result.doc.summary.cover_sizes_checked = urls.length
}
