// How `recommend` scores and picks. Pure functions: no reads, no clock.
//
//   match     0-100, how well a series fits what was asked: request 60, taste 20, catalog 10, fresh 10
//   quality   one number per series from facts the catalog records; it becomes the catalog part, as a rank
//             among the same publisher's series
//   selection up to six, spread over publishers, one of them older or seldom reached
//
// There are no ratings, reviews or sales figures in the catalog, so nothing here may be worded as
// popularity: the reasons state the fact itself ("4 special editions"), never "popular".
import type { ChatMatch, ChatMatchKey, ChatMatchPart } from '../../_shared/chat-contract.ts'
import type { SeriesSignalRow } from './types.ts'
import type { Lang } from './util.ts'
import { fold } from './util.ts'

/** The facts quality is computed from. */
export interface QualitySignals {
  /** Special, limited, exclusive and boxset books of the series. */
  specials: number
  /** Merchandise items of the series. */
  merch: number
  /** Regular volumes. */
  volumes: number
  /** A volume published, or announced, within twelve months of today. null = the catalog has no date for the series. */
  active: boolean | null
  /** Readers with the series on their shelf (series_popularity). null = the count is not available. */
  readers: number | null
}

/** 0 at nothing, 1 at `full` or more, logarithmic in between: the tenth item adds less than the second. */
const curve = (n: number, full: number) => (n > 0 ? Math.min(1, Math.log1p(n) / Math.log1p(full)) : 0)

/**
 * Each signal: its share of quality, and the count at which it stops adding. The shares add up to 1.
 * `catalog` is used when readers' shelves cannot be read (today); `withReaders` when series_popularity exists.
 */
export const QUALITY_WEIGHTS = {
  catalog: {
    // A publisher prints special editions for series it expects to sell: the clearest sign the catalog has.
    // 8 editions count as full, so a series with one per volume does not outrank everything.
    specials: 0.4,
    // A long run kept selling well enough to be continued. Full at 30 volumes (the curve the site's own
    // get_recommendations uses), so 100 volumes weigh the same as 30. Below specials: length favours
    // manga over novels and old series over new ones.
    volumes: 0.25,
    // Something came out, or is announced, in the last twelve months: the series is alive in shops now.
    // All or nothing, so it is kept under length.
    active: 0.2,
    // Merchandise exists for few series and only some publishers list it: a strong hint where it is
    // present, but its absence says little, so it gets the smallest share. Full at 15 items.
    merch: 0.15,
  },
  withReaders: {
    // How many readers shelve the series is the only signal that comes from readers, not publishers:
    // the largest share. Full at 100 readers. The catalog signals keep their proportions in the rest.
    readers: 0.4,
    specials: 0.24,
    volumes: 0.15,
    active: 0.12,
    merch: 0.09,
  },
} as const

const FULL = { specials: 8, volumes: 30, merch: 15, readers: 100 } as const

/** Each signal's weighted part of quality. The parts add up to quality(). */
export function qualityParts(s: QualitySignals): Record<'readers' | 'specials' | 'volumes' | 'active' | 'merch', number> {
  const w = s.readers === null ? { ...QUALITY_WEIGHTS.catalog, readers: 0 } : QUALITY_WEIGHTS.withReaders
  // No recorded date is not "stopped": half of the catalog has none, and every series of some publishers.
  // The signal is left out and the others share its weight.
  const scale = s.active === null ? 1 / (1 - w.active) : 1
  return {
    readers: scale * w.readers * curve(s.readers ?? 0, FULL.readers),
    specials: scale * w.specials * curve(s.specials, FULL.specials),
    volumes: scale * w.volumes * curve(s.volumes, FULL.volumes),
    active: s.active ? w.active : 0,
    merch: scale * w.merch * curve(s.merch, FULL.merch),
  }
}

/** Quality in [0, 1]: never decreases when any signal grows. */
export function quality(s: QualitySignals): number {
  const p = qualityParts(s)
  return Math.min(1, p.readers + p.specials + p.volumes + p.active + p.merch)
}

/**
 * Where a value stands among its group: the share of the group below it, equals counting half. 0.5 when all are
 * equal or it is alone, and never 1, so being first of three says less than being first of three hundred.
 * Quality is only compared within one publisher: special editions are one publisher's house style and a rarity
 * at the next, so across publishers it would rank the houses, not the series.
 */
export function percentile(value: number, group: number[]): number {
  if (!group.length) return 0.5
  let below = 0
  let equal = 0
  for (const v of group) {
    if (Math.abs(v - value) < 1e-9) equal++
    else if (v < value) below++
  }
  return (below + equal / 2) / group.length
}

// ---------------------------------------------------------------------------
// Genres
// ---------------------------------------------------------------------------
/** Catalog "genres" that name a format or an origin, not a kind of story: sharing one makes no two series alike. */
const FORMAT_GENRES = new Set(
  ['Short Stories', 'รวมเรื่องสั้น', 'Fanbook', 'Manhua', 'Translated Novel', 'Chinese Novel', 'Japanese novel', 'Korean novel', 'non-fiction'].map(fold),
)
export const isFormatGenre = (name: string) => FORMAT_GENRES.has(fold(name))

/**
 * What each genre weighs: 1 for the most common genre of the catalog, up to 2 for one a hundred times rarer.
 * The range is small on purpose: missing the common one of two asked genres must still cost clearly.
 */
export function genreWeights(genres: { name: string; series_count?: number }[]): (name: string) => number {
  const top = Math.max(0, ...genres.map((g) => g.series_count ?? 0))
  const weights = new Map(genres.filter((g) => (g.series_count ?? 0) > 0).map((g) => [g.name, 1 + Math.min(1, Math.log(top / (g.series_count as number)) / Math.log(100))]))
  return (name) => weights.get(name) ?? 1
}

/**
 * How much of the asked genres a series carries, 0..1. The exponent makes a partial match worth less than its
 * share: whoever asks for two genres wants both.
 */
export function genreCoverage(asked: string[], carried: string[], weight: (name: string) => number = () => 1): number {
  const total = asked.reduce((n, g) => n + weight(g), 0)
  if (!total) return 0
  return (asked.reduce((n, g) => n + (carried.includes(g) ? weight(g) : 0), 0) / total) ** 1.5
}

// ---------------------------------------------------------------------------
// The four parts of the match
// ---------------------------------------------------------------------------
/**
 * What a series is measured by against the request, each 0..1. null = the request says nothing about it, or
 * there is no data for it: that one is left out. The same ones must be null for every series of one answer,
 * or their scores could not be compared.
 */
export interface RequestFit {
  genres: number | null
  /** "Like X": the same author or illustrator. 0 when the catalog does not say. */
  creator: number | null
  /** "Like X": how strongly the site's own recommendations tie the two. */
  site: number | null
  story: number | null
  /** Format, publisher, length, finished: the share of these wishes that are met. */
  limits: number | null
}
const REQUEST_WEIGHTS: Record<keyof RequestFit, number> = {
  genres: 6,
  // Below genres: the same author in another genre is a weaker answer to "something like X".
  creator: 3,
  story: 3,
  // Small: it is made of the same genres and creators, and only names 48 series.
  site: 1,
  // Small: every pick already passed these as filters, so they say little about how good the fit is.
  limits: 1,
}

/** 0..1, or null when nothing was asked for. */
export function requestFit(fit: RequestFit): number | null {
  let sum = 0
  let weights = 0
  for (const [key, w] of Object.entries(REQUEST_WEIGHTS) as [keyof RequestFit, number][]) {
    const v = fit[key]
    if (v === null) continue
    sum += w * Math.min(1, Math.max(0, v))
    weights += w
  }
  return weights ? sum / weights : null
}

type TasteRow = Pick<SeriesSignalRow, 'id' | 'genre_names' | 'author_names'>
export interface TasteProfile {
  genres: Map<string, { liked: number; disliked: number }>
  likedAuthors: Set<string>
  dislikedAuthors: Set<string>
  disliked: Set<string>
}
/** "Kanehito YAMADA" and "Yamada Kanehito" are one person. */
export const nameKey = (name: string) => fold(name).split(' ').sort().join(' ')

/**
 * What the visitor likes, from series they own or liked and series they turned down. null = nothing is known.
 * `asked`: the genres of the present request. They are left out: the request part already measures them, and
 * whoever asks for fantasy and turns three down as the wrong genre means what else those three have in common.
 */
export function tasteProfile(liked: { row: TasteRow; weight: number }[], disliked: { row: TasteRow; weight: number }[], asked: string[] = []): TasteProfile | null {
  if (!liked.length && !disliked.length) return null
  const p: TasteProfile = { genres: new Map(), likedAuthors: new Set(), dislikedAuthors: new Set(), disliked: new Set(disliked.map((x) => x.row.id)) }
  for (const [rows, side, authors] of [[liked, 'liked', p.likedAuthors], [disliked, 'disliked', p.dislikedAuthors]] as const) {
    for (const { row, weight } of rows) {
      for (const g of row.genre_names) {
        if (isFormatGenre(g) || asked.includes(g)) continue
        const n = p.genres.get(g) ?? { liked: 0, disliked: 0 }
        n[side] += weight
        p.genres.set(g, n)
      }
      for (const a of row.author_names) authors.add(nameKey(a))
    }
  }
  return p
}

/** -1..1: how the visitor feels about a genre. One series is weak evidence, ten are strong. */
export function genreTaste(p: TasteProfile, genre: string): number {
  const n = p.genres.get(genre)
  return n ? (n.liked - n.disliked) / (n.liked + n.disliked + 1) : 0
}

/**
 * 0..1, 0.5 = nothing known about this kind of series. `near`: how close its story is to the closest of the visitor's
 * own series. Genres alone give hundreds of series the same value; the story tells them apart.
 */
export function tasteFit(p: TasteProfile, row: TasteRow, weight: (name: string) => number = () => 1, near: number | null = null): number {
  if (p.disliked.has(row.id)) return 0
  // Genres nothing is known about do not count: they would only blur the ones that are known.
  const genres = row.genre_names.filter((g) => p.genres.has(g))
  const total = genres.reduce((n, g) => n + weight(g), 0)
  const kind = total ? 0.5 + genres.reduce((n, g) => n + weight(g) * genreTaste(p, g), 0) / total / 2 : 0.5
  const value = near === null ? kind : (kind + near) / 2
  const authors = row.author_names.map(nameKey)
  if (authors.some((a) => p.likedAuthors.has(a))) return Math.max(value, 0.9)
  if (authors.some((a) => p.dislikedAuthors.has(a))) return Math.min(value, 0.3)
  return value
}

export const MATCH_WEIGHTS: Record<ChatMatchKey, number> = { request: 60, taste: 20, catalog: 10, fresh: 10 }
const MATCH_ORDER: ChatMatchKey[] = ['request', 'taste', 'catalog', 'fresh']
/** Who gets a spare point when the weights do not divide evenly. fresh before catalog: see selectPicks. */
const SPARE_ORDER: ChatMatchKey[] = ['request', 'taste', 'fresh', 'catalog']

/** With nothing asked for, the visitor's own series are the request. */
export const partWeight = (key: ChatMatchKey, present: ChatMatchKey[]) => MATCH_WEIGHTS[key === 'taste' && !present.includes('request') ? 'request' : key]

/** The points each present part can give: whole numbers in the proportions of MATCH_WEIGHTS that add up to 100. */
export function matchMaxima(present: ChatMatchKey[]): Partial<Record<ChatMatchKey, number>> {
  const total = present.reduce((n, k) => n + partWeight(k, present), 0)
  const exact = present.map((key) => ({ key, value: (100 * partWeight(key, present)) / total }))
  const out: Partial<Record<ChatMatchKey, number>> = Object.fromEntries(exact.map((x) => [x.key, Math.floor(x.value)]))
  const spare = 100 - exact.reduce((n, x) => n + Math.floor(x.value), 0)
  exact.sort((a, b) => (b.value % 1) - (a.value % 1) || SPARE_ORDER.indexOf(a.key) - SPARE_ORDER.indexOf(b.key))
  for (const x of exact.slice(0, spare)) out[x.key] = (out[x.key] ?? 0) + 1
  return out
}

export type MatchValues = Record<ChatMatchKey, number | null>

/** The match as the card shows it. null when nothing was asked for and no taste is known: nothing to match against. */
export function matchOf(values: MatchValues, notes: Partial<Record<ChatMatchKey, string | null>> = {}): ChatMatch | null {
  if (values.request === null && values.taste === null) return null
  const present = MATCH_ORDER.filter((k) => values[k] !== null)
  const maxima = matchMaxima(present)
  const parts = present.map((key): ChatMatchPart => {
    const max = maxima[key] ?? 0
    const note = notes[key]
    return { key, points: Math.round(max * Math.min(1, Math.max(0, values[key] ?? 0))), max, ...(note ? { note } : {}) }
  })
  return { score: parts.reduce((n, p) => n + p.points, 0), parts }
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------
/** 0..1 from an id and a date: equals change places from day to day, and stay put within one. */
export function rotation(id: string, today: string): number {
  let h = 2166136261
  for (const c of today + id) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  // One more round of mixing: ids that differ only in the last digit would otherwise land side by side.
  h = Math.imul(h ^ (h >>> 15), 2246822507)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

export interface Rankable {
  id: string
  publisher: string
  /** 0..1: request and taste together, without the catalog and fresh parts. */
  fit: number
  /** The whole score, 0..100. */
  score: number
  shown: boolean
  /** Dated, and nothing new within twelve months. */
  older: boolean
  /** In the lower half of its publisher's catalog rank: the usual order would hardly ever reach it. */
  seldom: boolean
  /** Set when it belongs to the liked title itself (another edition or side story): one of those is enough. */
  family: string | null
  /** By the author of the liked title. */
  sameCreator: boolean
}

/**
 * Series whose fit differs by no more than this fit equally well. Only those may change places for balance.
 * Just under what one genre the visitor turned down costs, and about what the site's own recommendation can add.
 */
export const FIT_STEP = 0.09
/** "Something like X" asks for other books: more by X's own author only fill places nothing else can. */
const SAME_CREATOR = 2
const EPS = 1e-9

const byScore = (today: string) => (a: Rankable, b: Rankable) =>
  b.score - a.score || Number(a.shown) - Number(b.shown) || rotation(b.id, today) - rotation(a.id, today) || (a.id < b.id ? -1 : 1)

/**
 * Up to `size` picks, best score first. Works one step of fit at a time, so balance is never bought with a
 * series that fits clearly less: within a step the unseen come first, then one per publisher, then a second one
 * each, then the rest. One pick is then given to an older or seldom reached series that fits as well.
 * `spread: false` (the visitor named a publisher) keeps the order of the scores.
 */
export function selectPicks<T extends Rankable>(items: T[], options: { today: string; size?: number; spread?: boolean }): T[] {
  const { today, size = 6, spread = true } = options
  const order = byScore(today)
  const left = [...items].sort((a, b) => b.fit - a.fit)
  const chosen: T[] = []
  const count = new Map<string, number>()
  const families = new Set<string>()
  const relatives: T[] = []
  const related = (x: T) => (!!x.family && families.has(x.family)) || (x.sameCreator && chosen.filter((y) => y.sameCreator).length >= SAME_CREATOR)
  const take = (x: T) => {
    chosen.push(x)
    count.set(x.publisher, (count.get(x.publisher) ?? 0) + 1)
    if (x.family) families.add(x.family)
  }
  while (left.length && chosen.length < size) {
    const best = left[0].fit
    const end = left.findIndex((x) => x.fit < best - FIT_STEP - EPS)
    const step = left.splice(0, end < 0 ? left.length : end).sort(order)
    for (const shown of [false, true]) {
      const group = step.filter((x) => x.shown === shown)
      for (const cap of spread ? [1, 2, Infinity] : [Infinity]) {
        for (const x of group) {
          if (chosen.length >= size) break
          if (chosen.includes(x) || (count.get(x.publisher) ?? 0) >= cap) continue
          if (related(x)) {
            if (!relatives.includes(x)) relatives.push(x)
            continue
          }
          take(x)
        }
      }
    }
  }
  for (const x of relatives) if (chosen.length < size) take(x)

  if (spread && chosen.length === size) {
    const floor = Math.min(...chosen.map((x) => x.fit)) - EPS
    const spare = items.filter((x) => !chosen.includes(x) && !x.shown && x.fit >= floor && !related(x)).sort(order)
    const publishers = (list: T[]) => new Set(list.map((x) => x.publisher)).size
    const keep = Math.min(3, publishers(chosen))
    // It takes the place of the lowest pick it can, but never leaves fewer publishers than the answer had (up to
    // three), nor makes a third pick of one publisher that had two.
    const swap = (pick: T): T | undefined => {
      const before = count.get(pick.publisher) ?? 0
      return [...chosen]
        .sort(order)
        .reverse()
        .find((out) => {
          const after = [...chosen.filter((y) => y !== out), pick]
          return publishers(after) >= keep && after.filter((y) => y.publisher === pick.publisher).length <= Math.max(2, before)
        })
    }
    for (const wanted of [(x: T) => x.older, (x: T) => x.seldom]) {
      if (chosen.some(wanted)) break
      const pool = spare.filter(wanted)
      const pick = [...pool.filter((x) => !count.has(x.publisher)), ...pool].find((x) => swap(x))
      if (!pick) continue
      chosen.splice(chosen.indexOf(swap(pick) as T), 1, pick)
      break
    }
  }
  return chosen.sort(order)
}

const OPEN_ASKS = [
  // "แนะนำหน่อย", "ช่วยแนะนำหนังสืออะไรก็ได้", "แนะนำเรื่องดีๆ ให้หน่อย"
  /^(?:ช่วย|ขอ|อยากให้)?แนะนำ(?:หนังสือ|เรื่อง)?(?:อะไร|ก็ได้|หน่อย|ที|ให้|มา|สัก|เรื่อง|เล่ม|ดีๆ|ดี ๆ|น่าอ่าน|บ้าง|ด้วย|ได้ไหม|ได้มั้ย|\s)*$/,
  // "มีอะไรแนะนำไหม", "อ่านอะไรดี", "มีเรื่องอะไรน่าอ่านบ้าง"
  /^(?:(?:มี|ควร|จะ)?(?:อ่าน|หนังสือ|เรื่อง)+อะไร(?:น่าอ่าน|แนะนำ|ดี)|มีอะไร(?:น่าอ่าน|แนะนำ))(?:บ้าง|ไหม|มั้ย|หน่อย|\s)*$/,
  /^(?:please |can you |could you )?(?:recommend|suggest)(?: me)? (?:something|anything|a book|a series|some books|a few books)(?: good)?(?: to read)?(?: please)?$/i,
  /^what should i read(?: next)?$/i,
  /^(?:any|got any|do you have any) recommendations$/i,
]

/**
 * The visitor asks for a recommendation and says nothing about what they like ("แนะนำอะไรก็ได้",
 * "recommend something"). Deliberately narrow: the whole message has to be that request, so a genre, a
 * title or a format in it leaves the message to the model.
 */
export function looksLikeOpenRecommendation(text: string): boolean {
  let t = text.trim()
  for (let i = 0; i < 3; i++) t = t.replace(/[\s.!?…~]+$/u, '').replace(/(?:ครับ|ค่ะ|คะ|นะ|จ้า|จ้ะ|สิ|ผม)$/u, '')
  return t.length > 0 && t.length <= 60 && OPEN_ASKS.some((re) => re.test(t))
}

const DAY = 86_400_000
const dayOf = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)

/**
 * "Still active": the newest dated book of the series is no older than twelve months. A date after
 * today is an announced volume; one more than a year ahead is treated as a placeholder, not a plan.
 */
export function isActive(latest: string | null | undefined, today: string): boolean {
  if (!latest) return false
  const d = dayOf(latest)
  const now = dayOf(today)
  return Number.isFinite(d) && d >= now - 365 * DAY && d <= now + 365 * DAY
}

/** Dated, and nothing within twelve months of today. A series without a date is unknown, not old. */
export const isOlder = (latest: string | null | undefined, today: string): boolean => !!latest && Number.isFinite(dayOf(latest)) && !isActive(latest, today)

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "ส.ค. 2569" (Buddhist era) or "Aug 2026". */
export function monthYear(iso: string, lang: Lang): string {
  const year = Number(iso.slice(0, 4))
  const month = Number(iso.slice(5, 7)) - 1
  return lang === 'th' ? `${TH_MONTHS[month] ?? ''} ${year + 543}`.trim() : `${EN_MONTHS[month] ?? ''} ${year}`.trim()
}

/** A count of readers is only ever shown from this many up (series_popularity returns 0 below it). */
export const MIN_READERS_SHOWN = 5
/** A run is called out as long from this many regular volumes. */
const LONG_RUN = 10

/**
 * The facts behind a series' quality, strongest first, as short phrases in the visitor's language.
 * Each phrase states a catalog fact and nothing more: no "popular", "best-selling", "ดัง", "ขายดี".
 */
export function qualityFacts(s: QualitySignals, latest: string | null | undefined, today: string, lang: Lang, max = 2): string[] {
  const th = lang === 'th'
  const parts = qualityParts(s)
  const facts: [number, string][] = []
  if (s.readers !== null && s.readers >= MIN_READERS_SHOWN) {
    facts.push([parts.readers, th ? `อยู่บนชั้นของผู้อ่าน ${s.readers} คน` : `on ${s.readers} readers' shelves`])
  }
  if (s.specials > 0) facts.push([parts.specials, th ? `มีฉบับพิเศษ ${s.specials} แบบ` : `${s.specials} special edition${s.specials === 1 ? '' : 's'}`])
  if (s.merch > 0) facts.push([parts.merch, th ? `มีสินค้า ${s.merch} รายการ` : `${s.merch} merchandise item${s.merch === 1 ? '' : 's'}`])
  if (s.volumes >= LONG_RUN) facts.push([parts.volumes, th ? `ออกแล้ว ${s.volumes} เล่ม` : `${s.volumes} volumes so far`])
  if (s.active && latest) {
    const when = monthYear(latest, lang)
    const announced = latest.slice(0, 10) > today
    facts.push([
      parts.active,
      announced ? (th ? `มีเล่มกำหนดออก ${when}` : `a volume is due ${when}`) : th ? `ยังออกต่อเนื่อง, ล่าสุด ${when}` : `still coming out, latest ${when}`,
    ])
  }
  return facts
    .sort((a, b) => b[0] - a[0])
    .slice(0, max)
    .map(([, text]) => text)
}
