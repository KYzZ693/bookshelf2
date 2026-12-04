#!/usr/bin/env node
// Vibulkij Publishing (https://www.vibulkijshop.com), an LnwShop store like the Animag shop.
//
// Reads the shop sitemaps (one per category; the category gives the series grouping), then every
// product page once (JSON-LD Product, attribute table, description) and writes scripts/data/vibulkij.json.
// The database is never touched; a later step imports the JSON.
//
//   node scripts/scrapers/vibulkij.mjs             full run: cache first, network for what is missing or changed
//   node scripts/scrapers/vibulkij.mjs --offline   rebuild the JSON from scripts/.cache/vibulkij only (no network)
//   node scripts/scrapers/vibulkij.mjs --probe-images
//                                                 cache only for pages, but measure cover images not yet measured
//                                                 (or measured unknown) over the network, 1 request per delay
//   node scripts/scrapers/vibulkij.mjs --max 40    only the first 40 products (quick test)
//   --delay 1000   ms between requests (a larger robots.txt Crawl-delay wins)
//   --full         re-read every product page, not only those whose sitemap lastmod changed

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const KEY = 'vibulkij'
const PUBLISHER = 'Vibulkij'
const SITE = 'https://www.vibulkijshop.com'
const UA = 'BookShelfImporter/1.0 (catalog sync)'
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = path.join(SCRIPTS, '.cache', KEY)
const OUT = path.join(SCRIPTS, 'data', `${KEY}.json`)
const LOW_RES = 300

// ---------------------------------------------------------------------------
// Options, cache, politeness
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const o = { offline: false, probeImages: false, max: Infinity, delay: 1000, full: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--offline') o.offline = true
    else if (a === '--probe-images') o.probeImages = true
    else if (a === '--max') o.max = Number(argv[++i])
    else if (a === '--delay') o.delay = Number(argv[++i])
    else if (a === '--full') o.full = true
    else throw new Error(`unknown argument ${a}`)
  }
  return o
}
const opts = parseArgs(process.argv.slice(2))
// Pages and sitemaps come from the cache whenever no crawl is wanted.
const noCrawl = opts.offline || opts.probeImages

const warnings = []
const warn = (m) => warnings.push(m)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex')
const shortHash = (s) => sha1(s).slice(0, 12)
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
const norm = (s) => squash(s).toLowerCase().replace(/[\s\-_.:!?'"“”‘’()（）[\]【】~～·•|/,]/g, '')
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

fs.mkdirSync(path.join(CACHE, 'http'), { recursive: true })
const INDEX_FILE = path.join(CACHE, 'index.json')
const IMAGES_FILE = path.join(CACHE, 'images.json')
const index = readJson(INDEX_FILE, {}) // url -> { status: 'ok' | 404, lastmod, at }
const imageDims = readJson(IMAGES_FILE, {}) // image url -> { w, h }; { w: 0 } = size not found
const bodyFile = (url) => path.join(CACHE, 'http', `${sha1(url)}.txt`)
const writeIndex = () => {
  fs.writeFileSync(INDEX_FILE, JSON.stringify(index))
  fs.writeFileSync(IMAGES_FILE, JSON.stringify(imageDims))
}
process.on('exit', writeIndex)
process.on('SIGINT', () => process.exit(130))

let robotsDelay = 0
let disallow = []
let lastRequest = 0
let networkCount = 0
let saves = 0
const gap = () => Math.max(opts.delay, robotsDelay)

async function pause() {
  const wait = lastRequest + gap() - Date.now()
  if (wait > 0) await sleep(wait)
  lastRequest = Date.now()
}

/** One request with up to two retries (2 s, then 4 s backoff). { res } | { status: 404 } | null. */
async function request(url, headers = {}) {
  for (let attempt = 0; ; attempt++) {
    await pause()
    networkCount++
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, ...headers } })
      if (res.status === 404 || res.status === 410) {
        await res.body?.cancel().catch(() => {})
        return { status: 404 }
      }
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
      return { res }
    } catch (e) {
      if (attempt >= 2) {
        warn(`failed after 3 tries, not read: ${url} (${e.message})`)
        return null
      }
      await sleep(2000 * 2 ** attempt)
    }
  }
}

async function loadRobots() {
  const res = await request(`${SITE}/robots.txt`)
  if (!res?.res) return
  const txt = await res.res.text()
  let applies = false
  let lastWasAgent = false
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const m = line.match(/^([\w-]+)\s*:\s*(.*)$/)
    if (!m) continue
    const key = m[1].toLowerCase()
    const v = m[2].trim()
    if (key === 'user-agent') {
      if (!lastWasAgent) applies = false
      if (v === '*') applies = true
      lastWasAgent = true
      continue
    }
    lastWasAgent = false
    if (!applies) continue
    if (key === 'disallow' && v) disallow.push(v)
    if (key === 'crawl-delay' && Number(v) > 0) robotsDelay = Math.max(robotsDelay, Number(v) * 1000)
  }
  console.log(`robots.txt: disallow ${disallow.join(', ') || '(none)'}; crawl delay ${robotsDelay / 1000} s`)
}

const isDisallowed = (url) => disallow.some((d) => new URL(url).pathname.startsWith(d))

/** Text of a URL. Cached copies are used unless `fresh` asks for a new read; no-crawl modes never read the network. */
async function getText(url, { fresh = false, lastmod = null } = {}) {
  const entry = index[url]
  const file = bodyFile(url)
  const have = entry?.status === 'ok' && fs.existsSync(file)
  const useCache = noCrawl || !fresh
  if (have && useCache) return fs.readFileSync(file, 'utf8')
  if (entry?.status === 404 && useCache) return null
  if (noCrawl) return null
  if (isDisallowed(url)) {
    warn(`not fetched, robots.txt disallows it: ${url}`)
    return null
  }
  const r = await request(url)
  if (!r) return have ? fs.readFileSync(file, 'utf8') : null
  if (r.status === 404) {
    index[url] = { status: 404, at: new Date().toISOString() }
    return null
  }
  const text = await r.res.text()
  fs.writeFileSync(file, text)
  index[url] = { status: 'ok', lastmod, at: new Date().toISOString() }
  if (++saves % 10 === 0) writeIndex()
  return text
}

const readCached = (url) => {
  const entry = index[url]
  return entry?.status === 'ok' && fs.existsSync(bodyFile(url)) ? fs.readFileSync(bodyFile(url), 'utf8') : null
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', bull: '•', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' }
export function decode(s) {
  return String(s ?? '').replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (all, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : all
    }
    return NAMED[e.toLowerCase()] ?? all
  })
}
export function htmlToText(html) {
  return decode(
    String(html ?? '')
      .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|h[1-6]|tr|table)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
}
const money = (v) => {
  const m = String(v ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/)
  const n = m ? Number(m[0]) : NaN
  return Number.isFinite(n) && n > 0 ? n : null
}

/** ISBN-13 check digit over the first 12 digits. */
const checkDigit13 = (d12) => {
  let s = 0
  for (let i = 0; i < 12; i++) s += Number(d12[i]) * (i % 2 ? 3 : 1)
  return (10 - (s % 10)) % 10
}
export const isbn13Valid = (d) => /^97[89]\d{10}$/.test(d) && checkDigit13(d) === Number(d[12])
/** ISBN-10 check character of the nine digits `body9` (may be "X"). */
const isbn10Check = (body9) => {
  let s = 0
  for (let i = 0; i < 9; i++) s += Number(body9[i]) * (10 - i)
  const c = (11 - (s % 11)) % 11
  return c === 10 ? 'X' : String(c)
}
/**
 * A 13-digit ISBN as printed -> a valid ISBN-13 or null.
 *  - 979616... whose 978616... form has a valid check digit -> the 978 form (shop typo).
 *  - 978974... whose last digit is the ISBN-10 check digit of digits 4-12 (old ISBN-10 check digit kept):
 *    the ISBN-13 check digit is recomputed.
 */
export function repairIsbn13(d) {
  if (!d) return null
  if (/^979616\d{7}$/.test(d) && isbn13Valid('978' + d.slice(3))) return '978' + d.slice(3)
  if (isbn13Valid(d)) return d
  if (/^978974\d{7}$/.test(d) && d[12] === isbn10Check(d.slice(3, 12))) {
    const body = '978' + d.slice(3, 12)
    return body + checkDigit13(body)
  }
  return null
}

/** 13 digits starting 978/979 after "ISBN", digits only; null otherwise. The barcode row is not an ISBN. */
export function isbnFrom(text) {
  for (const m of String(text ?? '').matchAll(/ISBN[^0-9\n]{0,12}((?:[0-9][\s-]?){12}[0-9])/gi)) {
    const d = m[1].replace(/\D/g, '')
    if (/^97[89]\d{10}$/.test(d)) return d
  }
  return null
}

const TH_MONTH = {
  'ม.ค.': 1, 'ก.พ.': 2, 'มี.ค.': 3, 'เม.ย.': 4, 'พ.ค.': 5, 'มิ.ย.': 6, 'ก.ค.': 7, 'ส.ค.': 8, 'ก.ย.': 9, 'ต.ค.': 10, 'พ.ย.': 11, 'ธ.ค.': 12,
  มกราคม: 1, กุมภาพันธ์: 2, มีนาคม: 3, เมษายน: 4, พฤษภาคม: 5, มิถุนายน: 6, กรกฎาคม: 7, สิงหาคม: 8, กันยายน: 9, ตุลาคม: 10, พฤศจิกายน: 11, ธันวาคม: 12,
}
/** "17 มิ.ย. 2569" -> "2026-06-17"; month only -> first of month; Buddhist year minus 543. */
export function isoDate(s) {
  const text = squash(s)
  let m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (m) return ymd(Number(m[3]), Number(m[2]), Number(m[1]))
  m = text.match(/(?:(\d{1,2})\s+)?(ม\.ค\.|ก\.พ\.|มี\.ค\.|เม\.ย\.|พ\.ค\.|มิ\.ย\.|ก\.ค\.|ส\.ค\.|ก\.ย\.|ต\.ค\.|พ\.ย\.|ธ\.ค\.|มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม)\s*(\d{4})/)
  if (!m) return null
  return ymd(Number(m[3]), TH_MONTH[m[2]], m[1] ? Number(m[1]) : 1)
}
function ymd(y, mo, d) {
  if (y > 2400) y -= 543
  if (!mo || y < 1900 || y > 2100 || !d || d > 31) return null
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

const ROLE = /^(?:เรื่อง|ภาพ|แปล|ผู้แต่ง|ผู้เขียน|ผู้วาด|ผู้แปล|บทประพันธ์|ต้นฉบับ|วาดโดย|แปลโดย|ภาพโดย)\s*/
/** "โจจิ โมริคาว่า / ..." -> names, role words and placeholders dropped. */
export function credits(v) {
  if (!v) return []
  const names = String(v)
    .replace(/\s*[(（][^)）]*[)）]/g, '')
    .split(/\s*[/,、&]\s*|\s+และ\s+/)
  return [
    ...new Set(
      names
        .map((n) => squash(n).replace(ROLE, '').replace(/^[-–:：]+\s*/, '').trim())
        .filter((n) => n && !/^(?:-+|N\/?A|ไม่ระบุ|บรรณาธิการ.*|ทีมงาน.*)$/i.test(n))
    ),
  ]
}

// ---------------------------------------------------------------------------
// Sitemaps
// ---------------------------------------------------------------------------
function locsOf(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>(?:\s*<lastmod>\s*([^<]+?)\s*<\/lastmod>)?/g)].map((m) => ({ loc: decode(m[1]), lastmod: m[2] ?? null }))
}
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

async function discover() {
  const indexXml = await getText(`${SITE}/sitemap.xml`, { fresh: true })
  if (!indexXml) throw new Error('sitemap.xml could not be read')
  const entries = locsOf(indexXml).filter((e) => /sitemap\.xml$/.test(e.loc))
  const products = new Map() // id -> { id, url, lastmod, cats: [category ids in sitemap order] }
  const catNames = new Map() // category id -> slug (the shop's category name)
  for (const s of entries) {
    const fresh = (index[s.loc]?.lastmod ?? null) !== s.lastmod
    const xml = await getText(s.loc, { fresh, lastmod: s.lastmod })
    if (!xml) continue
    const cat = s.loc.match(/\/category\/(\d+)\/sitemap\.xml$/)
    const cid = cat ? Number(cat[1]) : null
    for (const e of locsOf(xml)) {
      const n = e.loc.match(/\/category\/(\d+)\/([^/?#]+)/)
      if (n) catNames.set(Number(n[1]), safeDecode(n[2]))
      const p = e.loc.match(/\/product\/(\d+)/)
      if (!p) continue
      const id = Number(p[1])
      const rec = products.get(id) ?? { id, url: e.loc, lastmod: e.lastmod, cats: [] }
      if (cid != null && !rec.cats.includes(cid)) rec.cats.push(cid)
      if (e.lastmod && (!rec.lastmod || e.lastmod > rec.lastmod)) rec.lastmod = e.lastmod
      products.set(id, rec)
    }
  }
  console.log(`sitemaps: ${entries.length} read, ${products.size} products, ${catNames.size} category names`)
  return { products, catNames }
}

// ---------------------------------------------------------------------------
// Product page
// ---------------------------------------------------------------------------
function attrRows(html) {
  const rows = {}
  for (const m of html.matchAll(/<tr[^>]*>\s*<td[^>]*class="headTD"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class="bodyTD[^"]*"[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/g)) {
    const k = squash(htmlToText(m[1]))
    if (k && !(k in rows)) rows[k] = squash(htmlToText(m[2]))
  }
  return rows
}
const rowFind = (rows, re) => {
  const k = Object.keys(rows).find((x) => re.test(x))
  return k ? rows[k] : null
}
const HEAD_LINE = /^(?:ISBN|ชื่อเรื่อง|สร้างสรรค์โดย|เขียนโดย|พิมพ์และจัดจำหน่ายโดย|จัดพิมพ์โดย|สำนักพิมพ์|แนวเรื่อง|หนังสือขนาด|วันที่วางจำหน่าย|ขนาด)/

/** The description block: bullet lines (title, credits, publisher, genre, ISBN) and the synopsis after "เรื่องย่อ". */
export function parseDescription(html) {
  const start = html.indexOf('<div id="detail"')
  const empty = { lines: [], text: '', synopsis: null, bonus: [], publisher: null, authors: null, illustrators: null, translators: null, genre: null }
  if (start < 0) return empty
  let end = html.indexOf('<div id="howto"', start)
  if (end < 0) end = start + 60000
  const text = htmlToText(html.slice(start, end))
  const lines = text
    .split('\n')
    .map((l) => squash(l).replace(/^[•·●▪\-–\s]+/, ''))
    .filter((l) => l && !/^รายละเอียดสินค้า$/.test(l))
  const syn = lines.findIndex((l) => /^[◆◇■□▪]?\s*เรื่องย่อ/.test(l))
  const head = syn >= 0 ? lines.slice(0, syn) : lines
  const body = syn >= 0 ? lines.slice(syn + 1) : []
  const synopsis = body
    .filter((l) => !HEAD_LINE.test(l) && !/^[◆◇■□▪:：]*$/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const field = (re) => {
    for (const l of head) {
      const m = l.match(re)
      if (m) return m[1]
    }
    return null
  }
  const bonus = head
    .filter((l) => /แถม|พรีเมียม|premium/i.test(l) && !HEAD_LINE.test(l) && !/[:：]$/.test(l) && l.length < 200)
    .slice(0, 30)
  return {
    lines: head,
    text,
    synopsis: synopsis ? synopsis.slice(0, 20000) : null,
    bonus,
    publisher: field(/^(?:พิมพ์และจัดจำหน่ายโดย|จัดพิมพ์โดย|สำนักพิมพ์|พิมพ์โดย)\s*[-–:：]?\s*(.*)$/),
    authors: field(/^(?:สร้างสรรค์โดย|เขียนโดย|เรื่องโดย|ผู้เขียน|ผู้แต่ง)\s*[-–:：]?\s*(.+)$/),
    illustrators: field(/^(?:วาดโดย|ภาพโดย|ผู้วาด|ผู้วาดภาพ|ภาพประกอบโดย)\s*[-–:：]?\s*(.+)$/),
    translators: field(/^(?:แปลโดย|ผู้แปล)\s*[-–:：]?\s*(.+)$/),
    genre: field(/^แนวเรื่อง\s*[-–:：]?\s*(.+)$/),
  }
}

/** Raw HTML of one product page -> the fields the catalog needs. */
export function parseProduct(html) {
  const ld = []
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      for (const o of [].concat(JSON.parse(m[1]))) if (o && o['@type'] === 'Product') ld.push(o)
    } catch {
      /* ignore malformed JSON-LD */
    }
  }
  const p = ld[0] ?? {}
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]
  const name = squash(decode(p.name ?? (h1 ? htmlToText(h1) : '')))
  const at = html.indexOf('<tr class="categoryTR">')
  const rows = attrRows(at >= 0 ? html.slice(at, at + 12000) : html)
  const cat = html.match(/<tr class="categoryTR">[\s\S]*?href="[^"]*\/category\/(\d+)\/[^"]*"[^>]*title="([^"]*)"/)
  const images = [
    ...new Set(
      [].concat(p.image ?? []).filter((u) => typeof u === 'string' && /^https?:\/\//.test(u)).map((u) => u.replace(/\/_\/di\/_resize\/\d+\/\d+\//, '/_/di/_raw/'))
    ),
  ]
  const d = parseDescription(html)
  return {
    name,
    images,
    price: money(rows['ราคาปกติ']) ?? money(p.offers?.price),
    isbn: repairIsbn13(isbnFrom(d.text)),
    publisher: d.publisher,
    synopsis: d.synopsis,
    bonus: d.bonus,
    authors: credits(rowFind(rows, /ผู้แต่ง|ผู้เขียน|นักเขียน/) || d.authors),
    illustrators: credits(rowFind(rows, /ผู้วาด|นักวาด|ภาพประกอบ/) || d.illustrators),
    translators: credits(rowFind(rows, /ผู้แปล|นักแปล/) || d.translators),
    genres: credits(rowFind(rows, /แนวเรื่อง|หมวดเรื่อง/) || d.genre),
    description: d.lines.filter((l) => !HEAD_LINE.test(l)).join('\n').slice(0, 5000) || null,
    pageCat: cat ? Number(cat[1]) : null,
    catTitle: cat ? decode(cat[2]) : null,
  }
}

// ---------------------------------------------------------------------------
// Titles, editions, volumes
// ---------------------------------------------------------------------------
const TAG_WORDS = /pre[\s-]?order|พรีออเดอร์|พรีออร์เดอร์|ขายดี|ลดราคา|ลด\s*\d+\s*%|โปรโมชั่น|สินค้าใหม่|มือหนึ่ง|ราคาพิเศษ|จัดชุด|แพ็คเริ่มต้น|ล็อต|ของแถม|จบแล้ว|เล่มจบ|จบ|ครบชุด/i
const cleanEnds = (s) =>
  squash(
    s
      .replace(/[\[(（【]\s*[\])）】]/g, ' ')
      .replace(/\s*[-–|:/,~+]+\s*$/, '')
      .replace(/^\s*[-–|:/,~]+\s*/, '')
  )

/** Shop tags out of the product title; the title keeps its volume and edition words. */
export function cleanTitle(raw) {
  let t = squash(decode(raw))
  t = t.replace(/[\[(（【]([^\])）】]{1,60})[\])）】]/g, (all, inner) => (TAG_WORDS.test(inner) ? ' ' : all))
  t = t.replace(/\bpre[\s-]?order\b|พรีออเดอร์|พรีออร์เดอร์/gi, ' ')
  t = t.replace(/(?:สำนักพิมพ์\s*)?วิบูลย์กิจ|\bVibulkij\b/gi, ' ')
  return cleanEnds(squash(t))
}

const EDITION_G =
  /(?:ฉบับ\s*)?(?:Limited(?:\s+Edition)?|ลิมิเต็ด(?:\s*อิดิชั่น|\s*อิดิชัน)?|ลิมิต|Special(?:\s+Edition)?|ฉบับพิเศษ|BOX\s?SET|Boxset|บ็อกซ์\s?เซ็ต|บ็อกซ์เซ็ต|ชุดกล่อง|Exclusive(?:\s+Edition)?|Collector'?s?\s*Edition|Deluxe(?:\s+Edition)?)/gi

export function editionOf(t) {
  const notes = [...new Set([...t.matchAll(EDITION_G)].map((m) => squash(m[0])))]
  let edition = 'regular'
  if (/BOX\s?SET|Boxset|บ็อกซ์|ชุดกล่อง/i.test(t)) edition = 'boxset'
  else if (/Limited|ลิมิเต็ด|ลิมิต/i.test(t)) edition = 'limited'
  else if (/Exclusive/i.test(t)) edition = 'exclusive'
  else if (/Special|ฉบับพิเศษ|Deluxe|Collector/i.test(t)) edition = 'special'
  return { edition, notes }
}

/**
 * Parenthesised shop tags, meaning wherever they sit in the title:
 *   (กระดาษถนอมสายตา), (กระดาษ Green Read), (หนังสือชุด กระดาษ...)  -> note
 *   (สินค้ามีจำนวนจำกัด)                                              -> note
 *   (สินค้าลด30 % ..., สินค้าไม่มีโปสการ์ด)                            -> dropped
 *   (จัดทำใหม่), (เปิดแบบญี่ปุ่น)                                      -> note
 *   (แถมโปสการ์ด), (มีโปสการ์ด), (ฟรี Boxset ...)                      -> bonus
 */
function tagOf(inner) {
  const i = squash(inner)
  if (/^(?:หนังสือ\s*)?(?:ชุด\s*)?กระดาษ/.test(i)) return { note: i.replace(/^หนังสือ\s*/, '').replace(/^ชุด\s*/, '') }
  if (/^สินค้า/.test(i)) return /มีจำนวนจำกัด/.test(i) ? { note: 'สินค้ามีจำนวนจำกัด' } : { drop: true }
  if (/^(?:จัดทำใหม่|เปิดแบบญี่ปุ่น)$/.test(i)) return { note: i }
  if (/^(?:แถม|มีโปส|มี\s+โปส|ฟรี)/.test(i)) return { bonus: i.replace(/^(?:แถม|มี|ฟรี)\s*/, '') }
  return null
}

/** Bare tails (no brackets) that are removed from the title wherever they start, in this order. */
const BARE_TAILS = [
  // shipping note: "** ของแถมโปสเตอร์ จัดส่งในรูปแบบพับ..." (the premium named inside is kept)
  [/\s*\*\*[^]*$/, null],
  // "... Special Edition สิทธิได้รับ [a, b, c]": the Special Edition word stays in the title, the list becomes bonus items
  [/\s*\+\s*Special\s*Edition([^[]*)(?:\[([^\]]*)\]?)?[^]*$/i, 'SPECIAL'],
  // "+ ชุดโปสการ์ด 7 ใบ", "+ แฟ้มสะสม3ชิ้น", "+ Booklet ...", "+ Boxset"
  [/\s*\+\s*((?:ชุด\s*)?(?:โปส|การ์ด|แฟ้ม|Booklet|Boxset|BOXSET|สติ๊กเกอร์|ที่คั่น|พวงกุญแจ|อะคริลิค)[^]*)$/i, 'PLUS'],
  [/\s*สินค้ามีจำนวนจำกัด[^]*$/, null],
  [/\s*(?:ของ)?แถมโปสเตอร์[^]*$/, null],
  [/\s*เปิดพรีออเดอร์[^]*$/, null],
  [/\s*กระดาษถนอมสายตา\s*$/, 'PAPER'],
  [/(?<!เดียว|ภาค)\s*จบ\s*$/, null],
]

/** Text removed from a title that still carries a note or a premium (kept for edition_notes / bonus_items). */
function harvest(text, st) {
  if (/สินค้ามีจำนวนจำกัด/.test(text)) st.notes.push('สินค้ามีจำนวนจำกัด')
  const b = text.match(/แถม(โปสเตอร์[^\s(*]*)/)
  if (b) st.bonus.push(b[1])
}

/** Shop tags peeled off a cleaned title -> { core, notes, bonus }. The core keeps the volume number. */
export function peelTags(t) {
  const st = { notes: [], bonus: [] }
  let s = t
  for (let guard = 0; guard < 20; guard++) {
    const before = s
    s = s.replace(/\s*[(（]([^()（）]{1,120})[)）]/g, (all, inner) => {
      const tag = tagOf(inner)
      if (!tag) return all
      if (tag.note) st.notes.push(tag.note)
      if (tag.bonus) st.bonus.push(squash(tag.bonus))
      return ' '
    })
    for (const [re, kind] of BARE_TAILS) {
      const m = s.match(re)
      if (!m) continue
      const cut = m[0]
      harvest(cut, st)
      if (kind === 'SPECIAL') {
        const items = (m[2] ?? '')
          .split(',')
          .map((x) => squash(x.replace(/^\s*\d+\s*[.)]?\s*/, '')))
          .filter(Boolean)
        st.bonus.push(...items)
        s = s.slice(0, m.index) + ' Special Edition '
      } else if (kind === 'PLUS') {
        st.bonus.push(squash(m[1]))
        s = s.slice(0, m.index) + ' '
      } else if (kind === 'PAPER') {
        st.notes.push('กระดาษถนอมสายตา')
        s = s.slice(0, m.index) + ' '
      } else {
        s = s.slice(0, m.index) + ' '
      }
    }
    s = squash(s)
    if (s === before) break
  }
  return {
    core: cleanEnds(s),
    notes: [...new Set(st.notes)],
    bonus: [...new Set(st.bonus.map(squash).filter(Boolean))],
  }
}

/** "ก้าวแรกสู่สังเวียน 144" -> { series: "ก้าวแรกสู่สังเวียน", volume: 144 }. Ranges -> { multi: "1-3" }. */
export function splitVolume(t) {
  let m = t.match(/(?:เล่ม(?:ที่)?\s*)(\d{1,3})\s*[-–~]\s*(\d{1,3})(?!\d)/) || t.match(/(?:^|\s)(\d{1,3})\s*[-–~]\s*(\d{1,3})\s*$/)
  if (m) return { series: cleanEnds(t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)), volume: null, multi: `${m[1]}-${m[2]}` }
  m = t.match(/(?:เล่ม(?:ที่)?|ล่ม)\s*(\d{1,3}(?:\.\d)?)\+*(?!\d)/) || t.match(/(?:^|\s)(\d{1,3}(?:\.\d)?)\+*\s*$/)
  if (m) {
    const volume = Number(m[1])
    return { series: cleanEnds(t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)), volume, multi: null }
  }
  return { series: cleanEnds(t), volume: null, multi: null }
}

/** Kindaichi-style novels: "คินดะอิจิกับคดีฆาตกรรม นิยาย 4 เกาะลูกไฟ" -> series "... (นิยาย)", volume 4. */
export function novelSplit(t) {
  const m = t.match(/^(.*?)\s*นิยาย\s*(\d{1,3})(?:\s*[-–~]\s*(\d{1,3}))?(?!\d)/)
  if (!m || !squash(m[1])) return null
  const series = `${squash(m[1])} (นิยาย)`
  if (m[3]) return { series, volume: null, multi: `${m[2]}-${m[3]}` }
  return { series, volume: Number(m[2]), multi: null }
}

export function stripEdition(t) {
  return cleanEnds(squash(t.replace(EDITION_G, ' ')))
}

export function itemTypeOf(name) {
  if (/อาร์ต\s*บุ๊ค|อาร์ท\s*บุ๊ค|art\s*book|artbook|art\s*works?|artworks?/i.test(name)) return 'artbook'
  if (/คินดะอิจิ|kindaichi/i.test(name) && /นิยาย|NOVEL/i.test(name)) return 'novel'
  if (/นิยาย|NOVEL|ไลท์โนเวล|light\s*novel/i.test(name)) return 'light_novel'
  return 'manga'
}

const MERCH_TYPES = [
  ['acrylic_stand', /อะคริลิก|อะคริลิค|acrylic|แสตนด์|แสตน|\bstand\b/i],
  ['poster', /โปสเตอร์|poster/i],
  ['keychain', /พวงกุญแจ|keychain|key ?ring/i],
  ['figure', /ฟิกเกอร์|figure|figma|nendoroid|โมเดล/i],
  ['postcard', /โปสการ์ด|โปสต์การ์ด|postcard/i],
  ['bookmark', /ที่คั่นหนังสือ|ที่คั่น|บุ๊กมาร์ค|bookmark/i],
  ['tapestry', /ผ้าแขวน|tapestry|ทาเปสทรี|ทาเปสตรี/i],
  ['art_print', /art\s*print|อาร์ต\s*พริ้นท์|อาร์ตพริ้นท์|อาร์ตปริ้น|ภาพพิมพ์/i],
  ['art_collection', /art\s*collection|อาร์ตคอลเลกชัน|อาร์ตคอลเล็คชั่น/i],
  ['collectible', /เข็มกลัด|badge|แบดจ์|การ์ดสะสม|ของสะสม|collectible/i],
  ['character_goods', /กระเป๋า|เสื้อ|ผ้าเช็ด|หมอน|แก้ว|ตุ๊กตา|พัด|ร่ม|ผ้าห่ม|ปลอกหมอน/i],
  ['other', /คลีอาร์ไฟล์|clear\s*file|สติกเกอร์|sticker|แฟ้ม|การ์ด|card/i],
]
export function merchTypeOf(name) {
  for (const [type, re] of MERCH_TYPES) if (re.test(name)) return type
  return null
}

const SKIP_RULES = [
  [/sale\s*stamp/i, 'SALE STAMP clearance listing'],
  [/combo\s*set/i, 'combo deal (discount pair of listed volumes)'],
  [/ค่าจัดส่ง|ค่าส่ง|ค่าบริการ|ค่าธรรมเนียม|ห่อของขวัญ|ห่อปก|ห่อกระดาษ|ของขวัญ|gift|wrapping|shipping/i, 'gift, shipping or wrapping service'],
  [/กล่องเปล่า|เฉพาะกล่อง|empty box/i, 'empty box'],
  [/\bCD\b|ซีดี|Blu-?ray|บลูเรย์|\bDVD\b|กันพลา|Gunpla|นิตยสาร|magazine/i, 'non-book goods (CD, Blu-ray, Gunpla, magazine)'],
]
const KIDS = /นิทาน|ระบายสี|สำหรับเด็ก|เด็กเล็ก|kids/i
const STATIONERY = /ปากกา|ดินสอ|สมุด|โน้ต|notebook|กระดาษ|ปฏิทิน|ซองจดหมาย|เทป|กระเป๋าดินสอ|กล่องดินสอ/i
const BOOK_WORDS = /นิยาย|NOVEL|การ์ตูน|มังงะ|manga|อาร์ต\s*บุ๊ค|artbook/i
const GOODS_WORD = /โปส|การ์ด|ที่คั่น|แฟ้ม|Booklet|Box|สติ๊กเกอร์|อะคริลิค|เข็มกลัด|พวงกุญแจ/i
/** Description-derived bonus lines are kept only when they name goods and are short. */
const goodsBonus = (x) => x.length <= 60 && GOODS_WORD.test(x)

/** A product -> { skip } | { kind: 'book' | 'goods', ... }. */
function classify(rec) {
  const name = rec.name
  if (!name) return { skip: 'product page without a title' }
  for (const [re, why] of SKIP_RULES) if (re.test(name)) return { skip: why }
  if (rec.publisher && !/วิบูลย์|vibulkij/i.test(rec.publisher)) return { skip: "other publisher's product" }

  const title0 = cleanTitle(name)
  const tail = peelTags(title0)
  const core = tail.core
  const { edition, notes } = editionOf(core)
  const v = novelSplit(core) ?? splitVolume(stripEdition(core))
  const merch = merchTypeOf(name)
  const credit = rec.authors.length > 0 || rec.illustrators.length > 0
  const isBook = v.volume != null || v.multi != null || BOOK_WORDS.test(name) || Boolean(rec.isbn) || (credit && !merch)
  if (!isBook && KIDS.test(name)) return { skip: 'kids book' }
  if (isBook) {
    return {
      kind: 'book',
      rec,
      title: core,
      seriesName: v.series,
      volume: v.volume,
      multi: v.multi,
      edition,
      notes: [...notes, ...tail.notes],
      bonus: tail.bonus,
      itemType: itemTypeOf(name),
      norm: norm(v.series || core),
    }
  }
  return { kind: 'goods', rec, title: title0, merch_type: merch ?? 'other', stationery: !merch && STATIONERY.test(name), norm: norm(title0) }
}

// ---------------------------------------------------------------------------
// Covers
// ---------------------------------------------------------------------------
/** Merchandise photo: the second image when there are 2+ (image 0 is the promotional poster). */
const photoOf = (images) => (images.length >= 2 ? images[1] : images[0] ?? null)

export function imageSize(buf) {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const f = buf.toString('ascii', 12, 16)
    if (f === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff }
    if (f === 'VP8L') {
      const b = buf.subarray(21, 25)
      return { w: 1 + (((b[1] & 0x3f) << 8) | b[0]), h: 1 + (((b[3] & 0x0f) << 10) | (b[2] << 2) | ((b[1] & 0xc0) >> 6)) }
    }
    if (f === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) }
    return null
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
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
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) i += 2
      else i += 2 + buf.readUInt16BE(i + 2)
    }
  }
  return null
}

/** Size of an image: reads until the size header is found (JPEGs can carry hundreds of KB of metadata first), at most 4 MB. */
async function probe(url) {
  const r = await request(url)
  if (!r?.res) return null
  const reader = r.res.body.getReader()
  const chunks = []
  let len = 0
  let size = null
  while (len < 4 * 1024 * 1024) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(Buffer.from(value))
    len += value.length
    size = imageSize(Buffer.concat(chunks))
    if (size) break
  }
  await reader.cancel().catch(() => {})
  return size
}

let probed = 0
/** Measures one cover image and stores it; { w: 0, h: 0 } when the size cannot be read. */
async function measure(url) {
  let size = null
  try {
    size = await probe(url)
  } catch {
    size = null
  }
  imageDims[url] = size ?? { w: 0, h: 0 }
  if (++probed % 50 === 0) {
    writeIndex()
    console.log(`  measured ${probed} cover images`)
  }
  return imageDims[url]
}

/** A flat front cover: portrait (1.15 < h/w < 1.6, the spine strip keeps it near 1.3), at least LOW_RES wide. */
const coverFits = (d) => Boolean(d && d.w >= LOW_RES && d.h / d.w > 1.15 && d.h / d.w < 1.6)

/**
 * Cover of a book: candidates are image 1, then 0, 2, 3 (image 1 is the front on most products). 1:1 images are
 * 3D mock-ups and are rejected by the ratio; wrap-around jackets are landscape. Nothing fits -> null.
 * Sizes come from the image cache; a missing or unknown size is measured only when the network is allowed.
 */
async function pickCover(images) {
  const cands = images.length >= 2 ? [images[1], images[0], images[2], images[3]] : images.slice(0, 1)
  for (const u of cands) {
    if (!u) continue
    let d = imageDims[u]
    if ((!d || d.w === 0) && !opts.offline) d = await measure(u)
    if (coverFits(d)) return u
  }
  return null
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------
const mode = (arr) => {
  const counts = new Map()
  for (const x of arr) counts.set(x, (counts.get(x) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).length - String(b[0]).length)[0]?.[0] ?? null
}
const countBy = (list, fn) => {
  const m = new Map()
  for (const x of list) m.set(fn(x), (m.get(fn(x)) ?? 0) + 1)
  return m
}

export function buildCatalog(recs, catNames, skipped) {
  const skip = (why) => (skipped[why] = (skipped[why] ?? 0) + 1)
  const books = []
  const goods = []
  for (const rec of recs) {
    const c = classify(rec)
    if (c.skip) {
      skip(c.skip)
      continue
    }
    c.cat = rec.pageCat != null && rec.cats.includes(rec.pageCat) ? rec.pageCat : rec.cats[0] ?? rec.pageCat ?? null
    if (c.kind === 'book') books.push(c)
    else goods.push(c)
  }

  // Series = one work. A category whose books are mostly one work is that work's series ("c<category>");
  // other titles get a series of their own, keyed by title ("t<hash>").
  const mainOf = new Map() // work (norm) -> { cat, n }
  const mainNormOfCat = new Map()
  for (const [cat, list] of groupBy(books.filter((b) => b.cat != null), (b) => b.cat)) {
    const counts = countBy(list, (b) => b.norm)
    const [topNorm, n] = [...counts].sort((a, b) => b[1] - a[1])[0]
    const repeated = [...counts.values()].filter((v) => v >= 2).length
    const isMain = counts.size === 1 || (n >= 2 && n / list.length >= 0.5 && repeated === 1)
    if (!isMain) {
      if (counts.size >= 3) warn(`category ${cat} (${catNames.get(cat) ?? '?'}) has ${counts.size} titles and no main work: each title is its own series`)
      continue
    }
    const prev = mainOf.get(topNorm)
    if (!prev || prev.n < n) {
      mainOf.set(topNorm, { cat, n })
      mainNormOfCat.set(cat, topNorm)
    }
  }
  const keyOf = (b) => (mainOf.has(b.norm) ? `c${mainOf.get(b.norm).cat}` : `t${shortHash(b.norm)}`)

  const series = new Map()
  const getSeries = (key, norm) => {
    if (!series.has(key)) series.set(key, { key, norm, titles: [], types: [], genres: new Set(), books: [], merch: [] })
    return series.get(key)
  }
  for (const b of books) {
    const key = keyOf(b)
    const s = getSeries(key, key.startsWith('c') ? mainNormOfCat.get(Number(key.slice(1))) : b.norm)
    s.titles.push(b.seriesName || b.title)
    s.types.push(b.itemType)
    b.rec.genres.forEach((g) => s.genres.add(g))
    s.books.push(b)
  }

  // A range set ("เล่ม 1-10") only repackages volumes: dropped when every volume of the range is listed
  // on its own in the same series. The rest stay as boxsets without a volume number or ISBN.
  for (const s of series.values()) {
    const singles = new Set(s.books.filter((b) => !b.multi && b.volume != null).map((b) => b.volume))
    s.books = s.books.filter((b) => {
      if (!b.multi) return true
      const [a, z] = b.multi.split('-').map(Number)
      let covered = z >= a && z - a < 200
      for (let v = a; covered && v <= z; v++) covered = singles.has(v)
      if (covered) skip('range set repackaging volumes listed separately')
      return !covered
    })
  }
  for (const [k, s] of [...series]) if (!s.books.length) series.delete(k)

  // Merchandise: tied to a series by title, else by its category, else a series of its own (stationery is dropped).
  const seriesList = [...series.values()].filter((s) => s.books.length && s.norm.length >= 4).sort((a, b) => b.norm.length - a.norm.length)
  for (const g of goods) {
    const gn = norm(g.title)
    let s = seriesList.find((x) => gn.includes(x.norm)) ?? (g.cat != null ? series.get(`c${g.cat}`) : null) ?? null
    if (!s) {
      if (g.stationery) {
        skip('stationery not tied to a series')
        continue
      }
      if (g.merch_type === 'other') {
        skip('goods not tied to a series')
        continue
      }
      s = getSeries(`t${shortHash(gn)}`, gn)
      s.titles.push(g.title)
    }
    s.merch.push(g)
  }

  const bookRow = (b) => {
    const notes = [...new Set(b.notes)]
    let edition = b.edition
    if (b.multi) {
      notes.unshift(`เล่ม ${b.multi}`)
      if (edition === 'regular') edition = 'boxset'
    }
    const r = b.rec
    const bonus = [...new Set([...b.bonus, ...r.bonus.filter(goodsBonus)])]
    return {
      ref: `${KEY}:${r.id}`,
      title: b.title.slice(0, 300),
      volume_number: b.multi ? null : b.volume,
      item_type: b.itemType,
      edition_type: edition,
      edition_notes: notes.length ? notes.join(' · ').slice(0, 1000) : null,
      cover_url: r.cover,
      synopsis: r.synopsis,
      price: r.price,
      currency: 'THB',
      isbn: b.multi ? null : r.isbn,
      product_url: r.url,
      publication_date: null, // the shop's listing dates, not release dates
      authors: r.authors,
      illustrators: r.illustrators,
      translators: r.translators,
      bonus_items: bonus,
    }
  }
  const merchRow = (g) => ({
    ref: `${KEY}:${g.rec.id}`,
    title: g.title.slice(0, 300),
    merch_type: g.merch_type,
    description: g.rec.description,
    image_url: photoOf(g.rec.images),
    price: g.rec.price,
    currency: 'THB',
    product_url: g.rec.url,
  })

  const list = [...series.values()]
    .map((s) => {
      const title = mode(s.titles) ?? s.norm
      const type = mode(s.types) ?? 'other'
      const bookRows = s.books
        .map(bookRow)
        .sort((a, b) => (a.edition_type === 'regular' ? 0 : 1) - (b.edition_type === 'regular' ? 0 : 1) || (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9))
      return {
        ref: `${KEY}:series:${s.key}`,
        title: title.slice(0, 300),
        original_title: null,
        series_type: type,
        genres: [...s.genres],
        books: bookRows,
        merchandise: s.merch.map(merchRow),
      }
    })
    .sort((a, b) => a.title.localeCompare(b.title, 'th'))

  // An ISBN printed on two or more books is a copy-paste error (one ISBN pasted on a whole series or
  // on another title): null on all of them.
  const isbnCount = countBy(
    list.flatMap((s) => s.books).filter((b) => b.isbn),
    (b) => b.isbn
  )
  for (const s of list) for (const b of s.books) if (b.isbn && isbnCount.get(b.isbn) >= 2) b.isbn = null

  // Volumes of one series that share a number and edition are worth a look.
  for (const s of list) {
    const seen = new Map()
    for (const b of s.books) {
      if (b.edition_type !== 'regular' || b.volume_number == null) continue
      if (seen.has(b.volume_number)) warn(`two regular books share volume ${b.volume_number} of "${s.title}": ${seen.get(b.volume_number)} and ${b.ref}`)
      else seen.set(b.volume_number, b.ref)
    }
  }
  return list
}
function groupBy(list, fn) {
  const m = new Map()
  for (const x of list) {
    const k = fn(x)
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(x)
  }
  return m
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
async function main() {
  const mode_ = opts.offline ? 'offline (cache only)' : opts.probeImages ? 'cache + cover image measurement' : 'online'
  console.log(`Vibulkij scrape: ${mode_}, delay ${gap()} ms, max ${opts.max}`)
  if (!noCrawl) await loadRobots()
  const { products, catNames } = await discover()
  const ids = [...products.values()].sort((a, b) => a.id - b.id)

  if (!noCrawl) {
    const limit = ids.slice(0, opts.max)
    const started = Date.now()
    let i = 0
    for (const p of limit) {
      i++
      await getText(p.url, { fresh: opts.full || (index[p.url]?.lastmod ?? null) !== p.lastmod, lastmod: p.lastmod })
      if (i % 100 === 0 || i === limit.length) {
        const mins = ((Date.now() - started) / 60000).toFixed(1)
        console.log(`  product pages ${i}/${limit.length} (${networkCount} requests so far, ${mins} min)`)
      }
    }
  }

  const skipped = {}
  const recs = []
  for (const p of ids) {
    const html = readCached(p.url)
    if (html == null) {
      skipped['product page not in cache (not read or failed)'] = (skipped['product page not in cache (not read or failed)'] ?? 0) + 1
      continue
    }
    recs.push({ ...parseProduct(html), id: p.id, url: p.url, cats: p.cats })
  }

  for (const r of recs) r.cover = await pickCover(r.images)
  if (probed) console.log(`cover images measured over the network: ${probed}`)

  const series = buildCatalog(recs, catNames, skipped)

  const books = series.flatMap((s) => s.books)
  const merch = series.flatMap((s) => s.merchandise)
  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: SITE,
    generated_at: new Date().toISOString(),
    summary: {
      series: series.length,
      books: books.length,
      merchandise: merch.length,
      with_isbn: books.filter((b) => b.isbn).length,
      with_synopsis: books.filter((b) => b.synopsis).length,
      skipped,
    },
    warnings,
    series,
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2))
  console.log(`wrote ${OUT}`)
  console.log(JSON.stringify(out.summary, null, 2))
  console.log(`${warnings.length} warnings`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
