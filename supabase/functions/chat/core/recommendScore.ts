// How `recommend` orders its picks beyond relevance: one "quality" number per series, from facts the
// catalog records. There are no ratings, reviews or sales figures in the catalog, so nothing here may be
// worded as popularity: the reasons state the fact itself ("4 special editions"), never "popular".
import type { Lang } from './util.ts'

/** The facts quality is computed from. */
export interface QualitySignals {
  /** Special, limited, exclusive and boxset books of the series. */
  specials: number
  /** Merchandise items of the series. */
  merch: number
  /** Regular volumes. */
  volumes: number
  /** A volume published, or announced, within twelve months of today. */
  active: boolean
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
  return {
    readers: w.readers * curve(s.readers ?? 0, FULL.readers),
    specials: w.specials * curve(s.specials, FULL.specials),
    volumes: w.volumes * curve(s.volumes, FULL.volumes),
    active: s.active ? w.active : 0,
    merch: w.merch * curve(s.merch, FULL.merch),
  }
}

/** Quality in [0, 1]: never decreases when any signal grows. */
export function quality(s: QualitySignals): number {
  const p = qualityParts(s)
  return Math.min(1, p.readers + p.specials + p.volumes + p.active + p.merch)
}

/**
 * What quality may add to a score. Relevance moves in whole steps (1 per shared genre, 3 for the same
 * author), so anything under 1 reorders series of equal relevance and never lifts a series that matches
 * fewer of the asked genres over one that matches more.
 */
export const QUALITY_SPAN = 0.9

export const finalScore = (relevance: number, q: number) => relevance + QUALITY_SPAN * q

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
