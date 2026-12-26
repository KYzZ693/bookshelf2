// The `recommend` tool: finds candidate series for an ask, scores how well each one fits (recommendScore.ts)
// and picks up to six. What the visitor was shown or turned down is applied here, in code: the model is never
// asked to remember it.
import type { ChatCard } from '../../_shared/chat-contract.ts'
import type { MatchValues, QualitySignals, Rankable, TasteProfile } from './recommendScore.ts'
import {
  genreCoverage,
  genreTaste,
  genreWeights,
  isActive,
  isFormatGenre,
  isOlder,
  MATCH_WEIGHTS,
  matchOf,
  nameKey,
  percentile,
  quality,
  qualityFacts,
  requestFit,
  rotation,
  selectPicks,
  tasteFit,
  tasteProfile,
} from './recommendScore.ts'
import { fail, GOOD_MATCH, resolveGenres, resolvePublisher, seriesCard, soft, strength } from './toolkit.ts'
import type { GenreRow, NotableSeries, SeriesHitRow, SeriesOverviewRow, SeriesSignalRow, ToolContext, ToolOutcome } from './types.ts'
import type { Lang } from './util.ts'
import { clip, compact, fold } from './util.ts'

export interface RecommendInput {
  like: string[]
  genres: string[]
  item_type: string | null
  completed_only: boolean
  max_volumes: number | null
  publisher: string | null
}

/** Why a series is relevant to what was asked. Worded for the model in English and for the card in the visitor's language. */
interface Fit {
  kind: 'author' | 'illustrator' | 'genre'
  /** The shared genre(s) or the creator's name. */
  label: string | null
  /** The liked title it shares that with, when the site's recommendations said so. */
  like: string | null
}

interface Candidate {
  id: string
  publisherId: string | null
  /** From the site's get_recommendations. null when it did not name this series. */
  rec: { kind: Fit['kind']; label: string | null; like: string | null; score: number } | null
  /** Under how many of the asked genres the browse found it. Chooses the pool only; the score counts the genres again from the series itself. */
  hits: number
}

/** How many candidates have their scoring columns read (three requests of 150 ids, side by side). */
const POOL = 450
/** A name credited on more series than this is not treated as an author: see the seeds in recommend. */
const COMMON_CREDIT = 8
/** With no preference at all, this many of the catalog's series with special editions or merchandise are candidates. */
const OPEN_NOTABLE = 300
/** Series read to learn a visitor's taste: this many of each kind (one request of at most 150 ids). */
const TASTE_ROWS = 40
/** Saying "I like this" is a clearer sign than owning a volume. */
const TASTE_WEIGHT = { owned: 1, said: 2 } as const
/** A series the story comparison has no data for: "cannot tell" on its scale. */
const STORY_UNKNOWN = 0.5
/** "An old one": the newest volume the catalog has came out at least this many years ago. */
const OLD_YEARS = 8
/** More genres than this are not browsed for a liked title. */
const SEED_GENRES = 3

function fitText(fit: Fit, lang: Lang): string {
  const label = fit.label ?? ''
  if (lang === 'th') {
    if (fit.kind === 'genre') return `แนว ${label}`.trim() + (fit.like ? ` เหมือน ${fit.like}` : '')
    const who = fit.kind === 'author' ? 'ผู้แต่ง' : 'นักวาด'
    return (fit.like ? `${who}คนเดียวกับ ${fit.like}` : `${who}คนเดียวกัน`) + (label ? ` (${label})` : '')
  }
  if (fit.like) return fit.kind === 'genre' ? `shares the genre ${label}`.trim() + ` with ${fit.like}` : `same ${fit.kind}` + (label ? ` (${label})` : '') + ` as ${fit.like}`
  return fit.kind === 'genre' ? `genre${label.includes(',') ? 's' : ''}: ${label}` : `same ${fit.kind}` + (label ? ` (${label})` : '')
}

/** An optional read is not waited for longer than this: a reply in time matters more than a finer order. */
const OPTIONAL_WAIT_MS = 1500

/**
 * Optional reads (signals that only refine the order): a failure, or an answer that takes too long,
 * means "not available", never a failed or a slow reply.
 */
async function quiet<T>(promise: Promise<T>, fallback: T, waitMs = OPTIONAL_WAIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), waitMs)))])
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// The liked title
// ---------------------------------------------------------------------------
/** Titles of side books: short stories, prologues, guides, art books, film comics. */
const SIDE_BOOK =
  /โหมโรง|ตอนสั้น|เรื่องสั้น|ภาคพิเศษ|ภาคเสริม|ฉบับพิเศษ|เดอะมูฟวี่|แสตมปิด|ลายดอกไม้|\b(?:short stor(?:y|ies)|side stor(?:y|ies)|gaiden|spin-?off|prologue|anthology|guide ?book|fan ?book|quiz ?book|art ?(?:book|works?)|illustrations?|color walk|starter set|anime comics|sticky note|the movie|before the fall|lost girls)\b/i

const squash = (s: string) => fold(s).replace(/ /g, '')

/** Whether this row is a side book of what was named, and not the thing itself. */
export function isSideBook(hit: SeriesHitRow, row: SeriesOverviewRow | undefined, asked: string): boolean {
  if (squash(hit.title) === squash(asked) || SIDE_BOOK.test(asked)) return false
  if (hit.series_type === 'artbook' || hit.series_type === 'other') return true
  return SIDE_BOOK.test(hit.title) || !!row?.genre_names.some((g) => /^(?:short stories|รวมเรื่องสั้น|fanbook)$/i.test(g))
}

/** The rows of a title search that are the named title or belong to it. Its score alone misses "SPYxFAMILY" for "Spy x Family". */
const belongs = (hit: SeriesHitRow, asked: string) => {
  const a = squash(asked)
  return strength(hit) >= GOOD_MATCH || (a.length >= 5 && squash(hit.title).includes(a))
}

/** The main series among them: no side book, the exact title, then the one with the most volumes. */
export function mainSeries(hits: SeriesHitRow[], rows: Map<string, SeriesOverviewRow>, asked: string): SeriesHitRow {
  const best = Math.max(...hits.map(strength))
  const rank = (h: SeriesHitRow) => {
    const o = rows.get(h.series_id)
    return [
      isSideBook(h, o, asked) ? 0 : 1,
      squash(h.title) === squash(asked) ? 1 : 0,
      // Far weaker matches only come next, however long they run. A squashed match is as good as the best.
      strength(h) >= best - 0.15 || squash(h.title).includes(squash(asked)) ? 1 : 0,
      o?.regular_volume_count ?? 0,
    ]
  }
  return hits.reduce((x, y) => {
    const a = rank(x)
    const b = rank(y)
    const i = a.findIndex((v, k) => v !== b[k])
    return i >= 0 && b[i] > a[i] ? y : x
  })
}

// ---------------------------------------------------------------------------
// recommend
// ---------------------------------------------------------------------------
const TYPE_TH: Record<string, string> = { manga: 'มังงะ', light_novel: 'ไลท์โนเวล', novel: 'นิยาย', artbook: 'อาร์ตบุ๊ก', other: 'อื่นๆ' }

export async function recommend(input: RecommendInput, ctx: ToolContext): Promise<ToolOutcome> {
  const th = ctx.lang === 'th'
  const before = ctx.wantOlder ? `${Number(ctx.today.slice(0, 4)) - OLD_YEARS}${ctx.today.slice(4)}` : null
  const pub = await resolvePublisher(ctx, input.publisher)
  if (pub.error) return pub.error
  const gen = await resolveGenres(ctx, input.genres)
  if (gen.error) return gen.error

  // Seeds: the titles the visitor likes, when the catalog has them.
  const seeds: { hit: SeriesHitRow; side: boolean; asked: string }[] = []
  /** The liked title's other editions and side stories -> the seed they belong to. */
  const family = new Map<string, string>()
  const missing: string[] = []
  const likes = [...new Set(input.like.map((x) => clip(x, 100) ?? '').filter((x) => x.length >= 2))].slice(0, 3)
  // A search that timed out is not "not in the catalog": it is tried once more, and then reported as what it is.
  const found = await Promise.all(
    likes.map(async (asked) => {
      const look = () => soft<SeriesHitRow[] | null>(ctx.db.searchSeries(asked, {}, 8), null)
      const hits = (await look()) ?? (await look())
      return { asked, hits: hits && hits.filter((h) => belongs(h, asked)) }
    }),
  )
  const unread = found.filter((x) => x.hits === null).map((x) => x.asked)
  if (unread.length === likes.length && likes.length && !gen.rows.length) return fail('The catalog took too long to look up the liked title. Try once more.')
  const relatedIds = [...new Set(found.flatMap((x) => (x.hits ?? []).map((h) => h.series_id)))]
  const related = new Map((relatedIds.length ? await soft(ctx.db.seriesOverviews(relatedIds), []) : []).map((o) => [o.id, o]))
  for (const { asked, hits } of found) {
    if (!hits) continue
    if (!hits.length) {
      missing.push(asked)
      continue
    }
    const hit = mainSeries(hits, related, asked)
    if (!seeds.some((s) => s.hit.series_id === hit.series_id)) seeds.push({ hit, side: isSideBook(hit, related.get(hit.series_id), asked), asked })
    for (const h of hits) if (h !== hit) family.set(h.series_id, hit.series_id)
  }
  const seedIds = seeds.map((s) => s.hit.series_id)
  const seedRows = seedIds.map((id) => related.get(id)).filter((o): o is SeriesOverviewRow => !!o)
  const allSeedGenres = [...new Set(seedRows.flatMap((o) => o.genre_names))]
  // "Short Stories" says how the liked book is printed, not what it is about. It only counts when nothing else is recorded.
  const storyGenres = allSeedGenres.filter((g) => !isFormatGenre(g))
  const seedGenres = storyGenres.length ? storyGenres : allSeedGenres
  const seedAuthors = new Set(seedRows.flatMap((o) => o.author_names))
  // A name credited on many series is a label or a magazine entered as an author, not a person (the
  // catalog has "Shogakukan" on dozens of series): sharing it is not "the same author".
  if (seedAuthors.size) {
    const reach = await quiet(ctx.db.authorReach([...seedAuthors].slice(0, 30)), new Map<string, number>())
    for (const [name, series] of reach) if (series > COMMON_CREDIT) seedAuthors.delete(name)
  }
  const seedAuthorKeys = new Set([...seedAuthors].map(nameKey))

  if (missing.length && !seeds.length && !gen.rows.length) {
    return {
      result: {
        items: [],
        not_in_catalog: missing,
        note: 'The titles the visitor likes are not in the catalog, so nothing can be matched to them. Call recommend again with the genres those titles belong to.',
      },
    }
  }

  const candidates = new Map<string, Candidate>()
  const candidate = (id: string, publisherId: string | null = null): Candidate => {
    let c = candidates.get(id)
    if (!c) candidates.set(id, (c = { id, publisherId, rec: null, hits: 0 }))
    c.publisherId ??= publisherId
    return c
  }

  // 1. The site's own recommendation function, seeded with the liked series (and the visitor's shelf when signed in).
  const personal = !seedIds.length && !gen.rows.length && !!ctx.userId
  if (seedIds.length || personal) {
    const recs = await soft(ctx.db.recommendations(seedIds, 48), null)
    for (const r of recs ?? []) {
      if (r.reason !== 'author' && r.reason !== 'illustrator' && r.reason !== 'genre') continue
      if (seedIds.length && (!r.reason_series_id || !seedIds.includes(r.reason_series_id))) continue
      if (r.reason === 'genre' && r.reason_label && isFormatGenre(r.reason_label) && storyGenres.length) continue
      const c = candidate(r.series_id)
      const score = Number(r.score || 0)
      if (!c.rec || score > c.rec.score) c.rec = { kind: r.reason, label: clip(r.reason_label, 60), like: clip(r.reason_series_title, 60), score }
    }
  }

  // 2. Browse by genre: the asked genres, or the liked series' own genres. Side by side with it, the
  //    catalog's series that have special editions or merchandise (the two quality signals that can be
  //    read for the whole catalog cheaply), so that the best of a large genre is not left to chance.
  let genreRows = gen.rows
  const allGenres = genreRows.length || seedGenres.length || ctx.taste || ctx.userId ? await ctx.db.genres() : []
  const weight = genreWeights(allGenres)
  if (!genreRows.length && seedGenres.length) {
    // Of a long genre list the rarest say the most about the liked series (equal weights keep the catalog's order).
    genreRows = seedGenres
      .map((n) => allGenres.find((g) => g.name === n))
      .filter((g): g is GenreRow => !!g)
      .sort((a, b) => weight(b.name) - weight(a.name))
      .slice(0, SEED_GENRES)
  }
  const wantedGenres = genreRows.map((g) => g.name)
  const narrowed = !!input.item_type || !!pub.row
  const noPreference = !genreRows.length && !candidates.size
  const browse = genreRows.length > 0 || narrowed || noPreference
  // One genre is read up to 3,000 series deep, two 2,000 each, more 1,000 each: at most five requests.
  const limit = genreRows.length ? Math.max(1, Math.min(3, Math.floor(4 / genreRows.length))) * 1000 : narrowed ? 1000 : 150
  const [rows, notable, rejected, ownedIds] = await Promise.all([
    browse ? ctx.db.browseSeries({ genreIds: genreRows.map((g) => g.id), itemType: input.item_type, publisherId: pub.row?.id ?? null, limit: before && !genreRows.length ? 1000 : limit, ...(before ? { before } : {}) }) : Promise.resolve([]),
    quiet(ctx.db.notableSeries(), new Map<string, NotableSeries>()),
    rejectedSeries(ctx),
    ctx.userId ? soft(ctx.db.ownedSeriesIds(), []) : Promise.resolve([]),
  ])
  for (const r of rows) candidate(r.id, r.publisher_id).hits += r.genre_hits
  const early = (id: string) => {
    const n = notable.get(id)
    return n ? quality({ specials: n.specials, merch: n.merch, volumes: 0, active: null, readers: null }) : 0
  }
  /** Half by what they have to show, half by the day's rotation, so that a series without special editions gets its turn. */
  const mixed = <T extends { id: string }>(list: T[]): T[] => {
    const best = [...list].sort((x, y) => early(y.id) - early(x.id) || rotation(y.id, ctx.today) - rotation(x.id, ctx.today))
    const turn = [...list].sort((x, y) => rotation(y.id, ctx.today) - rotation(x.id, ctx.today))
    return [...new Set(best.flatMap((x, i) => [x, turn[i]]))]
  }
  if (noPreference && !narrowed) {
    // Nothing was asked for: next to the newest series, consider ones the catalog has something to show for.
    for (const { id } of mixed([...notable.keys()].map((id) => ({ id }))).slice(0, OPEN_NOTABLE)) candidate(id)
  }

  for (const id of seedIds) candidates.delete(id)
  // Kept aside, not forgotten: when nothing is left, the reply has to say why.
  const turnedDown: Candidate[] = []
  const alreadyOwned: Candidate[] = []
  const owned = new Set(ownedIds)
  for (const c of [...candidates.values()]) {
    if (!rejected.has(c.id) && !owned.has(c.id)) continue
    candidates.delete(c.id)
    ;(rejected.has(c.id) ? turnedDown : alreadyOwned).push(c)
  }

  // Story similarity, for every candidate before the pool is cut: it can be what makes one worth reading.
  const words = clip(ctx.storyWords, 400)
  let stories = new Map<string, number>()
  if (ctx.storySimilarity && candidates.size && (seedIds.length || words)) {
    const similarity = ctx.storySimilarity
    // Inside an async function, so that one that throws before returning a promise is caught too.
    stories = await quiet((async () => similarity({ seedSeriesIds: seedIds, words }, [...candidates.keys()]))(), stories)
  }
  const hasStories = [...candidates.keys()].some((id) => stories.has(id))
  const storyOf = (id: string) => (hasStories ? (stories.get(id) ?? STORY_UNKNOWN) : null)

  // 3. The pool: the most relevant candidates, publishers taking turns among equals so that a house with many
  //    special editions does not fill it. Their scoring columns are read in one go, with the readers' counts.
  const byPublisher = new Map<string, Candidate[]>()
  const level = (c: Candidate) => c.hits + (c.rec ? 2 : 0) + Math.round(4 * (storyOf(c.id) ?? 0)) / 2
  for (const c of candidates.values()) {
    const key = `${level(c)}|${c.publisherId ?? ''}`
    byPublisher.set(key, [...(byPublisher.get(key) ?? []), c])
  }
  const pool = [...byPublisher.values()]
    .flatMap((list) => mixed(list).map((c, turn) => ({ id: c.id, level: level(c), turn })))
    .sort((x, y) => y.level - x.level || x.turn - y.turn)
    .slice(0, before ? 2 * POOL : POOL)
    .map((x) => x.id)
  const readTaste = tasteRows(ctx, ownedIds, wantedGenres)
  let signals: SeriesSignalRow[] = []
  let readers: Map<string, number> | null = null
  let feedback: Map<string, number> | null = null
  if (pool.length) {
    ;[signals, readers, feedback] = await Promise.all([
      soft(ctx.db.seriesSignals(pool), []),
      quiet(ctx.db.seriesPopularity(pool), null),
      quiet(ctx.db.feedbackAdjustments(pool), null),
    ])
    // The wide read timed out: score the first forty from their full rows, as before.
    if (!signals.length) signals = await soft(ctx.db.seriesOverviews(pool.slice(0, 40)), [])
  }
  const taste = await readTaste

  // "Other publishers" than those of the cards just shown.
  const lastHouses = new Set(ctx.otherHousesThan?.length ? (await soft(ctx.db.seriesSignals(ctx.otherHousesThan), [])).map((o) => o.publisher_id) : [])
  const avoid = new Set(ctx.avoidGenres ?? [])
  const passes = (o: SeriesSignalRow, completedOnly: boolean) =>
    !o.genre_names.some((g) => avoid.has(g)) &&
    !lastHouses.has(o.publisher_id) &&
    (!before || (!!o.latest_publication_date && o.latest_publication_date < before)) &&
    o.regular_volume_count + o.special_volume_count > 0 &&
    (!input.item_type || o.series_type === input.item_type) &&
    (!pub.row || o.publisher_id === pub.row.id) &&
    (!completedOnly || o.completion_status === 'completed') &&
    (input.max_volumes === null || input.max_volumes === undefined || (o.regular_volume_count > 0 && o.regular_volume_count <= input.max_volumes))

  // 4. The score. What is measured is decided once for the whole answer, so that its scores can be compared.
  const factsOf = (o: SeriesSignalRow): QualitySignals => ({
    specials: o.special_volume_count,
    merch: o.merchandise_count,
    volumes: o.regular_volume_count,
    active: o.latest_publication_date ? isActive(o.latest_publication_date, ctx.today) : null,
    readers: readers ? (readers.get(o.id) ?? 0) : null,
  })
  const qualityOf = new Map(signals.map((o) => [o.id, quality(factsOf(o))]))
  const houses = new Map<string, number[]>()
  for (const o of signals) houses.set(o.publisher_id ?? '', [...(houses.get(o.publisher_id ?? '') ?? []), qualityOf.get(o.id) ?? 0])

  const topRec = Math.max(0, ...[...candidates.values()].map((c) => c.rec?.score ?? 0))
  const shown = new Set((ctx.shown ?? []).flatMap((r) => (r.kind === 'series' ? [r.id] : r.seriesId ? [r.seriesId] : [])))
  const limits = [input.item_type, pub.row, input.max_volumes, input.completed_only || null].filter((x) => x !== null && x !== undefined).length

  const score = (completedOnly: boolean) =>
    signals.flatMap((o) => {
      const c = candidates.get(o.id)
      if (!c || !passes(o, completedOnly)) return []
      const shared = wantedGenres.filter((g) => o.genre_names.includes(g))
      const author = o.author_names.find((a) => seedAuthorKeys.has(nameKey(a))) ?? null
      const like = seedIds.length === 1 ? clip(seeds[0].hit.title, 60) : (c.rec?.like ?? null)
      // A creator says more than a genre, and the genres are read from the series itself.
      const fit: Fit | null =
        c.rec && c.rec.kind !== 'genre'
          ? { kind: c.rec.kind, label: c.rec.label, like: c.rec.like }
          : author
            ? { kind: 'author', label: author, like: null }
            : shared.length
              ? { kind: 'genre', label: shared.slice(0, 3).join(', '), like: gen.rows.length ? null : like }
              : c.rec && { kind: c.rec.kind, label: c.rec.label, like: c.rec.like }
      // The only wish a pick can miss is "finished": the others are filters.
      const met = limits ? (limits - (input.completed_only && !completedOnly ? 1 : 0)) / limits : null
      const request = requestFit({
        genres: wantedGenres.length ? genreCoverage(wantedGenres, o.genre_names, weight) : null,
        // Counted for every "like X", even when the catalog knows no creator of X: sharing one broad genre
        // must not read as a near-perfect likeness only because nothing else is recorded.
        creator: seedIds.length ? (author || c.rec?.kind === 'author' ? 1 : c.rec?.kind === 'illustrator' ? 0.7 : 0) : null,
        site: seedIds.length && topRec > 0 ? (c.rec?.score ?? 0) / topRec : null,
        story: storyOf(o.id),
        limits: met,
      })
      // Nothing of the ask is met: not a weak pick, no pick. (Unless that is because the only wish had to be ignored.)
      if (request === 0 && completedOnly === input.completed_only) return []
      const facts = factsOf(o)
      const q = qualityOf.get(o.id) ?? 0
      const rank = percentile(q, houses.get(o.publisher_id ?? '') ?? [])
      const learned = feedback?.get(o.id) ?? 0
      const values: MatchValues = {
        request,
        taste: taste ? tasteFit(taste, o, weight) : null,
        // What readers said about earlier suggestions moves this part by at most half of it, inside its own range, so
        // the parts still add up to the score.
        catalog: Math.max(0, Math.min(1, rank + learned / 10)),
        fresh: ctx.shown ? (shown.has(o.id) ? 0 : 1) : null,
      }
      const match = matchOf(values, {
        request: clip([requestNote(shared, fit, th), input.item_type ? (th ? (TYPE_TH[input.item_type] ?? input.item_type) : input.item_type.replace('_', ' ')) : null, pub.row?.name].filter(Boolean).join(' · '), 110),
        taste: taste ? tasteNote(taste, o, th) : null,
        catalog: [
          clip(qualityFacts(facts, o.latest_publication_date, ctx.today, ctx.lang).join(' · '), 80) ?? (th ? 'เทียบกับเรื่องอื่นของสำนักพิมพ์เดียวกัน' : "compared with the same publisher's other series"),
          learned ? (th ? 'ปรับตามฟีดแบ็กเรื่องคำแนะนำ' : 'adjusted by feedback on suggestions') : null,
        ]
          .filter(Boolean)
          .join(' · '),
        fresh: shown.has(o.id) ? (th ? 'แนะนำไปแล้วในแชทนี้' : 'already shown in this chat') : th ? 'ยังไม่เคยแนะนำในแชทนี้' : 'not shown in this chat yet',
      })
      const present = (Object.keys(values) as (keyof MatchValues)[]).filter((k) => values[k] !== null)
      const share = (keys: (keyof MatchValues)[]) => {
        const total = keys.reduce((n, k) => n + MATCH_WEIGHTS[k], 0)
        return total ? keys.reduce((n, k) => n + MATCH_WEIGHTS[k] * (values[k] ?? 0), 0) / total : 0
      }
      const item: Rankable = {
        id: o.id,
        publisher: o.publisher_id ?? '',
        fit: share(present.filter((k) => k === 'request' || k === 'taste')),
        // The score on the card decides the order, so that a list never looks out of order.
        score: match ? match.score : 100 * share(present),
        shown: shown.has(o.id),
        older: isOlder(o.latest_publication_date, ctx.today),
        seldom: rank < 0.5,
        family: family.get(o.id) ?? null,
        sameCreator: !!author || (seedIds.length > 0 && c.rec?.kind === 'author'),
      }
      return [{ ...item, o, why: fit, match, facts, relevance: request ?? 0, quality: q, catalog: rank, taste: values.taste }]
    })

  /** How many of the series kept aside would have fitted. Asked only when there is nothing (else) to show. */
  const wouldFit = async (aside: Candidate[], completedOnly: boolean) =>
    aside.length ? (await soft(ctx.db.seriesSignals(aside.slice(0, 150).map((c) => c.id)), [])).filter((o) => passes(o, completedOnly)).length : 0

  let scored = score(input.completed_only)
  let completedIgnored = false
  let refusedFits = 0
  let ownedFits = 0
  if (!scored.length) {
    ;[refusedFits, ownedFits] = await Promise.all([wouldFit(turnedDown, input.completed_only), wouldFit(alreadyOwned, input.completed_only)])
    if (input.completed_only && !refusedFits && !ownedFits) {
      scored = score(false)
      completedIgnored = scored.length > 0
    }
  }
  const chosen = selectPicks(scored, { today: ctx.today, spread: !pub.row })

  // Only the picks need their titles, covers and publisher names.
  const overviews = chosen.length ? await soft(ctx.db.seriesOverviews(chosen.map((x) => x.o.id)), []) : []
  const byId = new Map(overviews.map((o) => [o.id, o]))
  const picked = chosen.flatMap((x) => {
    const o = byId.get(x.o.id)
    if (!o) return []
    const facts = qualityFacts(x.facts, x.o.latest_publication_date, ctx.today, ctx.lang)
    const line = clip([x.why ? fitText(x.why, ctx.lang) : null, ...facts].filter(Boolean).join(' · '), 110)
    return [{ ...x, o, why: x.why ? fitText(x.why, 'en') : null, facts: facts.join(' · ') || null, line }]
  })

  const notes: string[] = []
  if (before && picked.length) notes.push(`Old series were asked for: the newest volume of each of these came out at least ${OLD_YEARS} years ago in Thailand. That is all the catalog knows: do not call them classics or famous, and do not say they are still running.`)
  if (lastHouses.size && picked.length) notes.push('Other publishers were asked for: none of these is from a publisher of the last list.')
  if (missing.length) notes.push(`Not in the catalog, so not used as a reference: ${missing.join(', ')}.`)
  if (unread.length) notes.push(`Could not be looked up in time, so not used: ${unread.join(', ')}.`)
  for (const s of seeds) if (s.side) notes.push(`For "${s.asked}" the catalog's closest entry is a side book, "${clip(s.hit.title, 80)}"; its genres were used.`)
  if (completedIgnored) {
    notes.push('No matching series is marked as completed: the catalog rarely records completion status, so these results ignore that wish. Say so; do not present them as finished series.')
  }
  if (noPreference && !personal && !narrowed && !seeds.length && picked.length) {
    notes.push('No preference was given; these are series their publishers have the most to show for (special editions, merchandise, a long run, recent volumes). Ask what the visitor likes for better picks.')
  }
  if (picked.length && picked.every((x) => x.shown)) notes.push('All of these were already shown in this conversation: nothing new fits as well. Say so, and ask for one more wish.')
  if (!picked.length) {
    notes.push(
      refusedFits
        ? `The visitor already turned down everything that fits (${refusedFits} series). Say so and name none of them again. Ask one short question that opens the search: another genre, format or length.`
        : ownedFits
          ? `The visitor already owns everything that fits (${ownedFits} series). Say so, and ask for one wish to change.`
          : seeds.length && !wantedGenres.length
            ? 'The catalog has this title but records no genre for it, so nothing can be matched to it. Call recommend again with the genres it belongs to.'
            : 'Nothing in the catalog fits all of these wishes. Loosen one (for example the volume limit or the publisher).',
    )
  }

  const scoredList = picked.some((x) => x.match)
  const result = compact({
    based_on: compact({
      like: seeds.map((s) => clip(s.hit.title, 100)),
      genres: wantedGenres,
      item_type: input.item_type,
      publisher: pub.row?.name,
      max_volumes: input.max_volumes,
      completed_only: input.completed_only && !completedIgnored ? true : null,
    }),
    everything_turned_down: !picked.length && refusedFits ? true : null,
    items: picked.map(({ o, why, facts, match, shown: seen }) =>
      compact({
        id: o.id,
        title: clip(o.title, 140),
        original_title: clip(o.original_title, 140),
        type: o.series_type,
        status: o.completion_status,
        publisher: o.publisher_name,
        regular_volumes: o.regular_volume_count,
        genres: o.genre_names.slice(0, 4),
        authors: o.author_names.slice(0, 2),
        match: match?.score,
        why,
        facts,
        already_shown: seen ? true : null,
        path: `/series/${o.id}`,
      }),
    ),
    note: notes.join(' ') || null,
    score_meaning: scoredList ? '"match" (0-100) says how well a series fits this request. It is not a rating of the book.' : null,
    order: picked.length
      ? `${scoredList ? 'Best fit first' : 'No score: nothing was asked for'}. "facts" are catalog facts${readers ? " (with readers' shelves)" : ''}; repeat them only as written. There are no ratings or sales: never call a pick popular, best-selling, famous, ดัง or ขายดี.`
      : null,
    // The cards carry the list: without this line a small model writes every item out again.
    reply_hint: picked.length > 2 ? 'The visitor sees all of these as cards. Do not list them: say in a sentence or two what they have in common, and name at most two.' : null,
  })
  return {
    result: { ...result, items: result.items ?? [] },
    cards: picked.map(({ o, line, match }): ChatCard => {
      const card = seriesCard({ ...o, volumes: o.regular_volume_count })
      return { ...card, ...(line ? { subtitle: line } : {}), ...(match ? { match } : {}) }
    }),
    scores: picked.map((x) => ({ id: x.o.id, relevance: x.relevance, quality: x.quality, catalog: x.catalog, taste: x.taste })),
  }
}

// ---------------------------------------------------------------------------
// What the visitor said before
// ---------------------------------------------------------------------------
/** The series that must not come back: those turned down, and the series of every book turned down. */
async function rejectedSeries(ctx: ToolContext): Promise<Set<string>> {
  const out = new Set<string>()
  const unknown: string[] = []
  for (const r of ctx.rejected ?? []) {
    if (r.kind === 'series') out.add(r.id)
    else if (r.seriesId) out.add(r.seriesId)
    else unknown.push(r.id)
  }
  // A book card that did not say which series it is from: read it. Not optional, or a refusal could be lost.
  for (const b of await Promise.all(unknown.slice(0, 20).map((id) => soft(ctx.db.book(id), null)))) if (b) out.add(b.series_id)
  return out
}

/**
 * The visitor's taste, from their shelf, what they liked or disliked, and what they just turned down as the wrong
 * genre. Other refusals ("already read", "not the one") say nothing about taste.
 */
async function tasteRows(ctx: ToolContext, ownedIds: string[], asked: string[]): Promise<TasteProfile | null> {
  const refused = (ctx.rejected ?? []).filter((r) => r.reason === 'wrong_genre').map((r) => (r.kind === 'series' ? r.id : r.seriesId))
  const disliked = new Set([...refused, ...(ctx.taste?.disliked ?? [])].filter((x): x is string => !!x).slice(0, TASTE_ROWS))
  const liked = new Set((ctx.taste?.liked ?? []).filter((id) => !disliked.has(id)).slice(0, TASTE_ROWS))
  const owned = new Set(ownedIds.filter((id) => !disliked.has(id) && !liked.has(id)).slice(0, TASTE_ROWS))
  const ids = [...liked, ...disliked, ...owned]
  if (!ids.length) return null
  const rows = await quiet(ctx.db.seriesSignals(ids), [])
  const side = (from: Set<string>, weight: number) => rows.filter((r) => from.has(r.id)).map((row) => ({ row, weight }))
  return tasteProfile([...side(liked, TASTE_WEIGHT.said), ...side(owned, TASTE_WEIGHT.owned)], side(disliked, TASTE_WEIGHT.said), asked)
}

function requestNote(shared: string[], fit: Fit | null, th: boolean): string | null {
  const genres = shared.length ? `${th ? 'แนว' : 'genre'} ${shared.join(', ')}` : null
  return [genres, fit && fit.kind !== 'genre' ? fitText(fit, th ? 'th' : 'en') : null].filter(Boolean).join(' · ') || null
}

function tasteNote(taste: TasteProfile, o: SeriesSignalRow, th: boolean): string {
  if (taste.disliked.has(o.id)) return th ? 'คุณเคยบอกว่าไม่ใช่เรื่องนี้' : 'you turned this one down before'
  if (o.author_names.some((a) => taste.likedAuthors.has(nameKey(a)))) return th ? 'ผู้แต่งเดียวกับเรื่องที่คุณชอบหรือมีอยู่' : 'an author you like or own'
  const felt = o.genre_names.filter((g) => !isFormatGenre(g)).map((g) => ({ g, v: genreTaste(taste, g) }))
  const names = (sign: number) => felt.filter((x) => x.v * sign > 0).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 2).map((x) => x.g).join(', ')
  const good = names(1)
  if (good) return th ? `ใกล้กับเรื่องที่คุณชอบหรือมีอยู่: ${good}` : `close to series you like or own: ${good}`
  const bad = names(-1)
  if (bad) return th ? `แนวที่คุณเคยไม่เอา: ${bad}` : `a genre you turned down: ${bad}`
  return th ? 'ยังไม่รู้ว่าคุณชอบแนวนี้ไหม' : 'nothing known about your taste for this yet'
}
