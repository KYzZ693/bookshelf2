// What happens before the model speaks: the search that the newest message calls for is run here, in code, or, after
// two answers that missed, one question is asked instead. Small models forget what was turned down and answer from
// memory; code does neither. Anything this file is not sure about is left to the model and its tools.
import type { ChatRejection, ChatRequest, ChatTurn } from '../../_shared/chat-contract.ts'
import { describesCover } from './describe.ts'
import type { Clues, Compare, Intent } from './intent.ts'
import { asksPlotOfThis, asksWhoMadeThis, askOne, checkReading, INTENT_NOTE, INTENT_SCHEMA, maybeRefusal, mergeClues, readAboutCards, readClues, readIntent, readPlotTitle, readTitle, readLengthDuel, readWhoTitle, says } from './intent.ts'
import type { ModelProvider, ModelSession, ModelToolCall } from './provider.ts'
import { looksLikeOpenRecommendation } from './recommendScore.ts'
import { mainSeries } from './recommend.ts'
import { GOOD_MATCH, hasEveryWord, soft, strength } from './toolkit.ts'
import type { ToolContext } from './tools.ts'
import { runTool } from './tools.ts'
import type { Lang } from './util.ts'
import { fold, isUuid } from './util.ts'

/** A recommendation and a description search show at most this many cards (the server is told ids, not which reply they were in). */
const CARDS_PER_REPLY = 6
/** Longest wait for the model's reading of the message; after it the reply goes on with what code read. */
export const INTENT_WAIT_MS = 12_000
/** Looking up a title named in a refused reply is not waited for longer than this. */
const NAMED_WAIT_MS = 1500

export type Plan =
  | { kind: 'model' }
  /** Run these tools now and let the model explain what they found. `note` goes into the first result. */
  | { kind: 'search'; calls: ModelToolCall[]; note: string | null }
  | { kind: 'ask'; text: string }

/** Added to the request context when the reply is left to the model although the visitor was not happy with the last one. */
export function refusalNote(intent: Intent): string | null {
  if (!intent.refusal || intent.refusal.more) return null
  if (intent.refusal.recheck) return 'The visitor says something in your last answer is wrong. Look the books of that answer up again with a tool (never search for the complaint itself), then say what is right. If the tool gives the same facts, say that this is what the catalog records.'
  return intent.family === 'other' ? 'The visitor turned down your last answer. Do not give it again: look for something else with a tool, or ask one short question about what they want.' : null
}

// ---------------------------------------------------------------------------
// What was turned down
// ---------------------------------------------------------------------------
const NAMED = /\*\*([^*\n]{2,90})\*\*|["“«]([^"”»\n]{2,90})["”»]/g

/**
 * Everything that must not come back: what the browser marked, and, when the visitor only typed the refusal, what the
 * refused replies showed or named. Cards travel without the reply they were in, so the newest six per refusal are
 * taken; an older card caught with them has been seen anyway.
 */
export async function turnedDown(request: ChatRequest, turns: ChatTurn[], intent: Intent, ctx: ToolContext): Promise<ChatRejection[]> {
  const out = new Map<string, ChatRejection>()
  const add = (r: ChatRejection) => {
    const key = `${r.kind}:${r.id}`
    // Marked by hand and typed: whichever gives a reason wins.
    if (!out.get(key)?.reason) out.set(key, r)
  }
  for (const r of request.rejected ?? []) add(r)
  if (!intent.refused || intent.refusal?.recheck) return [...out.values()]

  const reason = intent.refusal?.reason
  for (const r of (request.shown ?? []).slice(0, CARDS_PER_REPLY * intent.refused)) add(reason ? { ...r, reason } : r)

  const own = fold(turns.filter((t) => t.role === 'user').map((t) => t.text).join('\n'))
  const replies = turns.filter((t) => t.role === 'assistant').slice(-intent.refused).map((t) => t.text)
  const names = new Set<string>()
  for (const text of replies) {
    for (const m of text.matchAll(/\/(series|book)\/([0-9a-f-]{36})/gi)) if (isUuid(m[2])) add({ kind: m[1].toLowerCase() as 'series' | 'book', id: m[2].toLowerCase(), ...(reason ? { reason } : {}) })
    // A title the visitor named themselves ("something like Frieren") is not one of the picks.
    for (const m of text.matchAll(NAMED)) {
      const name = (m[1] ?? m[2]).trim()
      if (!own.includes(fold(name))) names.add(name)
    }
  }
  const read = intent.refusal ? readTitle(turns[turns.length - 1].text) : null
  if (read) names.add(read)
  const look = async (name: string) => {
    const hit = (await ctx.db.searchSeries(name, {}, 1))[0]
    if (hit && strength(hit) >= GOOD_MATCH) add({ kind: 'series', id: hit.series_id, ...(reason ? { reason } : {}) })
  }
  if (names.size) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.allSettled([...names].slice(0, 4).map(look)), new Promise((resolve) => (timer = setTimeout(resolve, NAMED_WAIT_MS)))])
    clearTimeout(timer)
  }
  return [...out.values()]
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------
/** The records behind the last answer, read again: those of its cards that it named, or the first ones. */
async function recheckCalls(request: ChatRequest, turns: ChatTurn[], ctx: ToolContext): Promise<ModelToolCall[]> {
  const ids = [...new Set((request.shown ?? []).slice(0, CARDS_PER_REPLY).map((r) => (r.kind === 'series' ? r.id : r.seriesId)).filter((id): id is string => !!id))]
  if (!ids.length) return []
  const reply = fold(turns.filter((t) => t.role === 'assistant').at(-1)?.text ?? '')
  const titles = new Map((await soft(ctx.db.seriesOverviews(ids), [])).map((s) => [s.id, fold(s.title)]))
  const named = ids.filter((id) => titles.get(id) && reply.includes(titles.get(id)!))
  return (named.length ? named : ids).slice(0, 2).map((id, i) => ({ id: `routed_${i + 1}`, name: 'get_series', input: { series_id: id, focus: 'overview' } }))
}

/** The series of the newest cards, in the order they were shown. */
const newestSeries = (request: ChatRequest) =>
  [...new Set((request.shown ?? []).slice(0, CARDS_PER_REPLY).map((r) => (r.kind === 'series' ? r.id : r.seriesId)).filter((id): id is string => !!id))]

/** Which of the cards is the shortest or longest: counted, so it is not left to a model that compares numbers badly. */
async function compareCards(ids: string[], by: Compare, ctx: ToolContext, lang: Lang): Promise<string | null> {
  const found = new Map((await soft(ctx.db.seriesOverviews(ids), [])).map((o) => [o.id, o]))
  const rows = ids.map((id) => found.get(id)).filter((o) => !!o && o.regular_volume_count > 0) as { id: string; title: string; regular_volume_count: number }[]
  if (rows.length < 2) return null
  rows.sort((x, y) => (by === 'shortest' ? 1 : -1) * (x.regular_volume_count - y.regular_volume_count))
  const best = rows.filter((o) => o.regular_volume_count === rows[0].regular_volume_count)
  const next = rows[best.length]
  const link = (o: { id: string; title: string }) => `[${o.title.replace(/[[\]]/g, '')}](/series/${o.id})`
  const n = rows[0].regular_volume_count
  const names = best.slice(0, 3).map(link)
  if (lang === 'th') return `นับจากเล่มปกติที่มีในแคตตาล็อก ที่${by === 'shortest' ? 'สั้น' : 'ยาว'}ที่สุดคือ ${names.join(' กับ ')} มี ${n} เล่ม${best.length > 1 ? 'เท่ากัน' : ''}${next ? ` รองลงมาคือ ${link(next)} มี ${next.regular_volume_count} เล่ม` : ''}`
  const count = (k: number) => `${k} volume${k === 1 ? '' : 's'}`
  return `Going by the regular volumes in the catalog, the ${by} ${best.length > 1 ? 'are' : 'is'} ${names.join(' and ')} with ${count(n)}${best.length > 1 ? ' each' : ''}.${next ? ` Next is ${link(next)} with ${count(next.regular_volume_count)}.` : ''}`
}

export interface PlanInput {
  request: ChatRequest
  turns: ChatTurn[]
  intent: Intent
  ctx: ToolContext
  provider: ModelProvider
  session: ModelSession
  lang: Lang
  /** The catalog's publisher names. */
  houses: string[]
  signal?: AbortSignal
  waitMs?: number
  /** A tool is about to run: the visitor sees its status line. */
  status: (tool: string) => void
  log: (entry: Record<string, unknown>) => void
}

/** The model's reading of the message, checked; null when it is late, fails or makes no sense. */
async function askModel(p: PlanInput, said: string, note = INTENT_NOTE) {
  if (!p.session.extract) return null
  const late = new AbortController()
  const stop = () => late.abort()
  p.signal?.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, p.waitMs ?? INTENT_WAIT_MS)
  const started = Date.now()
  let ok = false
  try {
    const reading = checkReading(await p.session.extract({ note, schema: INTENT_SCHEMA, signal: late.signal }), said, p.houses)
    ok = reading !== null
    return reading
  } catch {
    if (p.signal?.aborted) throw new Error('aborted')
    return null
  } finally {
    clearTimeout(timer)
    p.signal?.removeEventListener('abort', stop)
    p.log({ at: 'intent', ok, ms: Date.now() - started })
  }
}

const recommendCall = (c: Clues): ModelToolCall => ({
  id: 'routed_1',
  name: 'recommend',
  input: { like: c.like, genres: c.genres, item_type: c.itemType, completed_only: c.completedOnly, max_volumes: c.maxVolumes, publisher: c.publisher },
})

/** Decides what runs before the model's first turn, and sets on `ctx` what every tool of this reply must leave out. */
export async function planReply(p: PlanInput): Promise<Plan> {
  const { ctx, provider, session, turns, lang } = p
  const canDescribe = !!ctx.describe
  const newest = turns[turns.length - 1]
  let intent = p.intent
  let reading: Awaited<ReturnType<typeof askModel>> = null

  // Not a refusal any rule knows ("เก่าไปหน่อย"), but it answers cards and sounds like one.
  if (!intent.refusal && !intent.answer && intent.family === 'other' && p.request.shown?.length && maybeRefusal(newest.text)) {
    reading = await askModel(p, newest.text)
    if (reading?.refusesLast) intent = readIntent(turns, canDescribe, { forced: true, houses: p.houses })
  }

  ctx.rejected = await turnedDown(p.request, turns, intent, ctx)
  ctx.avoidGenres = intent.clues.avoid
  const again = !!intent.refusal && !intent.refusal.recheck
  if (intent.refusal?.recheck) {
    const calls = session.seed ? await recheckCalls(p.request, turns, ctx) : []
    return calls.length ? { kind: 'search', calls, note: RECHECK } : { kind: 'model' }
  }

  // A question about the cards on the screen. The model sees no cards, only its own two sentences about them, and
  // told the story of a book from its title and genre.
  if (!intent.refusal) {
    const cards = newestSeries(p.request)
    const about = readAboutCards(newest.text)
    if (about && 'compare' in about) {
      const text = await compareCards(cards, about.compare, ctx, lang)
      if (text) return { kind: 'ask', text }
    }
    const duel = readLengthDuel(newest.text)
    if (duel) {
      // Looked up and counted here: the model searched three times over and compared numbers it had made up.
      p.status('check_availability')
      const found = await Promise.all(duel.titles.map(async (title) => (await runTool('check_availability', { title, series_id: null, volume: null }, ctx, { lenient: true })).result as { in_catalog?: boolean; series?: { id?: string } } | null))
      const ids = found.map((r) => (r?.in_catalog ? r.series?.id : undefined))
      if (ids[0] && ids[1] && ids[0] !== ids[1]) {
        const text = await compareCards(ids as string[], duel.by, ctx, lang)
        if (text) return { kind: 'ask', text }
      }
      const gone = duel.titles.filter((_, i) => found[i]?.in_catalog === false)
      if (gone.length) {
        const names = gone.map((x) => `"${x}"`).join(lang === 'th' ? ' กับ ' : ' and ')
        return { kind: 'ask', text: lang === 'th' ? `ยังไม่พบ ${names} ในแคตตาล็อก เลยเทียบจำนวนเล่มให้ไม่ได้ ลองพิมพ์ชื่อเรื่องอีกแบบ เช่น ชื่อไทยหรือชื่ออังกฤษ` : `I could not find ${names} in the catalog, so I cannot compare them. Try the title in Thai or English.` }
      }
    }
    const nth = about && 'plot' in about ? about.plot : about && 'who' in about ? about.who : null
    const id = nth !== null ? cards[nth] : asksPlotOfThis(newest.text) || asksWhoMadeThis(newest.text) ? (p.request.page.seriesId ?? (cards.length === 1 ? cards[0] : undefined)) : undefined
    ctx.askedPlot = !!(about && 'plot' in about) || asksPlotOfThis(newest.text) || !!readPlotTitle(newest.text)
    const whose = readWhoTitle(newest.text)
    ctx.askedWho = !!(about && 'who' in about) || asksWhoMadeThis(newest.text) || !!whose
    const title = id || about || !session.seed ? null : (whose ?? readPlotTitle(newest.text))
    const note = ctx.askedWho ? WHO : PLOT
    if (title) {
      const hits = (await soft(ctx.db.searchSeries(title, {}, 8), [])).filter((h) => strength(h) >= GOOD_MATCH || hasEveryWord(h.title, title))
      const hit = hits.length > 1 ? mainSeries(hits, new Map((await soft(ctx.db.seriesOverviews(hits.map((h) => h.series_id)), [])).map((o) => [o.id, o])), title) : hits[0]
      if (!hit) {
        // Another spelling may find it. If not, code says so: asked for a name it was not given, the model invents one.
        const found = await runTool('check_availability', { title, series_id: null, volume: null }, ctx, { lenient: true })
        const other = (found.result as { series?: { id?: string } } | null)?.series?.id
        if (other) return { kind: 'search', calls: [{ id: 'routed_1', name: 'get_series', input: { series_id: other, focus: 'overview' } }], note }
        // Not in the catalog as written: the search says so.
        if (!whose) return { kind: 'search', calls: [{ id: 'routed_1', name: 'check_availability', input: { title, series_id: null, volume: null } }], note }
        const text = lang === 'th'
          ? `ยังไม่พบเรื่อง "${title}" ในแคตตาล็อก เลยบอกชื่อผู้แต่งให้ไม่ได้ ลองพิมพ์ชื่อเรื่องอีกแบบ เช่น ชื่อไทยหรือชื่ออังกฤษ`
          : `I could not find "${title}" in the catalog, so I cannot tell you who made it. Try the title in Thai or English.`
        return { kind: 'ask', text }
      }
      return { kind: 'search', calls: [{ id: 'routed_1', name: 'get_series', input: { series_id: hit.series_id, focus: 'overview' } }], note }
    }
    if (id && session.seed) return { kind: 'search', calls: [{ id: 'routed_1', name: 'get_series', input: { series_id: id, focus: 'overview' } }], note }
  }

  // Every second refusal in a row that adds nothing: another list would be a guess.
  ctx.wantOlder = intent.clues.older
  if (again && !intent.refusal?.more && intent.streak >= 2 && intent.streak % 2 === 0 && !intent.newClue) {
    let nearby: string[] = []
    if (intent.family === 'recommend') {
      const call = recommendCall(intent.clues)
      p.status(call.name)
      const next = await runTool(call.name, call.input, ctx, { lenient: true })
      const items = (next.result as { items?: { genres?: string[] }[] } | null)?.items ?? []
      const count = new Map<string, number>()
      for (const g of items.flatMap((x) => x.genres ?? [])) count.set(g, (count.get(g) ?? 0) + 1)
      nearby = [...count].sort((a, b) => b[1] - a[1]).map(([g]) => g)
    }
    return { kind: 'ask', text: askOne(intent, nearby, lang) }
  }
  if (!session.seed) return { kind: 'model' }

  const follow = again || intent.answer

  // A cover description is always worth the model's reading: the covers are described in English, and its keywords
  // find clearly more of them than the visitor's Thai alone. A story is searched in the visitor's own words: on 12
  // fresh descriptions the model's version found no more (9 against 8 in the first six, 4 against 6 first), and it
  // made up covers nobody had mentioned. Elsewhere only words that no rule could read are worth it.
  const describing = intent.family === 'describe' && canDescribe
  const open = looksLikeOpenRecommendation(newest.text)
  if (!follow && !(describing ? provider.routeDescriptions : provider.readsAsks || (open && provider.routeOpenRecommendations))) return { kind: 'model' }
  const words = intent.words || newest.text.trim()
  const cover = describesCover(words)
  if (describing) p.status('find_by_description')
  // "แนวหุ่นยนต์ยักษ์" ... "ไม่ใช่ เอาเรื่องอื่น": the refusal is clear, the wish it leaves standing was only ever read by the
  // model. Without reading it again the search would forget it.
  const whole = follow && intent.earlierUnread
  const unread = describing ? cover && !!session.extract : intent.family === 'recommend' ? !intent.sure || whole : again && intent.newClue
  if (unread && (!reading || whole)) {
    if (describing) {
      const earlier = follow && intent.words ? `\n\nTheir whole description so far (use all of it for cover and story): ${JSON.stringify(intent.words)}` : ''
      reading = await askModel(p, words, INTENT_NOTE + earlier)
    } else if (whole) {
      reading = await askModel(p, words, `${INTENT_NOTE}\n\nThe newest message only answers you. Fill the JSON for everything they asked for so far: ${JSON.stringify(words)}`)
      // A publisher code can read was read turn by turn, and may have been taken back since.
      if (reading && readClues(words, p.houses).clues.publisher) reading.clues.publisher = null
    } else reading = await askModel(p, newest.text)
  }
  // What code read turn by turn is newer than the model's reading of all turns together.
  const clues = !reading ? intent.clues : whole && intent.sure && !describing ? mergeClues(reading.clues, intent.clues) : mergeClues(intent.clues, reading.clues)
  ctx.avoidGenres = clues.avoid
  ctx.wantOlder = clues.older
  if (intent.otherHouse) ctx.otherHousesThan = newestSeries(p.request)

  if (describing) {
    // The index compares "story" with synopses: words about the cover would only blur it.
    const story = !cover || !/เนื้อเรื่อง|เรื่องย่อ|เกี่ยวกับ|\bstory\b|\bplot\b|\babout\b/i.test(words) ? null : clues.story || null
    return {
      kind: 'search',
      calls: [{ id: 'routed_1', name: 'find_by_description', input: { description: words.slice(0, 600), cover: (cover && clues.cover) || null, story, item_type: clues.itemType, genre: clues.genres[0] ?? null } }],
      note: again ? AGAIN : null,
    }
  }

  const wantsPicks = intent.family === 'recommend' || (again && reading?.want === 'recommend')
  if (!wantsPicks) return { kind: 'model' }
  // Code did not understand all of it and the model does not see a wish to read something either: today's way.
  if (!follow && !intent.sure && (!reading || reading.want === 'lookup' || reading.want === 'other' || !says(clues))) return { kind: 'model' }
  if (!follow && !says(clues) && !open) return { kind: 'model' }
  ctx.storyWords = clues.story || null
  const notes = [again ? AGAIN : null, unread && !reading ? NOT_USED(words) : clues.story ? ONLY_COMPARED(clues.story) : null]
  return { kind: 'search', calls: [recommendCall({ ...clues, avoid: [] })], note: notes.filter(Boolean).join(' ') || null }
}

/** Words of the wish that no filter stands for: the reply must not claim them of every pick. */
const WHO = 'The visitor asks who made this series. Give only the names listed here, nothing else about the person. Without names, say the catalog does not name them: never give a name from memory.'
const PLOT = 'The visitor asks what this series is about. Tell it in your own words from "description" or "synopsis" here and from nothing else. Without either, say the catalog has no synopsis for it and give only its genres and creators: never guess the story from the title or the genre.'
const NOT_USED = (words: string) => `This search could not use all of what they asked for (${JSON.stringify(words.slice(0, 200))}). Do not say these books match it; say what the search did use.`
const ONLY_COMPARED = (story: string) => `${JSON.stringify(story)} was only compared with the synopses, it is not a filter. Do not say that all of these are about it.`
const RECHECK =
  'The visitor says something in your last answer is wrong. This is what the catalog records, read again just now. Compare it with your last answer: correct what differs, or say that this is what the catalog records.'
const AGAIN =
  'The visitor turned down the last answer. This is a new search without what they turned down. Say briefly that these are others. Name only titles from this result. Write a new reply; do not copy sentences or questions of your earlier ones.'
