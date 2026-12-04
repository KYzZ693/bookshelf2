#!/usr/bin/env node
// Amarin Book Center (amarinbooks.com, WooCommerce) catalog scraper.
// Web-novel / comic imprints only. Writes scripts/data/amarin.json.
//
//   node scripts/scrapers/amarin.mjs              full crawl (network, cached)
//   node scripts/scrapers/amarin.mjs --offline    rebuild from scripts/.cache/amarin only
//   node scripts/scrapers/amarin.mjs --max N      limit products (quick test)
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CACHE_DIR = path.join(ROOT, 'scripts', '.cache', 'amarin')
const DATA_DIR = path.join(ROOT, 'scripts', 'data')
const OUT_FILE = path.join(DATA_DIR, 'amarin.json')

const KEY = 'amarin'
const PUBLISHER = 'Amarin'
const SHOP = 'https://amarinbooks.com'
const UA = 'BookShelfImporter/1.0 (catalog sync)'
const DELAY_MS = 1500 // shop is behind Cloudflare: keep it slow

// Imprints (brand ids on the shop).
const BRANDS = [
  { id: 132, name: 'ROSE' },
  { id: 3136, name: 'Rose Comic' },
  { id: 3116, name: 'Lilac' },
  { id: 2949, name: 'Levon' },
  { id: 2733, name: 'Peony' },
  { id: 3192, name: 'Peony Publishing' },
  { id: 3125, name: 'Prism' },
  { id: 3161, name: 'prism publishing' },
  { id: 3146, name: 'ปริซึม' },
  { id: 3186, name: 'Camellia' },
  { id: 3117, name: 'Camellia Novel' },
  { id: 3133, name: 'Words publishing' },
  { id: 3151, name: 'Tale publishing' },
  { id: 3174, name: 'Kira' },
  { id: 3173, name: 'NANA' },
  { id: 3175, name: 'Us Publishing' },
  { id: 3162, name: 'shine publishing' },
]
// Imprints the brief marks "include only if translated web novels / LN / comics".
// For these, a product is kept only if its category or text shows web-novel / LN / comic origin.
const CONDITIONAL_BRAND_NAMES = new Set(['Words publishing', 'Tale publishing', 'Kira', 'NANA', 'Us Publishing', 'shine publishing'])

const args = process.argv.slice(2)
const OFFLINE = args.includes('--offline')
const MAX = (() => {
  const i = args.indexOf('--max')
  if (i >= 0) return Number(args[i + 1])
  const m = args.find((a) => a.startsWith('--max='))
  return m ? Number(m.split('=')[1]) : Infinity
})()

const warnings = []
const warn = (msg) => warnings.push(msg)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------- cached, throttled fetch ----------
let lastRequestAt = 0
function cachePath(url) {
  const h = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16)
  return path.join(CACHE_DIR, `${h}.json`)
}

// Returns { status, totalPages, body } from disk cache, or from the network (and caches it).
async function get(url) {
  const file = cachePath(url)
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  if (OFFLINE) return null
  let lastErr = null
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(2000 * attempt * attempt)
    const wait = lastRequestAt + DELAY_MS - Date.now()
    if (wait > 0) await sleep(wait)
    lastRequestAt = Date.now()
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(60000),
      })
      const body = await res.text()
      if (res.status >= 500 || res.status === 429) {
        lastErr = `HTTP ${res.status}`
        continue
      }
      const rec = { url, status: res.status, totalPages: res.headers.get('x-wp-totalpages'), body }
      if (res.status === 200) {
        fs.mkdirSync(CACHE_DIR, { recursive: true })
        fs.writeFileSync(file, JSON.stringify(rec))
      }
      return rec
    } catch (e) {
      lastErr = e.cause?.code || e.name || String(e)
    }
  }
  warn(`request failed after retries: ${url} (${lastErr})`)
  return null
}


// Binary fetch for cover samples (cached like JSON, throttled like every shop request).
async function getBinary(url) {
  const file = cachePath(url) + ".bin"
  if (fs.existsSync(file)) return fs.readFileSync(file)
  if (OFFLINE) return null
  const wait = lastRequestAt + DELAY_MS - Date.now()
  if (wait > 0) await sleep(wait)
  lastRequestAt = Date.now()
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) })
    if (res.status !== 200) return null
    const buf = Buffer.from(await res.arrayBuffer())
    fs.mkdirSync(CACHE_DIR, { recursive: true })
    fs.writeFileSync(file, buf)
    return buf
  } catch (e) {
    return null
  }
}

// ---------- text helpers ----------
function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

function htmlToText(html) {
  let s = String(html ?? '')
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '')
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '- ')
  s = s.replace(/<[^>]+>/g, '')
  s = decodeEntities(s)
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const cleanTitle = (s) => decodeEntities(s).replace(/\s+/g, ' ').trim()
const normKey = (s) =>
  cleanTitle(s)
    .toLowerCase()
    .replace(/\(การ์ตูน\)|\(นิยาย\)/g, '')
    .replace(/^ชุด\s+/, '')
    .replace(/[\s'"’‘“”.,:;!?\-–—_()[\]{}&+#]/g, '')
const hashId = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12)

// THB amount from a WooCommerce minor-unit string ("59500" -> 595).
function thbOf(p) {
  const minor = Number(p.prices?.currency_minor_unit ?? 2)
  const raw = p.prices?.regular_price || p.prices?.price || '0'
  return Math.round(Number(raw) / 10 ** minor)
}

// Largest image from srcset (WordPress lists widths), falling back to src.
function largestImage(img) {
  if (!img) return null
  let best = { url: img.src, w: 0 }
  for (const part of String(img.srcset || '').split(',')) {
    const m = part.trim().match(/^(\S+)\s+(\d+)w$/)
    if (m && Number(m[2]) > best.w) best = { url: m[1], w: Number(m[2]) }
  }
  return { url: best.url, w: best.w || null }
}

// Pixel width of a PNG / JPEG / WebP buffer, read from its header only.
function imageWidth(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return buf.readUInt32BE(16)
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null
      const marker = buf[i + 1]
      const len = buf.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xc3) return buf.readUInt16BE(i + 7)
      i += 2 + len
    }
  }
  if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16)
    if (chunk === 'VP8X') return 1 + buf.readUIntLE(24, 3)
    if (chunk === 'VP8 ') return buf.readUInt16LE(26) & 0x3fff
    if (chunk === 'VP8L') return 1 + (((buf[22] & 0x3f) << 8) | buf[21])
  }
  return null
}

// ---------- 1. download every product of every imprint ----------
// Returns Map<productId, { product, brandIds:Set<number>, brandNames:Set<string> }>
async function downloadProducts() {
  const byId = new Map()
  for (const brand of BRANDS) {
    let page = 1
    let totalPages = 1
    do {
      const url = `${SHOP}/wp-json/wc/store/v1/products?brand=${brand.id}&per_page=100&page=${page}`
      const res = await get(url)
      if (!res) {
        warn(`imprint ${brand.name} (${brand.id}) page ${page} could not be fetched; its products are missing from this run`)
        break
      }
      if (res.status !== 200) {
        warn(`imprint ${brand.name} (${brand.id}) page ${page}: HTTP ${res.status}`)
        break
      }
      totalPages = Number(res.totalPages || 1)
      for (const p of JSON.parse(res.body)) {
        if (!byId.has(p.id)) byId.set(p.id, { product: p, brandIds: new Set(), brandNames: new Set() })
        byId.get(p.id).brandIds.add(brand.id)
        byId.get(p.id).brandNames.add(brand.name)
      }
      page++
    } while (page <= totalPages)
  }
  return byId
}

// ---------- 2. per-product parsing ----------
const CREDIT_RE = /^(ผู้เขียน|ผู้แต่ง|นักเขียน|ผู้แปล|นักแปล|ผู้วาดภาพประกอบ|ผู้วาด|ภาพประกอบ|ภาพ|เรื่องและภาพ|เรื่อง)\s*[:：]\s*(.+)$/

function parseCredits(text) {
  const authors = []
  const illustrators = []
  const translators = []
  for (const line of text.split('\n')) {
    const m = line.trim().match(CREDIT_RE)
    if (!m) continue
    const role = m[1]
    const names = m[2]
      .split(/\s*\/\s*|\s*,\s*|\s+และ\s+|\s*&\s*/)
      .map((n) => n.replace(/^(เรื่อง|ภาพ|แปล|ผู้แต่ง|ผู้เขียน|ผู้วาด)\s*/, '').replace(/<[^>]+>/g, '').trim())
      .filter((n) => n && n !== '-')
    if (/เขียน|แต่ง|เรื่อง/.test(role)) authors.push(...names)
    else if (/แปล/.test(role)) translators.push(...names)
    else illustrators.push(...names)
  }
  const uniq = (a) => [...new Set(a)]
  return { authors: uniq(authors), illustrators: uniq(illustrators), translators: uniq(translators) }
}

function synopsisOf(text) {
  const s = text
    .split('\n')
    .filter((l) => !CREDIT_RE.test(l.trim()))
    .filter((l) => !/Preread/i.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return s || null
}

// Edition wording: returns { type, notes }. Notes keep the wording; type is limited/special/boxset/regular.
function detectEdition(name) {
  let type = 'regular'
  const notes = []
  if (/limited/i.test(name)) type = 'limited'
  else if (/พิเศษ|special/i.test(name)) type = 'special'
  if (/boxset|vbox|boxed set/i.test(name)) type = 'boxset'
  if (/ปกแข็ง/.test(name)) notes.push('ปกแข็ง (hardcover)')
  if (/limited set/i.test(name)) notes.push('Limited Set')
  if (/boxset|vbox|boxed set/i.test(name)) notes.push('Box set')
  if (/pre-?order|pre-?sale/i.test(name)) notes.push('Pre-order')
  if (/\+\s*พรีเมียม/.test(name)) notes.push('Premium bonus')
  if (/ล\.พิเศษ|เล่มพิเศษ/.test(name)) notes.push('เล่มพิเศษ (special volume)')
  if (/ปกอ่อน/.test(name)) notes.push('ปกอ่อน (softcover)')
  for (const m of name.matchAll(/\((ฉ\.[^)]*|ฉบับ[^)]*|New|ใหม่|re-?newed|พิมพ์ซ้ำ[^)]*|ปกใหม่|เปลี่ยนปก[^)]*)\)/gi)) {
    notes.push(m[1])
  }
  if (/ฉบับครบรอบ/.test(name) && !notes.some((n) => /ครบรอบ/.test(n))) notes.push('ฉบับครบรอบ (anniversary)')
  return { type, notes: [...new Set(notes)] }
}

// Splits a shop title into series / volume / bundle range / edition.
function parseTitle(rawName) {
  let name = cleanTitle(rawName).replace(/[–—]/g, '-')
  name = name.replace(/\{\s*pre-?order\s*\}|\(\s*pre-?order\s*\)|\[\s*pre-?order\s*\]|\(\s*pre-?sale\s*\)/gi, ' ')
  name = cleanTitle(name)
  const edition = detectEdition(name)
  let boxset = edition.type === 'boxset'

  // "... (ชุด X เล่ม N)" or "... (ชุด X N)": the series sits inside the brackets
  const paren = name.match(/^(.*?)\s*\(ชุด\s*([^)]+?)\s*\)\s*$/)
  if (paren && !/เล่มจบ|จบ$/.test(paren[2])) {
    const inner = paren[2]
    const v = inner.match(/เล่ม\s*(\d+(?:\.\d+)?)\s*$/) || inner.match(/\s(\d+(?:\.\d+)?)\s*$/)
    return {
      series: inner.replace(/\s*เล่ม\s*\d+(?:\.\d+)?\s*$/, '').replace(/\s+\d+(?:\.\d+)?$/, '').trim(),
      seriesFromBrackets: true,
      volume: v ? Number(v[1]) : null,
      range: null,
      boxset,
      edition,
    }
  }

  let base = name
  let volume = null
  let range = null
  const rangeMatch = name.match(/เล่ม\s*(\d+)\s*-\s*(\d+)/)
  const countMatch = name.match(/\(?\s*(\d+)\s*เล่มจบ\s*\)?/)
  const bareRange = name.match(/\s(\d{1,2})-(\d{1,2})(?:\s*\([^)]*\))?\s*$/)
  const trailingNo = name.match(/\s(\d{1,3})(?:\s*\([^)]*\))?\s*$/)
  if (rangeMatch) {
    range = { from: Number(rangeMatch[1]), to: Number(rangeMatch[2]) }
    base = name.slice(0, rangeMatch.index)
  } else if (countMatch) {
    range = { from: 1, to: Number(countMatch[1]) }
    base = name.slice(0, countMatch.index)
  } else if (bareRange) {
    range = { from: Number(bareRange[1]), to: Number(bareRange[2]) }
    base = name.slice(0, bareRange.index)
  } else {
    const single = name.match(/เล่ม\s*(\d+(?:\.\d+)?)/)
    if (single) {
      volume = Number(single[1])
      base = name.slice(0, single.index)
    } else if (trailingNo) {
      volume = Number(trailingNo[1])
      base = name.slice(0, trailingNo.index)
    }
  }
  if (range) boxset = true
  // drop an unclosed "(" left behind by a cut ("ชุดผี (งานสรจักร 3 เล่มจบ)")
  base = base.replace(/\(\s*[^)]*$/, '')
  base = base.replace(/\s+\d+(?:-\d+)?\s*$/, '') // "... 1-2" left over before "(2 เล่มจบ)"
  return { series: base.trim(), seriesFromBrackets: false, volume, range, boxset, edition }
}

function cleanSeriesTitle(s) {
  let t = cleanTitle(s)
  t = t.replace(/^(Boxset|Vbox|Boxed Set)\s*[+:–—-]?\s*/i, '')
  t = t.replace(/^ชุด\s+/, '')
  t = t.replace(/\s*\+\s*$/, '')
  t = t.replace(/\s*\((จบ|เล่มจบ|ฉ\.[^)]*|ปกแข็ง|ปกอ่อน|New|ใหม่|re-?newed|พิมพ์ซ้ำ[^)]*|Limited Set|ฉบับ[^)]*|ปกใหม่|เปลี่ยนปก[^)]*)\)\s*$/i, '')
  t = t.replace(/\s*\((จบ|เล่มจบ|ฉ\.[^)]*|ปกแข็ง|ปกอ่อน|New|ใหม่|re-?newed|พิมพ์ซ้ำ[^)]*|Limited Set|ฉบับ[^)]*|ปกใหม่|เปลี่ยนปก[^)]*)\)\s*$/i, '')
  return t.replace(/\s{2,}/g, ' ').trim()
}

const MERCH_RE = /^(ของแถม|Set\s|แฟ้ม)|สแตนดี้|โปสการ์ด|โปสเตอร์|อะคริลิค|พวงกุญแจ|ที่คั่น|แทเปสทรี|สติ๊กเกอร์|สติกเกอร์/i
function merchTypeOf(name) {
  if (/อะคริลิค|acrylic|สแตนดี้|stand/i.test(name)) return 'acrylic_stand'
  if (/โปสการ์ด|postcard/i.test(name)) return 'postcard'
  if (/โปสเตอร์|poster/i.test(name)) return 'poster'
  if (/พวงกุญแจ|keychain/i.test(name)) return 'keychain'
  if (/ที่คั่น|bookmark/i.test(name)) return 'bookmark'
  if (/แทเปสทรี|tapestry/i.test(name)) return 'tapestry'
  return 'other'
}

function isWebNovelOrigin(p, desc) {
  const cats = (p.categories || []).map((c) => decodeEntities(c.name)).join(' > ')
  const name = cleanTitle(p.name)
  return (
    /นิยายวาย|นิยายรัก|นิยายโรแมนติก|นิยายจีน|นิยายญี่ปุ่น|นิยายแปลเกาหลี/.test(cats) ||
    /การ์ตูน/.test(name) ||
    /เว็บนิยาย|ไลท์โนเวล|ไลต์โนเวล|มังงะ|มังฮวา|แมนฮวา|มันฮวา|web ?novel|light novel|manhwa|manhua|manga/i.test(name + ' ' + desc)
  )
}

function classifySkip(p, ctx) {
  const name = cleanTitle(p.name)
  const cats = (p.categories || []).map((c) => decodeEntities(c.name))
  if (p.type === 'external' || p.type === 'grouped') return 'external listing (not sold by the shop)'
  if (/^E-?Book\b/i.test(name) || cats.some((c) => /E-Book Only/i.test(c))) return 'e-book only (no print edition)'
  if (/ค่าจัดส่ง|ค่าส่ง|ห่อของขวัญ|gift wrap|shipping/i.test(name)) return 'gift/shipping/wrapping service'
  if (cats.some((c) => /จิตวิทยา|ไลฟ์สไตล์|การ์ตูนความรู้|ศิลปะ/.test(c))) return 'non-fiction (not in scope)'
  if (cats.some((c) => /วรรณกรรมเยาวชน/.test(c))) return "children's book"
  if (/หนังสือภาพ/.test(ctx.desc)) return "picture book (children's)"
  if (ctx.conditional && !ctx.webNovelOrigin) return 'imprint not translated web novel / LN / comic'
  return null
}

function genresFor(p, desc, comic, brandNames) {
  const cats = (p.categories || []).map((c) => decodeEntities(c.name)).join(' > ')
  const name = cleanTitle(p.name)
  const g = []
  if (comic) {
    if (/เกาหลี|แมนฮวา|มันฮวา|manhwa|korean/i.test(desc)) g.push('Manhwa')
    else if (/จีน|มังฮวา|มั่นฮวา|manhua|chinese/i.test(desc)) g.push('Manhua')
  } else {
    if (/นิยายวาย/.test(cats)) g.push("Boys' Love")
    if (/นิยายรัก|นิยายโรแมนติก/.test(cats)) g.push('Romance')
    if (/แฟนตาซี/.test(cats)) g.push('Fantasy')
    if (/สืบสวน|สิบสวน/.test(cats) || /คดี|ฆาตกร/.test(name)) g.push('Mystery')
    if (/นิยายจีน/.test(cats)) g.push('Chinese novel')
    if (/นิยายญี่ปุ่น/.test(cats)) g.push('Japanese novel')
    if (/นิยายแปลเกาหลี/.test(cats)) g.push('Korean novel')
  }
  for (const b of brandNames) g.push(`Imprint: ${b}`)
  return [...new Set(g)]
}

// ---------- 3. build catalog ----------
async function main() {
  const started = Date.now()
  const products = await downloadProducts()
  console.log(`unique products: ${products.size}`)

  const skipped = {}
  const addSkip = (reason) => (skipped[reason] = (skipped[reason] || 0) + 1)
  const seriesMap = new Map() // key -> working series object
  const merchItems = []
  let placeholderCount = 0
  let processed = 0

  const list = [...products.values()].sort((a, b) => a.product.id - b.product.id)
  for (const entry of list) {
    if (processed++ >= MAX) break
    const { product: p } = entry
    const name = cleanTitle(p.name)
    // Imprints as the shop itself lists them on the product (the brand-page query can
    // also return novels tagged "Rose Comic"; those are not comics unless titled as one).
    const shopImprints = (p.brands || []).map((b) => BRANDS.find((x) => x.id === b.id)).filter(Boolean)
    const comic = /การ์ตูน/.test(name)
    const brandNames = [...new Set(shopImprints.map((b) => b.name).filter((n) => comic || n !== 'Rose Comic'))]
    const brandIdsOfProduct = shopImprints.map((b) => b.id)
    const conditional = brandIdsOfProduct.length > 0 && brandIdsOfProduct.every((id) => CONDITIONAL_BRAND_NAMES.has(BRANDS.find((b) => b.id === id).name))
    const desc = htmlToText(p.description) + '\n' + htmlToText(p.short_description)
    const webNovelOrigin = isWebNovelOrigin(p, desc)

    if (MERCH_RE.test(name)) {
      let price = thbOf(p)
      if (price >= 9999) {
        placeholderCount++
        price = 0
      }
      merchItems.push({
        id: p.id,
        name,
        type: merchTypeOf(name),
        price,
        image: largestImage(p.images?.[0])?.url ?? null,
        url: p.permalink,
        brandNames,
        conditional,
        webNovelOrigin,
      })
      continue
    }

    const reason = classifySkip(p, { conditional, webNovelOrigin, desc })
    if (reason) {
      addSkip(reason)
      continue
    }

    const parsed = parseTitle(p.name)
    let seriesTitle = parsed.seriesFromBrackets ? parsed.series : cleanSeriesTitle(parsed.series)
    if (!seriesTitle) seriesTitle = cleanSeriesTitle(name)
    const type = comic ? 'manga' : 'novel'
    const key = `${type}:${normKey(seriesTitle)}`
    if (!seriesMap.has(key)) {
      seriesMap.set(key, { title: seriesTitle, series_type: type, genres: new Set(), books: [], merchandise: [], rangeBundles: [] })
    }
    const series = seriesMap.get(key)
    for (const g of genresFor(p, desc, comic, brandNames)) series.genres.add(g)

    const credits = parseCredits(desc)
    const synopsis = synopsisOf(htmlToText(p.description))
    const cover = largestImage(p.images?.[0])
    if (!cover) warn(`no cover image for product ${p.id} (${name})`)
    if (cover && cover.w && cover.w < 300) warn(`cover under 300 px for product ${p.id} (${cover.w}px)`)
    let isbn = null
    for (const m of ((p.description || '') + ' ' + (p.short_description || '')).matchAll(/97[89][\d\- ]{10,16}/g)) {
      const digits = m[0].replace(/\D/g, '')
      if (digits.length === 13) {
        isbn = digits
        break
      }
    }
    const volume = parsed.range ? null : parsed.volume
    const editionType = parsed.boxset && parsed.edition.type === 'regular' ? 'boxset' : parsed.edition.type
    const book = {
      ref: `${KEY}:${p.id}${volume != null ? `:${volume}` : ''}`,
      title: name,
      volume_number: volume,
      item_type: type === 'manga' ? 'manga' : 'novel',
      edition_type: editionType,
      edition_notes: parsed.edition.notes.length ? parsed.edition.notes.join(', ') : null,
      cover_url: cover ? cover.url : null,
      synopsis,
      price: thbOf(p),
      currency: 'THB',
      isbn,
      product_url: p.permalink,
      publication_date: null,
      authors: credits.authors,
      illustrators: credits.illustrators,
      translators: credits.translators,
      bonus_items: [],
    }
    if (book.price === 0) warn(`price 0 for book ${p.id} (${name})`)
    if (parsed.range) {
      series.rangeBundles.push({ book, range: parsed.range, isBoxset: editionType === 'boxset' })
    } else {
      series.books.push(book)
    }
  }

  // Bundles of several volumes: keep as one boxset-style record (volume null) unless every
  // volume in the range is already listed separately, in which case it only repackages them.
  for (const s of seriesMap.values()) {
    for (const { book, range, isBoxset } of s.rangeBundles) {
      const singles = new Set(s.books.map((b) => b.volume_number).filter((v) => v != null))
      const covered = range && [...Array(range.to - range.from + 1)].every((_, i) => singles.has(range.from + i))
      if (covered && !isBoxset) {
        addSkip('bundle repackaging volumes already listed separately')
        continue
      }
      book.edition_type = 'boxset'
      book.volume_number = null
      book.ref = `${KEY}:${book.ref.split(':')[1]}`
      book.edition_notes = [book.edition_notes, `bundle of vols ${range.from}-${range.to}`].filter(Boolean).join(', ')
      s.books.push(book)
    }
    delete s.rangeBundles
  }

  // Attach merchandise to a series by title match; otherwise make a series for it.
  // Gift listings written in English or short form: map them to the Thai series title.
  const MERCH_ALIAS = [
    { re: /Debut/i, series: 'เดบิวต์ออร์ดาย' },
    { re: /Necromancer/i, series: 'เนโครแมนเซอร์' },
    { re: /ท่านพ่อ/, series: 'ท่านพ่อ ลูกไม่อยากแต่งงาน' },
  ]
  for (const m of merchItems) {
    const mk = normKey(m.name)
    let best = null
    let bestLen = 0
    const alias = MERCH_ALIAS.find((a) => a.re.test(m.name))
    for (const s of seriesMap.values()) {
      const sk = normKey(s.title)
      const probe = sk.slice(0, 12)
      if (alias && sk.startsWith(normKey(alias.series).slice(0, 8)) && !best) {
        best = s
        continue
      }
      if (probe.length >= 6 && mk.includes(probe) && probe.length > bestLen) {
        best = s
        bestLen = probe.length
      }
    }
    if (!best && m.conditional && !m.webNovelOrigin) {
      addSkip('merchandise of imprint not included (no matching series)')
      continue
    }
    let target = best
    if (!target) {
      const key = `other:${normKey(m.name)}`
      if (!seriesMap.has(key)) seriesMap.set(key, { title: m.name, series_type: 'other', genres: new Set(), books: [], merchandise: [] })
      target = seriesMap.get(key)
    }
    for (const g of m.brandNames) target.genres.add(`Imprint: ${g}`)
    target.merchandise.push({
      ref: `${KEY}:${m.id}`,
      title: m.name,
      merch_type: m.type,
      description: null,
      image_url: m.image,
      price: m.price,
      currency: 'THB',
      product_url: m.url,
    })
  }
  if (placeholderCount) warn(`${placeholderCount} pre-order gift listings show a placeholder price of 9,999 THB on the shop; stored with price 0`)

  // Same work as manga and as novel: give the novel title the " (นิยาย)" suffix.
  const byBase = new Map()
  for (const s of seriesMap.values()) {
    const base = normKey(s.title)
    if (!byBase.has(base)) byBase.set(base, [])
    byBase.get(base).push(s)
  }
  for (const group of byBase.values()) {
    const types = new Set(group.map((s) => s.series_type))
    if (types.has('manga') && types.has('novel')) {
      for (const s of group) if (s.series_type === 'novel') s.title = `${s.title} (นิยาย)`
    }
  }

  // Finalise series records.
  const series = []
  for (const s of seriesMap.values()) {
    if (!s.books.length && !s.merchandise.length) continue
    const base = s.title.replace(/\s*\(นิยาย\)$/, '')
    series.push({
      ref: `${KEY}:series:${hashId(`${s.series_type}:${normKey(base)}`)}`,
      title: s.title.replace(/\s{2,}/g, ' ').trim(),
      original_title: null,
      series_type: s.series_type === 'other' ? 'other' : s.series_type === 'manga' ? 'manga' : 'novel',
      genres: [...s.genres],
      books: s.books,
      merchandise: s.merchandise,
    })
  }

  // Refs must be unique across the file.
  const refSeen = new Set()
  for (const s of series) {
    for (const b of s.books) {
      if (refSeen.has(b.ref)) {
        b.ref = `${b.ref}:${b.edition_type}`
      }
      refSeen.add(b.ref)
    }
  }

  // Same volume + same edition listed twice (kept both, reported).
  const dupes = []
  for (const s of series) {
    const seen = new Set()
    for (const b of s.books) {
      if (b.volume_number == null) continue
      const k = `${b.volume_number}|${b.edition_type}|${b.edition_notes ?? ''}`
      if (seen.has(k)) dupes.push(`${s.title} vol ${b.volume_number} (${b.edition_type})`)
      seen.add(k)
    }
  }
  if (dupes.length) warn(`same volume listed twice with the same edition (both kept): ${dupes.slice(0, 15).join('; ')}${dupes.length > 15 ? ` ... (${dupes.length} total)` : ''}`)

  // Sample a few covers to confirm the pixel size the srcset advertises (header bytes only).
  const booksAll = series.flatMap((s) => s.books)
  const coverSample = []
  const step = Math.max(1, Math.floor(booksAll.length / 5))
  for (let i = 0; i < booksAll.length && coverSample.length < 5; i += step) {
    if (booksAll[i].cover_url) coverSample.push(booksAll[i].cover_url)
  }
  const sampledWidths = []
  for (const url of coverSample) {
    const buf = await getBinary(url)
    const w = buf ? imageWidth(buf) : null
    sampledWidths.push(w)
    if (w && w < 300) warn(`cover sample under 300 px: ${url} (${w}px)`)
  }
  if (sampledWidths.length) {
    warn(`cover header check (${sampledWidths.length} sampled, pixel width of the largest srcset file): ${sampledWidths.map((w) => (w ? `${w}px` : 'unreadable')).join(', ')}. Shop covers are flat scans padded into a square; sizes vary, so reviewers should spot-check the low ones`)
  }

  const noIsbn = booksAll.filter((b) => !b.isbn).length
  if (noIsbn) warn(`no ISBN on the product pages (${noIsbn} of ${booksAll.length} books have isbn null); the shop SKU is internal and is not used`)
  const noDate = booksAll.filter((b) => !b.publication_date).length
  if (noDate) warn(`shop product data has no publication date (${noDate} of ${booksAll.length} books have null)`)
  const summary = {
    series: series.length,
    books: booksAll.length,
    merchandise: series.reduce((n, s) => n + s.merchandise.length, 0),
    with_isbn: booksAll.filter((b) => b.isbn).length,
    with_synopsis: booksAll.filter((b) => b.synopsis).length,
    skipped,
  }
  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: SHOP,
    generated_at: new Date().toISOString(),
    summary,
    warnings,
    series,
  }
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify(summary, null, 2))
  console.log(`warnings: ${warnings.length}`)
  console.log(`wrote ${OUT_FILE} in ${Math.round((Date.now() - started) / 1000)} s`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
