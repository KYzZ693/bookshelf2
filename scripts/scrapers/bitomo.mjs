// BiTOMO Manga adapter (https://bitomo.lnwshop.com).
//
// The shop runs LnwShop: server-rendered HTML. Products are listed in the category sitemaps
// (linked from /sitemap.xml). Each product page carries a `var payload = {...}` JSON object with the
// product data (name, prices, product code, images, category) and a description block with the
// synopsis and credits. Every product here is a manga volume; the shop has no merchandise.
//
// Usage:
//   node scripts/scrapers/bitomo.mjs             full run (network, cached on disk)
//   node scripts/scrapers/bitomo.mjs --offline   rebuild the JSON from the cache only
//   node scripts/scrapers/bitomo.mjs --max 5     first N products only (quick test)
//
// Output: scripts/data/bitomo.json. Raw responses: scripts/.cache/bitomo/ (keyed by URL).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const key = 'bitomo'
const PUBLISHER = 'BiTOMO Manga'
const SITE = 'https://bitomo.lnwshop.com'
const UA = 'BookShelfImporter/1.0 (catalog sync)'
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = path.join(SCRIPTS, '.cache', key)
const OUT = path.join(SCRIPTS, 'data', `${key}.json`)
const LOW_RES = 300
const MANGA_CATEGORIES = new Set([1, 2]) // 1 = มังงะ, 2 = สินค้าพรีออเดอร์ (a sub-category of 1)

const args = process.argv.slice(2)
const OFFLINE = args.includes('--offline')
const optValue = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const MAX = optValue('max') ? Number(optValue('max')) : Infinity
let DELAY = Math.max(1000, Number(optValue('delay') ?? 1000)) // never faster than 1 request per second

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…' }
function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : m
    }
    return NAMED[e.toLowerCase()] ?? m
  })
}
const warnings = []
const warn = (text) => warnings.push(text)
const skipped = {}
const skip = (reason) => (skipped[reason] = (skipped[reason] ?? 0) + 1)

// ---------------------------------------------------------------------------
// robots.txt and HTTP cache
// ---------------------------------------------------------------------------
function parseRobots(txt) {
  const groups = []
  let cur = null
  let lastWasAgent = false
  for (const raw of String(txt ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const m = line.match(/^([\w-]+)\s*:\s*(.*)$/)
    if (!m) continue
    const k = m[1].toLowerCase()
    const v = m[2].trim()
    if (k === 'user-agent') {
      if (!lastWasAgent) {
        cur = { agents: [], disallow: [], delay: null }
        groups.push(cur)
      }
      cur.agents.push(v.toLowerCase())
      lastWasAgent = true
      continue
    }
    lastWasAgent = false
    if (!cur) continue
    if (k === 'disallow' && v) cur.disallow.push(v)
    if (k === 'crawl-delay') cur.delay = Number(v)
  }
  const me = 'bookshelfimporter'
  return groups.find((g) => g.agents.some((a) => a !== '*' && me.includes(a))) ?? groups.find((g) => g.agents.includes('*')) ?? { disallow: [], delay: null }
}
let rules = { disallow: [], delay: null }

const cacheFile = (url) => path.join(CACHE, 'http', `${crypto.createHash('sha1').update(url).digest('hex')}.txt`)
const allowed = (url) => {
  const p = new URL(url).pathname
  return !rules.disallow.some((d) => p.startsWith(d))
}

let lastRequestAt = 0
async function pace() {
  const wait = lastRequestAt + DELAY - Date.now()
  if (wait > 0) await sleep(wait)
  lastRequestAt = Date.now()
}

/** Text body of a URL: from the cache, or fetched (2 retries with backoff) and cached. null if unavailable. */
async function fetchText(url) {
  const file = cacheFile(url)
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8')
  if (fs.existsSync(`${file}.404`)) return null
  if (OFFLINE) return null
  if (!allowed(url)) {
    warn(`robots.txt disallows ${url}, not fetched`)
    return null
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await pace()
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xml;q=0.9,*/*;q=0.8' } })
      if (res.status === 404 || res.status === 410) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(`${file}.404`, '')
        return null
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = await res.text()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
      return text
    } catch (e) {
      if (attempt === 2) {
        warn(`could not fetch ${url}: ${e.message}`)
        return null
      }
      await sleep(2000 * 2 ** attempt)
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Image sizes from the first bytes (PNG, JPEG, GIF, WebP)
// ---------------------------------------------------------------------------
export function imageSize(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  }
  if (buf.length >= 10 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) }
  }
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const type = buf.toString('ascii', 12, 16)
    if (type === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) }
    if (type === 'VP8L') return { w: 1 + (buf[21] | ((buf[22] & 0x3f) << 8)), h: 1 + (((buf[22] & 0xc0) >> 6) | (buf[23] << 2) | ((buf[24] & 0x0f) << 10)) }
    if (type === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff }
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++
        continue
      }
      const marker = buf[i + 1]
      if (marker === 0xff) {
        i++
        continue
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) }
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) i += 2
      else i += 2 + buf.readUInt16BE(i + 2)
    }
  }
  return null
}

const dimsFile = path.join(CACHE, 'images.json')
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

async function probeImage(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await pace()
      const res = await fetch(url, { headers: { 'user-agent': UA, range: 'bytes=0-65535' } })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      const chunks = []
      let total = 0
      let size = null
      while (total < 65536 && !size) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(Buffer.from(value))
        total += value.length
        size = imageSize(Buffer.concat(chunks))
      }
      await reader.cancel().catch(() => {})
      return size ?? { w: 0, h: 0 }
    } catch (e) {
      if (attempt === 2) {
        warn(`could not read the size of ${url}: ${e.message}`)
        return null
      }
      await sleep(2000 * 2 ** attempt)
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Sitemaps and product pages
// ---------------------------------------------------------------------------
const locs = (xml) => [...String(xml ?? '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeEntities(m[1]))

/** The JSON object that follows `marker` in the HTML (brace matching, string-aware). */
export function jsonAfter(html, marker) {
  const i = html.indexOf(marker)
  if (i < 0) return null
  const start = html.indexOf('{', i + marker.length)
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let esc = false
  for (let j = start; j < html.length; j++) {
    const c = html[j]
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
          return JSON.parse(html.slice(start, j + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/** Description block -> plain lines (the editor HTML of the description cell). */
export function descriptionLines(html) {
  const m = html.match(/<td class="bodyTD mceContentBody">([\s\S]*?)<\/td>\s*<\/tr>/)
  if (!m) return []
  const text = decodeEntities(m[1].replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, ''))
  return text
    .split('\n')
    .map((s) => squash(s))
    .filter(Boolean)
}

const CREDIT_ROLE = {
  เรื่อง: 'authors',
  ผู้เขียน: 'authors',
  ผู้แต่ง: 'authors',
  ภาพ: 'illustrators',
  ผู้วาด: 'illustrators',
  วาดภาพ: 'illustrators',
  ภาพประกอบ: 'illustrators',
  แปล: 'translators',
  ผู้แปล: 'translators',
  นักแปล: 'translators',
}
const ROLE_WORDS = new Set(Object.keys(CREDIT_ROLE))

/** "Name A, Name B / Name C และ Name D" -> names, role words and placeholders dropped. */
export function splitNames(value) {
  const parts = String(value ?? '')
    .replace(/\s*[(（][^)）]*[)）]/g, '')
    .split(/\s*(?:,|\/|、|\band\b|และ)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s && !ROLE_WORDS.has(s) && !/^(?:-+|N\/?A|ไม่ระบุ)$/i.test(s))
  return [...new Set(parts)]
}

/** Synopsis and credits from the description lines. Synopsis starts at "เรื่องย่อ :" and ends at the claim policy. */
export function parseDescription(lines) {
  const credits = { authors: [], illustrators: [], translators: [] }
  const synopsis = []
  let inSynopsis = false
  for (const line of lines) {
    if (inSynopsis && /^\*{3}|^เงื่อนไข|^\d\.\s*กรณี/.test(line)) break
    const sy = line.match(/^เรื่องย่อ\s*[:：]\s*(.*)$/)
    if (sy) {
      inSynopsis = true
      const body = sy[1].replace(/^(?:เรื่องย่อ\s*[:：]\s*)+/, '').trim()
      if (body) synopsis.push(body)
      continue
    }
    if (inSynopsis) {
      synopsis.push(line)
      continue
    }
    const cr = line.match(/^([ก-๙A-Za-z]+)\s*[:：]\s*(.+)$/)
    if (cr && CREDIT_ROLE[cr[1]]) {
      for (const n of splitNames(cr[2])) if (!credits[CREDIT_ROLE[cr[1]]].includes(n)) credits[CREDIT_ROLE[cr[1]]].push(n)
    }
  }
  const text = synopsis.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { synopsis: text || null, credits }
}

/** Product title -> series title, volume number, edition. */
export function parseTitle(raw) {
  let t = squash(raw)
  let edition = 'regular'
  let boxNote = null
  const box = t.match(/\s*\+\s*((?:กล่อง\s*)?box\s*set[^+]*)$/i)
  if (box) {
    boxNote = squash(box[1])
    edition = 'boxset'
    t = t.slice(0, box.index)
  }
  t = squash(t.replace(/\s*[(（](?:จบ|เล่มจบ)[)）]/g, ''))
  if (edition === 'regular' && /limited|ลิมิเต็ด/i.test(raw)) edition = 'limited'
  if (edition === 'regular' && /special|ฉบับพิเศษ/i.test(raw)) edition = 'special'
  let volume = null
  const v = t.match(/^(.*\S)\s+(\d{1,3})$/)
  if (v) {
    volume = Number(v[2])
    t = v[1]
  }
  return { series: squash(t), volume, edition, boxNote }
}

/** ISBN-13 from a product code: digits only, must start 978 / 979. Internal SKUs and other codes give null. */
export function isbnOf(code) {
  const d = String(code ?? '').replace(/[\s-]/g, '')
  if (!/^(?:978|979)\d{10}$/.test(d)) return { isbn: null, valid: null }
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1)
  return { isbn: d, valid: (10 - (sum % 10)) % 10 === Number(d[12]) }
}

/** Cover: the product's main image, in the original (_raw) size. */
const rawUrl = (u) => (u ? String(u).replace(/\/_resize\/\d+\/\d+\//, '/_raw/') : null)

const slugOf = (s) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')

/** One cached product page -> a book row, or a skip reason. */
function readProduct(html, meta) {
  const payload = jsonAfter(html, 'var payload = ')
  const pd = payload?.pdata
  if (!pd) return { skip: 'page without product data' }
  const cat = Number(pd.category_id ?? pd.category?.id)
  if (!MANGA_CATEGORIES.has(cat)) return { skip: `not a manga category (category ${cat})` }
  const name = decodeEntities(squash(pd.name ?? pd.title ?? ''))
  if (!name) return { skip: 'no title' }
  if (Number(pd.has_sub) === 1) warn(`product ${meta.id} has variants (sub_options), only the base product was read: ${name}`)

  const title = parseTitle(name)
  const lines = descriptionLines(html)
  const { synopsis, credits } = parseDescription(lines)
  const { isbn, valid } = isbnOf(pd.barcode ?? pd.code)
  if (isbn && valid === false) warn(`ISBN check digit does not match: ${isbn} (product ${meta.id} ${name})`)
  // Regular price: the struck-through price when the shop shows one, otherwise the price.
  const price = Math.max(Number(pd.price_old) || 0, Number(pd.price) || 0) || null
  const item_type = /นิยาย|โนเวล/.test(name) ? 'light_novel' : 'manga'
  const cover = rawUrl(pd.image ?? pd.images?.[0] ?? null)

  return {
    series: title.series,
    series_type: item_type,
    book: {
      ref: `${key}:${meta.id}`,
      title: name,
      volume_number: title.volume,
      item_type,
      edition_type: title.edition,
      edition_notes: title.boxNote,
      cover_url: cover,
      synopsis,
      price,
      currency: 'THB',
      isbn,
      product_url: meta.url,
      publication_date: null,
      authors: credits.authors,
      illustrators: credits.illustrators,
      translators: credits.translators,
      bonus_items: title.edition === 'boxset' && title.boxNote ? [title.boxNote] : [],
    },
    code: pd.barcode ?? pd.code ?? null,
    hasPriceOld: Number(pd.price_old) > 0,
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(CACHE, { recursive: true })
  const started = Date.now()

  const robotsText = await fetchText(`${SITE}/robots.txt`)
  rules = parseRobots(robotsText)
  if (rules.delay && rules.delay > 1) DELAY = Math.max(DELAY, rules.delay * 1000)

  const index = await fetchText(`${SITE}/sitemap.xml`)
  const categorySitemaps = locs(index).filter((u) => /\/category\/\d+\/sitemap\.xml$/.test(u))
  if (!categorySitemaps.length) throw new Error(OFFLINE ? 'No cached sitemap: run once without --offline' : 'No category sitemaps found on the shop')

  const products = new Map()
  for (const cs of categorySitemaps) {
    for (const u of locs(await fetchText(cs))) {
      const m = u.match(/\/product\/(\d+)\//)
      if (m && !products.has(m[1])) products.set(m[1], { id: m[1], url: u })
    }
  }
  const wanted = [...products.values()].sort((a, b) => Number(a.id) - Number(b.id)).slice(0, MAX)
  if (Number.isFinite(MAX)) warn(`partial run (--max ${MAX}): only the first ${wanted.length} of ${products.size} products`)
  console.log(`${products.size} products in the sitemaps, reading ${wanted.length}`)

  const rows = []
  let n = 0
  for (const meta of wanted) {
    const html = await fetchText(meta.url)
    n++
    if (n % 10 === 0) console.log(`  read ${n}/${wanted.length}`)
    if (!html) {
      skip('product page not available')
      continue
    }
    const r = readProduct(html, meta)
    if (r.skip) {
      skip(r.skip)
      continue
    }
    rows.push(r)
  }

  // Series: one per title (manga and novel of one work stay apart, novels get "(นิยาย)").
  const seriesKey = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim()
  const bySeries = new Map()
  for (const r of rows) {
    const k = `${seriesKey(r.series)}|${r.series_type}`
    if (!bySeries.has(k)) bySeries.set(k, { title: r.series, series_type: r.series_type, books: [] })
    bySeries.get(k).books.push(r)
  }
  const both = new Map()
  for (const s of bySeries.values()) both.set(seriesKey(s.title), new Set([...(both.get(seriesKey(s.title)) ?? []), s.series_type]))
  const refs = new Set()
  const series = []
  for (const s of bySeries.values()) {
    const title = both.get(seriesKey(s.title)).size > 1 && s.series_type === 'light_novel' ? `${s.title} (นิยาย)` : s.title
    let ref = `${key}:series:${slugOf(s.title) || 'untitled'}`
    for (let i = 2; refs.has(ref); i++) ref = `${key}:series:${slugOf(s.title)}-${i}`
    refs.add(ref)
    const books = s.books.map((r) => r.book).sort((a, b) => (a.edition_type === 'regular' ? 0 : 1) - (b.edition_type === 'regular' ? 0 : 1) || (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9))
    series.push({ ref, title, original_title: null, series_type: s.series_type, genres: [], books, merchandise: [] })
  }

  // Covers: a box set is a photo of the box, so it borrows the flat cover of the regular volume with the same number.
  const regularCover = new Map()
  for (const s of series) for (const b of s.books) if (b.edition_type === 'regular' && b.volume_number != null) regularCover.set(`${s.ref}|${b.volume_number}`, b.cover_url)
  for (const s of series) {
    for (const b of s.books) {
      if (b.edition_type === 'regular' || b.volume_number == null) continue
      const flat = regularCover.get(`${s.ref}|${b.volume_number}`)
      if (flat) b.cover_url = flat
    }
  }

  // Cover sizes (first bytes only), cached by URL.
  const dims = readJson(dimsFile, {})
  const covers = [...new Set(series.flatMap((s) => s.books.map((b) => b.cover_url)).filter(Boolean))]
  const todo = covers.filter((u) => !dims[u])
  if (!OFFLINE && todo.length) console.log(`  measuring ${todo.length} cover images`)
  for (const u of todo) {
    if (OFFLINE) break
    const size = allowed(u) ? await probeImage(u) : null
    if (size) dims[u] = size
    fs.writeFileSync(dimsFile, JSON.stringify(dims))
  }
  for (const s of series) {
    for (const b of s.books) {
      const d = dims[b.cover_url]
      if (!b.cover_url) warn(`no cover: ${b.ref} ${b.title}`)
      else if (!d || !d.w) warn(`cover size unknown: ${b.ref} ${b.title}`)
      else if (d.w < LOW_RES) warn(`low-resolution cover (${d.w}x${d.h}): ${b.ref} ${b.title}`)
    }
  }

  // Checks on the data.
  for (const s of series) {
    const seen = new Map()
    for (const b of s.books) {
      if (b.volume_number == null && b.edition_type === 'regular' && s.books.length > 1) warn(`no volume number among several books: ${b.ref} ${b.title}`)
      if (b.edition_type !== 'regular' || b.volume_number == null) continue
      if (seen.has(b.volume_number)) warn(`two regular books share volume ${b.volume_number} of "${s.title}": ${seen.get(b.volume_number)} and ${b.ref}`)
      else seen.set(b.volume_number, b.ref)
    }
  }
  const noSynopsis = rows.filter((r) => !r.book.synopsis).length
  if (noSynopsis) warn(`${noSynopsis} of ${rows.length} books have no synopsis text: their description is only a detail image`)
  const noPrice = rows.filter((r) => r.book.price == null).length
  if (noPrice) warn(`${noPrice} books without a price`)
  const codeOnly = rows.filter((r) => !r.book.isbn && r.code).map((r) => `${r.book.ref}=${r.code}`)
  if (codeOnly.length) warn(`product codes that are not ISBNs (stored as null): ${codeOnly.join(', ')}`)
  const boxNoRegular = series.flatMap((s) => s.books).filter((b) => b.edition_type === 'boxset' && !regularCover.get(`${series.find((s) => s.books.includes(b))?.ref}|${b.volume_number}`))
  for (const b of boxNoRegular) warn(`box set without a regular volume to borrow the cover from: ${b.ref} ${b.title}`)

  const books = series.flatMap((s) => s.books)
  const out = {
    publisher: PUBLISHER,
    key,
    source: SITE,
    generated_at: new Date().toISOString(),
    summary: {
      series: series.length,
      books: books.length,
      merchandise: 0,
      with_isbn: books.filter((b) => b.isbn).length,
      with_synopsis: books.filter((b) => b.synopsis).length,
      skipped,
    },
    warnings,
    series: series.sort((a, b) => a.title.localeCompare(b.title, 'th')),
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n')
  console.log(`wrote ${OUT}`)
  console.log(JSON.stringify(out.summary))
  console.log(`${warnings.length} warnings, ${((Date.now() - started) / 1000).toFixed(0)} s`)
}

main().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
