// Animag adapter (https://www.animagshop.com).
//
// Animag's shop runs LnwShop: server-rendered HTML, no JSON feed or public API. Products are found
// through the sitemaps (an index of one small sitemap per category), then every product page is
// read once: a Product JSON-LD block, the attribute table (ISBN, credits, release month ...) and
// the description. Multi-volume "range" products (e.g. "COMIC เล่ม 1-12") list their separate
// volumes inside the page and are expanded into one book per volume.
//
// Politeness: custom User-Agent, one request per second (--delay), everything is cached on disk
// (scripts/.cache/animag, or $ANIMAG_CACHE). The first run reads ~1,250 pages plus ~220 sitemaps
// and about as many cover images (only their first bytes, to learn the size); later runs read
// only products whose sitemap <lastmod> changed, and new ones. A --full run re-reads everything.
//
// Series are derived from the product title (categories are franchises, not series). Books and
// merchandise are separate rows; the few merchandise items are linked to the series of books they
// belong to through their description.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { ALL_TYPES, CACHE_DIR, cleanIsbn, decode, fail, htmlToText, merchType, norm, shortHash, sleep, splitNames, squash, thaiMonthDate } from './core.mjs'

export const key = 'animag'
export const publisher = 'Animag'

const SITE = 'https://www.animagshop.com'
const UA = 'BookShelf-catalog-import/1.0 (personal catalog; about 1 request per second)'
const CACHE = process.env.ANIMAG_CACHE || path.join(CACHE_DIR, 'animag')
const BANNER = 'https://fs.lnwfile.com/_/fs/_raw/er/ao/v4.jpg' // generic shop banner appended to almost every product
const SKIP_CATEGORIES = { 178: 'discounted re-bundle (category 178 "Special Price PACK")', 149: 'book-cover wrapping service (category 149)' }
const TOP_CATEGORIES = new Set([1, 2, 3, 4, 190, 235, 178, 149])
// Categories that hold many series (not a franchise): never used to place an artbook / merchandise.
const CATCH_ALL = new Set([...TOP_CATEGORIES, 148, 112, 193])
const BL_CATEGORY = 190
const LOW_RES_WIDTH = 300 // old covers are 200x276, current ones 400x552

// ---------------------------------------------------------------------------
// Title parsing (pure; tested in supabase/tests/animag.mjs)
// ---------------------------------------------------------------------------
// Leading shop tags: "(พรีออเดอร์)", "(ลดเต็ม MAX)", "(จัดชุดลด 40%)", "(ราคาพิเศษ 2,999)" ...
const PROMO = /^\s*[(（](?:พรีออเดอร์|ลดเต็ม\s*MAX|จัดชุดลด\s*\d+%|แพ็คเริ่มต้น|จัดชุดฮอตฮิต|ราคาพิเศษ[^)）]*)[)）]\s*/i
const BRAND = /^(?:Animag(?:\s+|(?=[(（])))+/i
const SHIPPING = /\s*[(（](?:จัดส่งตามคิว|ทยอยจัดส่ง|โปรโมชั่น)[^)）]*[)）]|\s*\*ขีดสีสันปก/g
const FORMAT = /(?:^|[\s“"])(COMIC|NOVEL)\b(?:\/(?:COMIC|NOVEL)\b)?/i
const LIMITED = /\s*(?:ฉบับ\s*)?(?:Limited(?:\s+Edition)?|Limit\b|Blooming Limited|[(（]ชุดลิมิต[)）])/i
const SPECIAL = /\s*(?:ฉบับ\s*)?(?:SPECIAL\s+PACK!?(?:\s*\d(?!\d))?(?:\s*[(（]?\d{4}[)）]?)?|Special(?:\s+(?:Edition|Set|Pack!?))?|Lite Edition|["“]?Last Show Pack["”]?|ชุดพิเศษ)/i
const ONESHOT = /[(（]?(?:เล่มเดียวจบ|จบในเล่ม)[)）]?/
const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 }

const trimEnd = (s) => squash(s).replace(/[\s\-–:,/“"‘]+$/, '').replace(/^[\s\-–:~,]+/, '')

/**
 * "Animag No Game No Life (โนเกม โนไลฟ์) NOVEL เล่ม 13 Limited" ->
 *   { series: 'No Game No Life (โนเกม โนไลฟ์)', format: 'NOVEL', volume: 13, edition: 'limited', ... }
 * Returns { skip: reason } for items that are not books of one series.
 */
export function parseTitle(raw) {
  let t = squash(decode(raw)).replace(/\bEditon\b/gi, 'Edition')
  const out = { promo: [], preorder: false, discount: false }
  for (let guard = 0; guard < 8; guard++) {
    const p = t.match(PROMO)
    if (p) {
      out.promo.push(squash(p[0]))
      if (/พรีออเดอร์/.test(p[0])) out.preorder = true
      else out.discount = true
      t = t.slice(p[0].length)
      continue
    }
    const b = t.match(BRAND)
    if (b) {
      t = t.slice(b[0].length)
      continue
    }
    break
  }
  const notes = []
  t = t.replace(SHIPPING, '')
  t = t.replace(/\s*[(（]สปินออฟ[)）]/g, () => (notes.push('สปินออฟ'), ''))
  t = t.replace(/\s*[(（]พิมพ์ครั้งที่\s*(\d+)[)）]/g, (_, n) => (notes.push(`พิมพ์ครั้งที่ ${n}`), ''))
  t = squash(t)
  if (!t) return { skip: 'empty title' }
  out.clean = t

  if (/เฉพาะกล่องเท่านั้น/.test(t)) return { skip: 'empty collector box (เฉพาะกล่องเท่านั้น)' }
  // Two works sold together: "<A> เล่ม 8 + <B> เล่ม 3", "A + B COMIC (แพ็ค 2 เล่มจบ)". The "ฯ" abbreviation
  // only occurs in those (a boxset's content list inside brackets may use it, so brackets are ignored).
  const outside = t.replace(/[(（][^)）]*[)）]/g, ' ')
  if (/\s\+\s+[฀-๿]/.test(outside) || /ฯ/.test(outside) || /[(（][^)）]*ฯ[^)）]*\/[^)）]*ฯ/.test(t)) return { skip: 'two-series bundle' }

  // Split the series name from the volume part at the COMIC / NOVEL token.
  let series
  let rest
  let format = null
  const fm = t.match(FORMAT)
  if (fm) {
    format = fm[1].toUpperCase()
    series = t.slice(0, fm.index)
    rest = t.slice(fm.index + fm[0].length)
  } else {
    const cut = t.search(/\s(?=(?:เล่ม|ล่ม|บทที่)\s*\d|[(（](?:เล่มเดียวจบ|จบในเล่ม|จบ)[)）]|(?:Limited|Limit\b|Special|BOX ?SET))/i)
    series = cut > 0 ? t.slice(0, cut) : t
    rest = cut > 0 ? t.slice(cut) : ''
  }
  // The same token may be repeated at the end ("... (เล่มเดียวจบ) NOVEL").
  rest = rest.replace(/\s*\b(?:COMIC|NOVEL)\b/gi, ' ')
  // Nothing after the token: the volume part sits in front of it ("ยูนิคอร์น I-II (Boxset ชุดที่ 1) NOVEL", "… SPECIAL PACK! 2019 NOVEL").
  if (format && !rest.replace(/[”"\s]/g, '')) {
    const cut = series.search(/\s*[(（](?:Boxset[^)）]*|เล่มเดียวจบ|จบในเล่ม|จบ)[)）]|\s(?:SPECIAL PACK|Special|Limited|Limit\b)/i)
    if (cut > 0) {
      rest = series.slice(cut)
      series = series.slice(0, cut)
    }
  }

  // Arc of a long-running manga: "COMIC บทที่ 3 Truth of Zero เล่ม 4" is the series "<name> บทที่ 3 Truth of Zero".
  const arc = rest.match(/^\s*(บทที่\s*\d+(?:\s+(?!เล่ม|ล่ม)\S.*?)?)\s+(?=(?:เล่ม|ล่ม)\s*\d)/)
  if (arc) {
    series = `${series} ${arc[1]}`
    rest = rest.slice(arc[0].length)
  }

  const info = parseVolumePart(rest, series)
  series = info.series
  return {
    ...out,
    series: trimEnd(series),
    format,
    volume: info.volume,
    multi: info.multi,
    edition: info.edition,
    notes: [...notes, ...info.notes],
    boxset: info.boxset,
    leftover: info.leftover,
  }
}

function parseVolumePart(rest0, series0) {
  let r = rest0.replace(/[”"]/g, ' ')
  let series = series0
  const notes = []
  let edition = null
  let boxset = false
  let volume = null
  let multi = null

  const take = (re, fn) => {
    const m = r.match(re)
    if (!m) return null
    r = r.slice(0, m.index) + ' ' + r.slice(m.index + m[0].length)
    fn?.(m)
    return m
  }

  if (take(LIMITED)) edition = 'limited'
  else if (take(SPECIAL)) edition = 'special'

  // Box sets: "BOXSET 4 ภาค Inherit the Stars (พร้อมเล่ม 16-20)", "BOXSET (เล่ม 1-3, ต่อ 1-2)", "(Boxset ชุดที่ 2)"
  const bx = r.match(/(?<![(（])BOX\s?SET\s*(\d+)?\s*(ภาค[^()（）]*)?\s*(?:[(（]((?:พร้อม)?เล่ม[^)）]*)[)）])?/i)
  if (bx) {
    boxset = true
    if (bx[1]) notes.push(`BOXSET ${bx[1]}`)
    if (bx[2]) notes.push(squash(bx[2]))
    if (bx[3]) notes.push(`เล่ม ${squash(bx[3].replace(/^(?:พร้อม)?เล่ม\s*/, ''))}`)
    r = r.slice(0, bx.index) + ' ' + r.slice(bx.index + bx[0].length)
  }
  take(/[(（]Boxset(?:\s*ชุดที่\s*(\d+))?[)）]/i, (m) => {
    boxset = true
    notes.push(m[1] ? `Boxset ชุดที่ ${m[1]}` : 'Boxset')
  })
  take(/\bCOMPLETE SET\b|\bComic Set\b/i, (m) => {
    boxset = true
    notes.push(m[0])
  })
  take(/[(（]แพ็ค\s*(\d+)\s*เล่มจบ[)）]/, (m) => {
    boxset = true
    notes.push(`แพ็ค ${m[1]} เล่มจบ`)
  })
  take(/^\s*Set\b/, () => {
    boxset = true
    notes.push('Comic Set')
  })
  take(/แพ็คคู่\S*/, (m) => {
    boxset = true
    notes.push(m[0])
  })
  take(/[(（]พร้อมกล่องบรรจุ[)）]/, () => notes.push('พร้อมกล่องบรรจุ'))
  // Completion marks carry no edition information: "(จบ)", "(จบภาค)", "(เล่มจบ)", "(3 เล่มจบ)", "(บทต้น)" stays in the title only.
  take(/[(（](?:จบภาค|จบ|เล่มจบ|\d+\s*เล่มจบ|ครบ)[)）]/)
  take(/\s[(（](บทต้น|บทจบ)[)）]/, (m) => notes.push(m[1]))

  // Volume. Roman numerals ("NOVEL I โทบิระโกะ…", "ยูนิคอร์น I-II (Boxset …)") are volumes 1, 2, ...
  const romanTail = series.match(/\s([IVX]+)(?:-([IVX]+))?$/)
  if (boxset && !volume && romanTail && ROMAN[romanTail[1]] && !r.match(/\d/)) {
    multi = romanTail[2] ? `${ROMAN[romanTail[1]]}-${ROMAN[romanTail[2]]}` : String(ROMAN[romanTail[1]])
    series = series.slice(0, romanTail.index)
  }

  let m
  if (take(ONESHOT)) volume = 1
  else if ((m = r.match(/(?:เล่ม\s*)?(\d+(?:\.\d)?)\s*[-–]\s*(\d+(?:\.\d)?)(?![\d.])/))) {
    multi = `${m[1]}-${m[2]}`
    r = r.slice(0, m.index) + ' ' + r.slice(m.index + m[0].length)
  } else if ((m = r.match(/(?:เล่ม\s*)?(\d+)\s*(?:\+|และ\s*เล่ม)\s*(\d+)(?![\d+])/))) {
    multi = `${m[1]}+${m[2]}`
    r = r.slice(0, m.index) + ' ' + r.slice(m.index + m[0].length)
  } else if ((m = r.match(/(?:เล่ม|ล่ม|บทที่)\s*(\d+(?:\.\d+)?)(\+{0,2})/))) {
    // "เล่ม 14+" / "14++" are extra books after volume 14: 14.1 / 14.2
    volume = Number(m[1]) + (m[2] ? m[2].length / 10 : 0)
    r = r.slice(0, m.index) + ' ' + r.slice(m.index + m[0].length)
  } else if ((m = r.match(/^\s*([IVX]+)(?=\s|$)/)) && ROMAN[m[1]]) {
    volume = ROMAN[m[1]]
    r = r.slice(m[0].length)
  } else if ((m = r.match(/^\s*(\d{1,3})(?=\s|$)/))) {
    volume = Number(m[1])
    r = r.slice(m[0].length)
  }
  if (multi) {
    notes.unshift(`เล่ม ${multi}`)
    boxset = !edition // "Limited"/"Special" packs of several volumes stay limited / special
  }
  if (boxset && !edition) edition = 'boxset'
  return { series, volume, multi, edition: edition ?? 'regular', notes, boxset, leftover: squash(r) }
}

/** Book title shown on the site: the shop title without brand, promo and shipping notes. */
export function cleanBookTitle(parsed) {
  return squash(parsed.clean.replace(/\s*\b(?:COMIC|NOVEL)\b\s*(?=\b(?:COMIC|NOVEL)\b)/g, ' ')).slice(0, 300)
}

// ---------------------------------------------------------------------------
// Credits, dates, text
// ---------------------------------------------------------------------------
const PLACEHOLDER = /^(?:AN|N\/?A|-+|บรรณาธิการ.*|ทีมงาน.*|ไม่ระบุ)$/i
/** "โทริไก ยาสุยูกิ, necömi (ออกแบบตัวละคร)" -> ["โทริไก ยาสุยูกิ", "necömi"] */
export function cleanCredits(value) {
  const names = splitNames(String(value ?? '').replace(/\s*[(（][^)）]*[)）]/g, ''))
  return [...new Set(names.filter((n) => !PLACEHOLDER.test(n)))]
}

/** "ตุลาคม 2569" (Buddhist era, month + year only) -> "2026-10-01" */
export const monthDate = thaiMonthDate

/** Price in baht from "390.00" / "1,290". */
export const money = (v) => {
  const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

const BOILERPLATE = /ภาษาไทยแปลจาก|ANIMAGSHOP|ตัวแทนจำหน่ายอย่างเป็นทางการ|จัดพิมพ์ในประเทศไทยโดย|^ผู้เขียน[^\n]*วันที่วางจำหน่าย|^รายละเอียดสินค้า$|^วันที่วางจำหน่าย\s/
/**
 * The description block -> { synopsis, bonus }. Drops the shop boilerplate (publisher / retailer
 * line, credits line, pre-order notice, the "[title]" line, price / size lines) and turns the
 * numbered "ประกอบด้วย :" list into bonus items (the book itself, item 1, is not a bonus).
 */
export function parseDetail(html) {
  const empty = { synopsis: null, bonus: [] }
  if (!html) return empty
  const cut = html.indexOf('เงื่อนไขอื่นๆ')
  const text = htmlToText(cut >= 0 ? html.slice(0, cut) : html)
  if (!text) return empty

  const blocks = text.split(/\n{2,}/).map((b) => b.split('\n').map(squash).filter(Boolean))
  // A stray Thai vowel mark in front of a number ("ุ6. โปสการ์ด") is a typo in the shop's text.
  const NUMBERED = /^[\u0E31-\u0E3A\u0E47-\u0E4E]*\d{1,2}\s*[.)]\s/
  const keep = []
  const bonus = []
  let preorder = false
  // The "[title]" / "<title> Special Edition" line printed just above a contents list is not synopsis.
  const dropTitleLine = () => {
    const last = keep[keep.length - 1]
    if (last && last.length === 1 && /Limited|Special|Edition|Set|แพ็ค|BOX ?SET|เล่ม|ฉบับ|\]$/i.test(last[0]) && last[0].length < 200) keep.pop()
  }
  const addItems = (list) => {
    // "✅ราคา …", "✅ขนาด …" are not items
    for (const part of list.replace(/[✅✔][^\n]*/g, '').replace(/\n[\u0E31-\u0E3A\u0E47-\u0E4E]+(?=\d)/g, '\n').split(/(?<![\d.])(?=\d{1,2}\s*[.)]\s)/)) {
      const item = squash(part.replace(/^\s*\d{1,2}\s*[.)]\s*/, ''))
      if (item.length >= 2) bonus.push(item)
    }
  }
  for (let bi = 0; bi < blocks.length; bi++) {
    let lines = blocks[bi]
    if (!lines.length) continue
    // Pre-order notice: heading plus the lines of its block.
    if (lines.some((l) => /^โปรดอ่านก่อนสั่งซื้อ/.test(l))) {
      preorder = true
      continue
    }
    // Contents list: "ประกอบด้วย :" then numbered items (one block, or one block per item).
    const at = lines.findIndex((l) => /ประกอบด้วย/.test(l))
    const isItem = (l) => NUMBERED.test(l) || /^[✅✔]/.test(l)
    // A block of numbered lines, optionally led by a one-line title ("<title> Special Edition").
    const titled = at < 0 && lines.length >= 2 && !isItem(lines[0]) && lines.length < 40 && lines.slice(1).every(isItem)
    const numbered = at < 0 && lines.every(isItem)
    if (at >= 0 || numbered || titled) {
      if (titled) lines = lines.slice(1)
      let list = at >= 0 ? lines.slice(at).join('\n').replace(/^[^\n]*ประกอบด้วย\s*[:：]?\s*/, '') : lines.join('\n')
      while (bi + 1 < blocks.length && blocks[bi + 1].length && blocks[bi + 1].every(isItem)) list += '\n' + blocks[++bi].join('\n')
      addItems(list)
      const before = at > 0 ? lines.slice(0, at - 1) : []
      if (at <= 0) dropTitleLine()
      if (before.length) keep.push(before)
      continue
    }
    lines = lines.filter((l) => !BOILERPLATE.test(l) && !/^\[[^\]]*\]$/.test(l) && !/^[✅✔]/.test(l) && /[A-Za-z0-9฀-๿]/.test(l))
    if (lines.length) keep.push(lines)
  }
  // Item 1 of the list is the book itself ("หนังสือนิยายเรื่อง ... เล่ม 13"); a pack lists every book first.
  const items = bonus.filter((b, i) => !(i === 0 && /^หนังสือ|^นิยาย/.test(b)) && !/^หนังสือ(?:นิยาย|การ์ตูน)(?:เรื่อง)?\s/.test(b))
  const synopsis = keep.map((l) => l.join('\n')).join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
  return { synopsis: synopsis ? synopsis.slice(0, 20000) : null, bonus: [...new Set(items)].slice(0, 30), preorder }
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------
async function get(url, init = {}, attempt = 1) {
  try {
    const res = await fetch(url, { ...init, headers: { 'user-agent': UA, accept: 'text/html,application/xml,image/*', ...(init.headers ?? {}) } })
    if (res.status === 404 || res.status === 410) return null
    if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
    return res
  } catch (e) {
    if (attempt >= 4) throw e
    await sleep(2000 * 2 ** attempt)
    return get(url, init, attempt + 1)
  }
}

const ensure = (dir) => fs.mkdirSync(dir, { recursive: true })
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
const writeJson = (file, data) => {
  ensure(path.dirname(file))
  fs.writeFileSync(file, JSON.stringify(data))
}

/** Sitemap <url> blocks -> [{ loc, lastmod }]. */
export function sitemapEntries(xml) {
  return [...xml.matchAll(/<(?:url|sitemap)>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)].map((m) => ({ loc: decode(m[1]).trim(), lastmod: m[2] ?? null }))
}

/** Reads the sitemap index and the category sitemaps (cached by <lastmod>) -> products and the category tree. */
async function discover({ offline, delay, full }) {
  const dir = path.join(CACHE, 'sitemaps')
  ensure(dir)
  const manifestFile = path.join(CACHE, 'sitemaps.json')
  const manifest = readJson(manifestFile, {})
  let index = null
  if (!offline) {
    const res = await get(`${SITE}/sitemap.xml`)
    if (!res) fail('Animag sitemap not found.')
    index = await res.text()
    fs.writeFileSync(path.join(CACHE, 'index.xml'), index)
    await sleep(delay)
  } else if (fs.existsSync(path.join(CACHE, 'index.xml'))) {
    index = fs.readFileSync(path.join(CACHE, 'index.xml'), 'utf8')
  }
  let cats = []
  if (index) cats = sitemapEntries(index).map((e) => ({ id: Number(e.loc.match(/\/category\/(\d+)\/sitemap\.xml/)?.[1]), lastmod: e.lastmod })).filter((c) => c.id)
  else cats = fs.readdirSync(dir).map((f) => ({ id: Number(f.replace('.xml', '')), lastmod: manifest[f.replace('.xml', '')] ?? null })).filter((c) => c.id)
  if (!cats.length) fail('No cached sitemaps. Run once without --offline.')

  let fetched = 0
  const staleAfter = 14 * 86400000
  for (const c of cats) {
    const file = path.join(dir, `${c.id}.xml`)
    const have = fs.existsSync(file)
    const fresh = have && manifest[c.id]?.lastmod === c.lastmod && Date.now() - (manifest[c.id]?.at ?? 0) < staleAfter
    if (offline || (fresh && !full)) {
      if (!have) continue
    } else {
      const res = await get(`${SITE}/category/${c.id}/sitemap.xml`)
      if (res) {
        fs.writeFileSync(file, await res.text())
        manifest[c.id] = { lastmod: c.lastmod, at: Date.now() }
        fetched++
      }
      await sleep(delay)
    }
  }
  writeJson(manifestFile, manifest)

  const products = new Map() // id -> { id, cat, lastmod }
  const parent = new Map() // category id -> parent category id
  for (const c of cats) {
    const file = path.join(dir, `${c.id}.xml`)
    if (!fs.existsSync(file)) continue
    for (const e of sitemapEntries(fs.readFileSync(file, 'utf8'))) {
      const p = e.loc.match(/\/product\/(\d+)/)
      if (p) {
        if (!products.has(Number(p[1]))) products.set(Number(p[1]), { id: Number(p[1]), cat: c.id, lastmod: e.lastmod })
        continue
      }
      const sub = e.loc.match(/\/category\/(\d+)\//)
      if (sub && Number(sub[1]) !== c.id) parent.set(Number(sub[1]), c.id)
    }
  }
  const top = (id) => {
    for (let i = 0; i < 10 && parent.has(id); i++) id = parent.get(id)
    return id
  }
  for (const p of products.values()) p.top = top(p.cat)
  return { products, fetchedSitemaps: fetched }
}

// ---------------------------------------------------------------------------
// Product pages
// ---------------------------------------------------------------------------
const strip = (s) => squash(decode(String(s ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')))

function attrRows(block) {
  const rows = {}
  for (const m of block.matchAll(/<tr[^>]*>\s*<td class="headTD">([\s\S]*?)<\/td>\s*<td class="bodyTD[^"]*">([\s\S]*?)<\/td>\s*<\/tr>/g)) {
    const k = strip(m[1])
    if (k && !(k in rows)) rows[k] = strip(m[2])
  }
  return rows
}

/** Everything the importer needs from a product page (stored in the cache; the rest of the HTML is dropped). */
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
    .map((o) => ({
      name: o.name ?? null,
      sku: o.sku ?? null,
      image: [].concat(o.image ?? []),
      pid: String(o.url ?? '').match(/[?&]pid=(\d+)/)?.[1] ?? null,
      price: o.offers?.price ?? o.offers?.lowPrice ?? null,
      availability: String(o.offers?.availability ?? '').replace(/^.*\//, '') || null,
    }))
  const table = html.match(/<table[^>]*class="productData"[^>]*>([\s\S]*?)<\/table>/)?.[1] ?? ''
  const cat = html.match(/<tr class="categoryTR">[\s\S]*?<a [^>]*href="[^"]*\/category\/(\d+)[^"]*"[^>]*title="([^"]*)"/)
  const detailAt = html.indexOf('<div id="detail"')
  let detail = detailAt >= 0 ? html.slice(detailAt) : ''
  const termsAt = detail.indexOf('เงื่อนไขอื่นๆ')
  detail = detail.slice(0, termsAt >= 0 ? termsAt : 30000).slice(0, 40000)
  // Separate volumes of a multi-volume product.
  const subs = []
  const parts = html.split(/<td class="subproductItem" proid="(\d+)">/)
  for (let i = 1; i < parts.length; i += 2) {
    const body = parts[i + 1].split('<div class="addCartArea">')[0]
    const nameMatch = body.match(/product_name">([\s\S]*?)<\/span>/)
    subs.push({
      id: Number(parts[i]),
      name: strip(nameMatch?.[1]),
      attrs: attrRows(body),
      price: money(body.match(/class="product_price">([\d.,]+)/)?.[1]),
      old_price: money(body.match(/class="price_old[^"]*">([\d.,]+)/)?.[1]),
      image: body.match(/sub_photo_zoom\('([^']+)'/)?.[1] ?? null,
    })
  }
  return {
    ld,
    attrs: attrRows(table),
    category: cat ? { id: Number(cat[1]), path: decode(cat[2]) } : null,
    detail,
    subs,
    sub_total: Number(html.match(/class="tsk-all">(\d+)</)?.[1]) || null,
  }
}

// ---------------------------------------------------------------------------
// Cover images: size of each cover from its first bytes (JPEG / PNG header)
// ---------------------------------------------------------------------------
export function imageSize(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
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
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) i += 2
      else i += 2 + buf.readUInt16BE(i + 2)
    }
  }
  return null
}

async function probeImage(url) {
  const res = await get(url, { headers: { range: 'bytes=0-131071' } })
  if (!res) return null
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  while (total < 131072) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
    const size = imageSize(Buffer.concat(chunks))
    if (size) {
      await reader.cancel().catch(() => {})
      return size
    }
  }
  await reader.cancel().catch(() => {})
  return null
}

// ---------------------------------------------------------------------------
// Page -> catalog items
// ---------------------------------------------------------------------------
const FRANCHISE_FIX = [[/^Animag Original Merchandise\s*[:：]\s*/i, '']]

function itemTypeOf(parsed, rawTitle, top, productType) {
  if (parsed.format === 'COMIC') return 'manga'
  if (parsed.format === 'NOVEL') return 'light_novel'
  if (/Art ?Works|ARTBOOK/i.test(rawTitle)) return 'artbook'
  if (top === 4 || top === BL_CATEGORY) return 'manga'
  if (top === 1 || top === 3 || top === 2) return 'light_novel'
  if (/ไลท์โนเวล|โนเวล/.test(productType ?? '')) return 'light_novel'
  if (/การ์ตูน|comic/i.test(productType ?? '')) return 'manga'
  if (/อาร์ทบุ๊ค|artbook/i.test(productType ?? '')) return 'artbook'
  return null
}

const stripRange = (s) => squash(s.replace(/(?:เล่ม\s*)?\d+(?:\.\d)?\s*[-–]\s*\d+(?:\.\d)?(?![\d.])/, ' '))

/**
 * One cached page -> the items it holds: normally one, one per volume for a multi-volume product.
 * `meta` is the sitemap record ({ id, cat, top }).
 */
export function pageItems(id, page, meta = {}) {
  const items = []
  const skipped = []
  const main = page.ld[0] ?? {}
  const rawTitle = main.name ?? ''
  const top = meta.top ?? null
  const productType = page.attrs['ประเภทสินค้า'] ?? ''
  const { synopsis, bonus } = parseDetail(page.detail)
  const common = { cat: meta.cat ?? page.category?.id ?? null, top, productType }

  if (!rawTitle) return { items, skipped: [{ id, why: 'no title' }] }

  // Merchandise: no COMIC / NOVEL token, "ของใช้ส่วนตัว" or a goods word in the title.
  const probe = parseTitle(rawTitle)
  if (!probe.skip && !probe.format && /ของใช้ส่วนตัว/.test(productType) && merchType(rawTitle) !== 'other') {
    const shown = [...(page.ld[0]?.image ?? [])].filter((u) => u !== BANNER)
    const desc = merchDescription(page.detail)
    items.push({
      kind: 'merch',
      ...common,
      ref: `animag:${id}`,
      title: squash(decode(rawTitle)).slice(0, 300),
      merch_type: merchType(rawTitle),
      description: desc.text,
      franchise: desc.franchise,
      image_url: shown[0] ?? null,
      price: money(page.attrs['ราคาปกติ']) ?? money(page.attrs['ราคา']) ?? money(main.price),
      product_url: `${SITE}/product/${id}`,
      release: monthDate(page.attrs['วันที่วางจำหน่าย']),
    })
    return { items, skipped }
  }

  const book = (idForRef, title, attrs, pricing, images, url, sub) => {
    const parsed = parseTitle(title)
    if (parsed.skip) {
      skipped.push({ id: idForRef, why: parsed.skip, title })
      return
    }
    const itemType = itemTypeOf(parsed, title, top, attrs['ประเภทสินค้า'] ?? productType)
    if (!itemType) {
      skipped.push({ id: idForRef, why: 'not a book (no COMIC / NOVEL / artbook marker)', title })
      return
    }
    const imgs = [...new Set(images.filter((u) => u && u !== BANNER))]
    const authors = cleanCredits(attrs['ผู้เขียน (แต่ง)'] ?? attrs['ผู้เขียน'])
    const illustrators = cleanCredits(attrs['ผู้วาดภาพประกอบ']).filter((a) => !authors.some((x) => norm(x) === norm(a)))
    items.push({
      kind: 'book',
      ...common,
      sub: !!sub,
      parsed,
      itemType,
      ref: `animag:${idForRef}`,
      title: cleanBookTitle(parsed),
      images: imgs,
      synopsis: sub ? null : synopsis,
      bonus: parsed.edition === 'regular' ? [] : bonus,
      price: pricing,
      isbn: cleanIsbn(attrs['บาร์โค้ด']),
      product_url: url,
      publication_date: monthDate(attrs['วันที่วางจำหน่าย']),
      authors,
      illustrators,
      translators: cleanCredits(attrs['ผู้แปล']),
      leaf: meta.cat ?? null,
    })
  }

  if (page.subs?.length) {
    // "COMIC เล่ม 1-12" with a price range: separate volumes, each with its own attributes.
    const base = stripRange(squash(decode(rawTitle)))
    for (const s of page.subs) {
      const ldSub = page.ld.find((o) => o.pid === String(s.id))
      const images = ldSub?.image?.length ? ldSub.image : s.image ? [s.image] : []
      book(s.id, squash(`${base} ${s.name}`), { ...s.attrs }, s.old_price ?? s.price ?? money(ldSub?.price), images, `${SITE}/product/${id}?pid=${s.id}`, true)
    }
    return { items, skipped }
  }

  const price = money(page.attrs['ราคาปกติ']) ?? money(page.attrs['ราคา']) ?? money(main.price)
  book(id, rawTitle, page.attrs, price, main.image ?? [], `${SITE}/product/${id}`, false)
  return { items, skipped }
}

/** "Animag Original Merchandise : <series>only at Animag Shop & animate Thailand" -> franchise + a tidy description. */
function merchDescription(detailHtml) {
  const text = parseDetailLines(detailHtml)
  const line = text.find((l) => /Animag Original Merchandise\s*[:：]/i.test(l))
  const franchise = line?.match(/Merchandise\s*[:：]\s*(.+?)\s*(?:only at\b|$)/i)?.[1]?.trim() ?? null
  const body = text.filter((l) => !BOILERPLATE.test(l)).map((l) => l.replace(/(\S)only at\b/i, '$1 only at'))
  return { franchise: franchise ? squash(franchise) : null, text: body.join('\n').slice(0, 5000) || null }
}

function parseDetailLines(html) {
  const cut = html.indexOf('เงื่อนไขอื่นๆ')
  return htmlToText(cut >= 0 ? html.slice(0, cut) : html)
    .split('\n')
    .map(squash)
    .filter(Boolean)
}

// ---------------------------------------------------------------------------
// Collect
// ---------------------------------------------------------------------------
export async function collect({ offline = false, delay = 1000, types = ALL_TYPES, known = new Set(), full = false, max = Infinity } = {}) {
  ensure(path.join(CACHE, 'pages'))
  const { products, fetchedSitemaps } = await discover({ offline, delay, full })
  const wanted = [...products.values()].sort((a, b) => a.id - b.id)
  console.log(`  ${wanted.length} products in the sitemaps (${fetchedSitemaps} sitemaps read this run)`)

  const pageFile = (id) => path.join(CACHE, 'pages', `${id}.json`)
  // ANIMAG_REPARSE=1: redo the extraction from the saved pages (after changing extractPage), no requests.
  if (process.env.ANIMAG_REPARSE) {
    let n = 0
    for (const p of wanted) {
      const raw = path.join(CACHE, 'raw', `${p.id}.html.gz`)
      if (!fs.existsSync(raw)) continue
      const old = readJson(pageFile(p.id), {})
      writeJson(pageFile(p.id), { id: p.id, fetched_at: old.fetched_at ?? null, lastmod: old.lastmod ?? p.lastmod, ...extractPage(zlib.gunzipSync(fs.readFileSync(raw)).toString('utf8')) })
      n++
    }
    console.log(`  re-extracted ${n} saved pages`)
  }
  const cache = new Map()
  for (const p of wanted) {
    const c = readJson(pageFile(p.id), null)
    if (c) cache.set(p.id, c)
  }

  if (!offline) {
    const todo = wanted.filter((p) => !SKIP_CATEGORIES[p.top] && (full || !cache.has(p.id) || cache.get(p.id).lastmod !== p.lastmod))
    const slice = Number.isFinite(max) ? todo.slice(0, max) : todo
    const fresh = slice.filter((p) => !cache.has(p.id)).length
    console.log(`  reading ${slice.length} product pages (${fresh} new, ${slice.length - fresh} changed or refreshed) at ${delay} ms per page; ${known.size} animag items are already in the catalog`)
    let n = 0
    for (const p of slice) {
      const res = await get(`${SITE}/product/${p.id}`)
      if (res) {
        const html = await res.text()
        // Keep the page itself (compressed) so the extraction can be redone without asking the shop again.
        ensure(path.join(CACHE, 'raw'))
        fs.writeFileSync(path.join(CACHE, 'raw', `${p.id}.html.gz`), zlib.gzipSync(html))
        const rec = { id: p.id, fetched_at: new Date().toISOString(), lastmod: p.lastmod, ...extractPage(html) }
        // A multi-volume product lists its volumes page by page (?tskp=N); read the other pages too.
        for (let pg = 2; rec.sub_total && rec.subs.length < rec.sub_total && pg <= 10; pg++) {
          await sleep(delay)
          const more = await get(`${SITE}/product/${p.id}?tskp=${pg}`)
          if (!more) break
          const extra = extractPage(await more.text())
          const fresh = extra.subs.filter((x) => !rec.subs.some((y) => y.id === x.id))
          if (!fresh.length) break
          rec.subs.push(...fresh)
          rec.ld.push(...extra.ld.filter((o) => o.pid && !rec.ld.some((y) => y.pid === o.pid)))
        }
        writeJson(pageFile(p.id), rec)
        cache.set(p.id, rec)
      }
      n++
      if (n % 25 === 0 || n === slice.length) process.stdout.write(`\r  read ${n}/${slice.length} pages`)
      await sleep(delay)
    }
    if (slice.length) process.stdout.write('\n')
  } else {
    console.log(`  using ${cache.size} cached pages`)
  }

  return build({ products, cache, types: new Set(types), offline, delay, max })
}

// ---------------------------------------------------------------------------
// Build the series payloads
// ---------------------------------------------------------------------------
const mergeKey = (s) => norm(s)

export async function build({ products, cache, types, offline = true, delay = 1000, max = Infinity, probe = true, dims: knownDims }) {
  const warnings = []
  const skipped = {}
  const skip = (why, n = 1) => (skipped[why] = (skipped[why] ?? 0) + n)
  const stats = { cover_from_regular: 0, cover_from_other_jpeg: 0, cover_promo_fallback: 0, low_res_covers: 0, deduped_volumes: 0 }

  // 1. Items per page
  const books = []
  const merch = []
  for (const meta of [...products.values()].sort((a, b) => a.id - b.id)) {
    if (SKIP_CATEGORIES[meta.top]) {
      skip(SKIP_CATEGORIES[meta.top])
      continue
    }
    const page = cache.get(meta.id)
    if (!page) {
      skip('page not read yet')
      continue
    }
    const { items, skipped: sk } = pageItems(meta.id, page, meta)
    for (const s of sk) skip(s.why)
    for (const it of items) (it.kind === 'merch' ? merch : books).push(it)
  }

  // 2. A volume listed inside a multi-volume product that is also sold as its own product: keep the standalone one.
  books.sort((x, y) => Number(x.sub) - Number(y.sub))
  const byIsbn = new Map()
  const byTitle = new Map()
  const unique = []
  for (const b of books) {
    const tk = `${norm(b.title)}|${b.parsed.edition}`
    const dupe = b.sub ? (b.isbn && byIsbn.get(b.isbn)) || byTitle.get(tk) : null
    if (dupe) {
      stats.deduped_volumes++
      warnings.push(`volume of a multi-volume product dropped, already sold as ${dupe.ref}: ${b.ref} ${b.title}`)
      continue
    }
    if (b.isbn && !byIsbn.has(b.isbn)) byIsbn.set(b.isbn, b)
    if (!byTitle.has(tk)) byTitle.set(tk, b)
    unique.push(b)
  }

  // 3. Type filter
  const typed = []
  for (const b of unique) {
    if (!types.has(b.itemType)) skip(`type ${b.itemType} not selected`)
    else typed.push(b)
  }
  if (!types.has('merchandise') && merch.length) skip('type merchandise not selected', merch.length)
  const merchSel = types.has('merchandise') ? merch : []

  // 4. Series: one per (base title, manga / novel). A work that exists as manga and as novel gets "(นิยาย)" on the novel.
  const formats = new Map()
  for (const b of typed) if (b.itemType !== 'artbook') formats.set(mergeKey(b.parsed.series), new Set([...(formats.get(mergeKey(b.parsed.series)) ?? []), b.itemType]))
  const series = new Map()
  const seriesOfLeaf = new Map() // franchise category -> series refs
  const getSeries = (ref, title, type, genres = []) => {
    let s = series.get(ref)
    if (!s) {
      s = { ref, title: title.slice(0, 300), original_title: null, series_type: type, genres: new Set(), books: [], merchandise: [] }
      series.set(ref, s)
    }
    genres.forEach((g) => s.genres.add(g))
    return s
  }
  const toBook = (b) => ({
    ref: b.ref,
    title: b.title,
    volume_number: b.parsed.volume,
    item_type: b.itemType,
    edition_type: b.parsed.edition,
    edition_notes: b.parsed.notes.length ? [...b.parsed.notes, ...b.bonus].join(' · ').slice(0, 1000) : b.bonus.length ? b.bonus.join(' · ').slice(0, 1000) : null,
    cover_url: b.images[0] ?? null,
    synopsis: b.synopsis,
    price: b.price,
    currency: 'THB',
    isbn: b.isbn,
    product_url: b.product_url,
    publication_date: b.publication_date,
    authors: b.authors,
    illustrators: b.illustrators,
    translators: b.translators,
    bonus_items: b.bonus,
  })

  const placed = [] // { b, row, series }
  const pendingArt = []
  for (const b of typed) {
    if (b.itemType === 'artbook') {
      pendingArt.push(b)
      continue
    }
    const k = mergeKey(b.parsed.series)
    const both = formats.get(k).size > 1
    const ref = `animag:series:${shortHash(`${k}|${b.itemType}`)}`
    const title = both && b.itemType === 'light_novel' && !/นิยาย/.test(b.parsed.series) ? `${b.parsed.series} (นิยาย)` : b.parsed.series
    const s = getSeries(ref, title, b.itemType, b.top === BL_CATEGORY ? ["Boys' Love"] : [])
    const row = toBook(b)
    s.books.push(row)
    placed.push({ b, row, s })
    if (b.leaf && !CATCH_ALL.has(b.leaf)) seriesOfLeaf.set(b.leaf, new Set([...(seriesOfLeaf.get(b.leaf) ?? []), s]))
  }

  // Candidate series for placing an artbook / merchandise by name: longest title contained in the text.
  const named = () => [...series.values()].filter((s) => norm(s.title).length >= 4).map((s) => [norm(s.title.replace(/\s*\(นิยาย\)$/, '')), s]).sort((a, b) => b[0].length - a[0].length)
  const pickSeries = (text, leaf) => {
    const n = norm(text)
    const inLeaf = leaf && !CATCH_ALL.has(leaf) ? [...(seriesOfLeaf.get(leaf) ?? [])] : []
    const pool = inLeaf.length ? inLeaf.map((s) => [norm(s.title.replace(/\s*\(นิยาย\)$/, '')), s]) : named()
    const hits = pool.filter(([t]) => n.includes(t))
    const rank = (s) => (s.series_type === 'light_novel' ? 0 : 1)
    if (hits.length) return hits.sort((a, b) => b[0].length - a[0].length || rank(a[1]) - rank(b[1]))[0][1]
    return inLeaf.sort((a, b) => rank(a) - rank(b))[0] ?? null
  }

  for (const b of pendingArt) {
    let s = pickSeries(b.title, b.leaf)
    if (!s) {
      const base = b.parsed.series
      s = getSeries(`animag:series:${shortHash(`${mergeKey(base)}|artbook`)}`, base, 'artbook')
      warnings.push(`artbook without a matching series, grouped by name: ${b.ref} ${b.title}`)
    }
    const row = toBook(b)
    s.books.push(row)
    placed.push({ b, row, s })
  }

  for (const m of merchSel) {
    let s = null
    if (m.franchise) s = pickSeries(m.franchise, null)
    if (!s) s = pickSeries(m.title, m.cat)
    if (!s) {
      const name = m.franchise ?? m.title
      s = getSeries(`animag:title:${shortHash(mergeKey(name))}`, name, 'other')
      warnings.push(`merchandise grouped by name as "${name}": ${m.ref} ${m.title}`)
    }
    s.merchandise.push({ ref: m.ref, title: m.title, merch_type: m.merch_type, description: m.description, image_url: m.image_url, price: m.price, currency: 'THB', product_url: m.product_url })
  }

  // 5. Covers. A regular volume's own cover is a flat front cover; limited / special editions get a
  // promo composite first, so they borrow the cover of the regular volume with the same number.
  const dims = knownDims ?? readJson(path.join(CACHE, 'images.json'), {})
  const regularCover = new Map()
  for (const p of placed) {
    if (p.row.edition_type !== 'regular' || p.row.volume_number == null) continue
    const k = `${p.s.ref}|${p.row.volume_number}`
    if (!regularCover.has(k) || (p.b.parsed.notes.length === 0 && regularCover.get(k).notes)) regularCover.set(k, { url: p.row.cover_url, notes: p.b.parsed.notes.length > 0 })
  }
  const probes = new Set()
  const want = (url) => url && !dims[url] && probes.add(url)
  for (const p of placed) {
    if (p.row.edition_type === 'regular') want(p.b.images[0])
    else if (!regularCover.get(`${p.s.ref}|${p.row.volume_number}`)) for (const u of p.b.images.slice(0, 3)) want(u)
  }
  if (!offline && probe && probes.size) {
    const list = [...probes].slice(0, Number.isFinite(max) ? max : undefined)
    console.log(`  measuring ${list.length} cover images (first bytes only) at ${delay} ms each`)
    let n = 0
    for (const url of list) {
      try {
        dims[url] = (await probeImage(url)) ?? { w: 0, h: 0 }
      } catch {
        dims[url] = { w: 0, h: 0 }
      }
      if (++n % 25 === 0 || n === list.length) {
        process.stdout.write(`\r  measured ${n}/${list.length} images`)
        writeJson(path.join(CACHE, 'images.json'), dims)
      }
      await sleep(delay)
    }
    process.stdout.write('\n')
  }
  const portrait = (u) => {
    const d = dims[u]
    return d && d.w > 0 && d.h / d.w > 1.2 && d.h / d.w < 1.7
  }
  for (const p of placed) {
    const { row, b } = p
    if (row.edition_type === 'regular') {
      const d = dims[b.images[0]]
      if (d && d.w > 0 && d.w < LOW_RES_WIDTH) {
        stats.low_res_covers++
        warnings.push(`low-resolution cover (${d.w}x${d.h}): ${row.ref} ${row.title}`)
      }
      continue
    }
    const reg = row.volume_number != null ? regularCover.get(`${p.s.ref}|${row.volume_number}`) : null
    if (reg?.url) {
      row.cover_url = reg.url
      stats.cover_from_regular++
      continue
    }
    if (row.edition_type !== 'boxset') {
      const flat = b.images.find((u) => /\.jpe?g$/i.test(u) && portrait(u))
      if (flat) {
        row.cover_url = flat
        stats.cover_from_other_jpeg++
        continue
      }
    }
    if (row.cover_url) stats.cover_promo_fallback++
    if (row.edition_type !== 'boxset' && row.volume_number != null) warnings.push(`${row.edition_type} edition without a regular volume in its series: ${row.ref} ${row.title}`)
  }

  // 6. Sort and report
  for (const p of placed) {
    if (p.row.volume_number == null && p.row.edition_type === 'regular' && p.row.item_type !== 'artbook') warnings.push(`no volume number: ${p.row.ref} ${p.row.title}`)
  }
  const seen = new Map()
  for (const p of placed) {
    if (p.row.edition_type !== 'regular' || p.row.volume_number == null) continue
    const k = `${p.s.ref}|${p.row.volume_number}`
    if (seen.has(k)) warnings.push(`two regular books share volume ${p.row.volume_number} of "${p.s.title}": ${seen.get(k)} and ${p.row.ref}`)
    else seen.set(k, p.row.ref)
  }
  const list = [...series.values()]
    .map((s) => ({
      ...s,
      genres: [...s.genres],
      books: s.books.sort((a, b) => (a.edition_type === 'regular' ? 0 : 1) - (b.edition_type === 'regular' ? 0 : 1) || (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9)),
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'th'))
  return { series: list, warnings, skipped, stats }
}
