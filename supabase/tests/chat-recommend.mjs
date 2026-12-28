// How the Librarian scores recommendations (supabase/functions/chat/core/recommendScore.ts and the
// `recommend` tool). Fakes only: nothing here talks to a network. Run by `npm run test:chat`.
//
//   1. quality(): range, monotonicity, weights
//   2. the request decides first; the catalog part only orders equal fits
//   3. no preference: no score, publishers take turns
//   4. readers' shelves (series_popularity): missing, failing, present
//   5. reasons: true facts in the visitor's language, never a popularity claim
//   6. supabaseDb: the new reads against a stub client
//   7. "recommend anything" on a small model: the loop asks the catalog before the model speaks
//   8. the match score: whole points that add up, parts without data left out
//   9. selection: publishers, the older or seldom reached slot, never a worse fit for balance
//  10. shown, rejected, taste and story similarity through the tool
//  11. "like X": the main series and its story genres
import { NOW, P, S, fakeDb, id } from './chat-fakes.mjs'

const core = (f) => import(new URL(`../functions/chat/core/${f}`, import.meta.url).href)
const { quality, qualityParts, qualityFacts, isActive, isOlder, monthYear, looksLikeOpenRecommendation, QUALITY_WEIGHTS, MIN_READERS_SHOWN, percentile, genreWeights, genreCoverage, isFormatGenre, requestFit, tasteProfile, tasteFit, matchMaxima, matchOf, selectPicks, rotation } = await core('recommendScore.ts')
const { runChat } = await core('loop.ts')
const { ollamaProvider } = await core('providers/ollama.ts')
const { runTool, toolSpecs } = await core('tools.ts')
const { supabaseDb } = await core('supabaseDb.ts')
const { SYSTEM_PROMPT } = await core('systemPrompt.ts')
const { SYSTEM_PROMPT_LOCAL } = await core('systemPromptLocal.ts')

let pass = 0
let fail = 0
const failures = []
const fmt = (v) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s && s.length > 400 ? s.slice(0, 400) + '...' : s
}
function check(name, ok, evidence) {
  if (ok) {
    pass++
    console.log(`  PASS ${name}`)
  } else {
    fail++
    failures.push(name)
    console.log(`  FAIL ${name}${evidence !== undefined ? ' :: ' + fmt(evidence) : ''}`)
  }
}

const TODAY = '2026-12-22'
const ctxOf = (db, lang = 'th', userId = null) => ({ db, userId, today: TODAY, lang })
const rec = (over = {}) => ({ like: [], genres: [], item_type: null, completed_only: false, max_volumes: null, publisher: null, ...over })
const run = (db, input, lang) => runTool('recommend', rec(input), ctxOf(db, lang))
const titles = (r) => r.result.items.map((x) => x.title)
const scoreOf = (r, sid) => r.scores.find((x) => x.id === sid)
/** Words no recommendation reason may contain: the catalog cannot support any of them. */
const FORBIDDEN = /ดัง|ขายดี|ยอดนิยม|ฮิต|นิยม|popular|best|famous|top[- ]rated|rating|rated|hit\b|bestsell/i

// ---------------------------------------------------------------------------
console.log('== 1. quality()')
{
  const base = { specials: 0, merch: 0, volumes: 0, active: false, readers: null }
  check('nothing known is 0', quality(base) === 0 && quality({ ...base, readers: 0 }) === 0)
  check('everything at its ceiling is 1, with and without readers', Math.abs(quality({ specials: 8, merch: 15, volumes: 30, active: true, readers: null }) - 1) < 1e-9 && Math.abs(quality({ specials: 8, merch: 15, volumes: 30, active: true, readers: 100 }) - 1) < 1e-9)
  check('far above the ceilings is still 1', quality({ specials: 500, merch: 900, volumes: 1200, active: true, readers: 100000 }) <= 1)

  const grid = { specials: [0, 1, 2, 4, 8, 40], merch: [0, 1, 5, 15, 60], volumes: [0, 1, 3, 10, 30, 110], active: [null, false, true], readers: [null, 0, 5, 12, 100, 4000] }
  let inRange = true
  let monotone = true
  let count = 0
  for (const specials of grid.specials) for (const merch of grid.merch) for (const volumes of grid.volumes) for (const active of grid.active) for (const readers of grid.readers) {
    const s = { specials, merch, volumes, active, readers }
    const q = quality(s)
    count++
    if (!(q >= 0 && q <= 1) || !Number.isFinite(q)) inRange = false
    // one step up in any one signal never lowers quality
    const ups = [{ ...s, specials: specials + 1 }, { ...s, merch: merch + 1 }, { ...s, volumes: volumes + 1 }, ...(s.active === null ? [] : [{ ...s, active: true }]), ...(readers === null ? [] : [{ ...s, readers: readers + 1 }])]
    if (ups.some((u) => quality(u) < q - 1e-12)) monotone = false
    const parts = qualityParts(s)
    if (Math.abs(Object.values(parts).reduce((a, b) => a + b, 0) - q) > 1e-9 && q < 1) inRange = false
  }
  check(`quality stays in [0, 1] over ${count} combinations, and is the sum of its parts`, inRange)
  check('quality never falls when a signal grows', monotone)
  check('the curve is logarithmic: the first special edition adds more than the eighth', quality({ ...base, specials: 1 }) - quality(base) > quality({ ...base, specials: 8 }) - quality({ ...base, specials: 7 }))
  check('a 100-volume series does not outweigh a 30-volume one', quality({ ...base, volumes: 100 }) === quality({ ...base, volumes: 30 }) && quality({ ...base, volumes: 30 }) > quality({ ...base, volumes: 5 }))

  const sum = (w) => Object.values(w).reduce((a, b) => a + b, 0)
  check('both sets of weights add up to 1', Math.abs(sum(QUALITY_WEIGHTS.catalog) - 1) < 1e-9 && Math.abs(sum(QUALITY_WEIGHTS.withReaders) - 1) < 1e-9, [sum(QUALITY_WEIGHTS.catalog), sum(QUALITY_WEIGHTS.withReaders)])
  const wr = QUALITY_WEIGHTS.withReaders
  check('readers carry the largest weight when they are known', Object.entries(wr).every(([k, v]) => k === 'readers' || v < wr.readers))
  const c = QUALITY_WEIGHTS.catalog
  check('the catalog signals keep their proportions next to readers', ['specials', 'volumes', 'active', 'merch'].every((k) => Math.abs(wr[k] / (1 - wr.readers) - c[k]) < 1e-9))
  check('no recorded date is not a penalty: the other signals share its weight', quality({ specials: 8, merch: 15, volumes: 30, active: null, readers: null }) > 1 - 1e-9 && quality({ ...base, specials: 4, active: null }) > quality({ ...base, specials: 4, active: false }))

  check('active: within twelve months either side of today', isActive('2026-12-22', TODAY) && isActive('2025-12-23', TODAY) && isActive('2027-06-01', TODAY) && !isActive('2025-12-01', TODAY) && !isActive('2028-06-01', TODAY) && !isActive(null, TODAY) && !isActive('not a date', TODAY))
  check('month and year: Buddhist era in Thai', monthYear('2026-08-26', 'th') === 'ส.ค. 2569' && monthYear('2026-08-26', 'en') === 'Aug 2026')
}

// ---------------------------------------------------------------------------
console.log('== 2. Relevance first, quality second')
// A series that has everything (100 volumes, 10 special editions, merchandise, a volume this month, 500
// readers) but only one of the two asked genres, against plain series that carry both.
const GIANT = id(500)
const giant = { id: GIANT, title: 'ONE GENRE GIANT', genre_names: ['Fantasy'], publisher_id: P.siam, volumes: 100, specials: 10, latest: '2026-12-01' }
// The same contest among novels only, one publisher each, so that the two-per-publisher rule plays no part.
const NOVELS = [
  { ...giant, series_type: 'novel' },
  { id: id(501), title: 'BOTH GENRES, NOTHING ELSE', series_type: 'novel', genre_names: ['Fantasy', 'Romance'], publisher_id: P.luckpim, volumes: 1 },
  { id: id(502), title: 'BOTH GENRES, ONE SPECIAL', series_type: 'novel', genre_names: ['Fantasy', 'Romance'], publisher_id: P.phoenix, volumes: 1, specials: 1 },
  { id: id(503), title: 'ONE GENRE, PLAIN', series_type: 'novel', genre_names: ['Romance'], publisher_id: P.phoenix, volumes: 2 },
]
{
  for (const readers of [undefined, { [GIANT]: 500 }, { [GIANT]: 5_000_000 }]) {
    const label = readers ? `with ${readers[GIANT]} readers` : 'catalog signals only'
    const r = await run(fakeDb({ more: NOVELS, merch: { [GIANT]: 20 }, readers }), { genres: ['Fantasy', 'Romance'], item_type: 'novel' })
    check(`${label}: both series with two genres come before the one-genre giant`, new Set(titles(r).slice(0, 2)).has('BOTH GENRES, ONE SPECIAL') && new Set(titles(r).slice(0, 2)).has('BOTH GENRES, NOTHING ELSE') && titles(r).length === 4, titles(r))
    const g = scoreOf(r, GIANT)
    check(`${label}: the giant has the highest possible quality and a clearly lower score`, g.quality === 1 && g.relevance < 0.5 && scoreOf(r, id(501)).relevance === 1 && scoreOf(r, id(501)).quality < 0.1 && r.cards.find((c) => c.id === id(501)).match.score - r.cards.find((c) => c.id === GIANT).match.score >= 15, r.cards.map((c) => [c.title, c.match]))
  }
  const mixed = await run(fakeDb({ more: [giant], merch: { [GIANT]: 20 } }), { genres: ['Fantasy', 'Romance'] })
  check('in the mixed catalog every series with both genres comes before the giant', mixed.scores.slice(0, 4).every((x) => x.relevance === 1) && mixed.scores.slice(4).every((x) => x.relevance < 0.5), mixed.scores)
  // Three of the four two-genre series there are Luckpim's: spreading publishers must not trade the third for a one-genre series.
  check('spreading never trades a better fit for a worse one', mixed.result.items.slice(0, 4).filter((x) => x.publisher === 'Luckpim').length === 3, mixed.result.items.map((x) => [x.title, x.publisher]))
  const oneGenre = await run(fakeDb({ more: [giant] }), { genres: ['Fantasy'] })
  const byPublisher = {}
  for (const x of oneGenre.result.items) byPublisher[x.publisher] = (byPublisher[x.publisher] ?? 0) + 1
  check('…and among equal fits it still holds: at most two per publisher', oneGenre.result.items.length === 6 && Object.values(byPublisher).every((n) => n <= 2), byPublisher)

  // Equal relevance: three art books of one genre, told apart only by what the catalog records.
  const T = { plain: id(510), special: id(511), alive: id(512) }
  const ties = [
    { id: T.plain, title: 'TIE PLAIN', series_type: 'artbook', genre_names: ['Fantasy'], volumes: 1 },
    { id: T.special, title: 'TIE SPECIAL', series_type: 'artbook', genre_names: ['Fantasy'], volumes: 1, specials: 4 },
    { id: T.alive, title: 'TIE ALIVE', series_type: 'artbook', genre_names: ['Fantasy'], volumes: 12, specials: 4, latest: '2026-08-26' },
  ]
  const r = await run(fakeDb({ more: ties }), { genres: ['Fantasy'], item_type: 'artbook' })
  check('quality breaks ties: more to show for comes first', JSON.stringify(r.result.items.map((x) => x.id)) === JSON.stringify([T.alive, T.special, T.plain]), titles(r))
  check('…with equal relevance and falling quality', r.scores.every((x) => x.relevance === 1) && r.scores[0].quality > r.scores[1].quality && r.scores[1].quality > r.scores[2].quality && r.scores[2].quality > 0, r.scores)
  const item = (sid) => r.result.items.find((x) => x.id === sid)
  check('the reason states the fact: special editions', item(T.special).facts === 'มีฉบับพิเศษ 4 แบบ' && item(T.special).why === 'genre: Fantasy', item(T.special))
  check('…and the newest release, month and year', /มีฉบับพิเศษ 4 แบบ/.test(item(T.alive).facts) && /ออกแล้ว 12 เล่ม|ยังออกต่อเนื่อง, ล่าสุด ส\.ค\. 2569/.test(item(T.alive).facts), item(T.alive).facts)
  check('a series with nothing to add has no facts', item(T.plain).facts === undefined, item(T.plain))
  const card = (sid) => r.cards.find((c) => c.id === sid)
  check('the card shows the reason in the visitor’s language', card(T.special).subtitle === 'แนว Fantasy · มีฉบับพิเศษ 4 แบบ' && card(T.plain).subtitle === 'แนว Fantasy' && r.cards.every((c) => c.subtitle.length <= 110), r.cards.map((c) => c.subtitle))
  const en = await run(fakeDb({ more: ties }), { genres: ['Fantasy'], item_type: 'artbook' }, 'en')
  check('English reasons', en.cards.find((c) => c.id === T.special).subtitle === 'genre: Fantasy · 4 special editions' && /still coming out, latest Aug 2026|12 volumes so far/.test(en.result.items[0].facts), en.cards.map((c) => c.subtitle))
  check('the order is the same in both languages', JSON.stringify(en.result.items.map((x) => x.id)) === JSON.stringify(r.result.items.map((x) => x.id)))

  // The same author still outweighs any quality.
  const like = await run(fakeDb({ more: [giant], merch: { [GIANT]: 20 } }), { like: ['frieren'] })
  check('"like X": the same author comes before a one-genre series of any quality', like.result.items[0].why.includes('Kanehito Yamada') && like.result.items[1].why.includes('Kanehito Yamada') && like.scores.find((x) => x.id === GIANT)?.relevance !== 1, like.result.items.map((x) => [x.title, x.why]))
  // A publisher's name entered as an author on many series is not "the same author".
  const label = [
    { id: id(540), title: 'LABELLED SEED', author_names: ['Real Person', 'Label Inc'] },
    { id: id(541), title: 'BY THE SAME PERSON', author_names: ['Real Person'], publisher_id: P.siam },
    ...Array.from({ length: 10 }, (_, i) => ({ id: id(550 + i), title: `LABEL ONLY ${i}`, author_names: ['Label Inc'], volumes: 30, specials: 8, latest: '2026-12-01', publisher_id: i % 2 ? P.phoenix : P.siam })),
  ]
  const labelled = await run(fakeDb({ more: label }), { like: ['labelled seed'] })
  check('a name credited on many series does not count as the same author', labelled.result.items[0].id === id(541) && labelled.result.items[0].why === 'same author (Real Person)' && labelled.result.items.every((x) => !/Label Inc/.test(x.why ?? '')) && labelled.scores[0].relevance === 1, labelled.result.items.map((x) => [x.title, x.why]))
  const unknown = await run(fakeDb({ more: label, fail: { authorReach: new Error('boom') } }), { like: ['labelled seed'] })
  check('…and when that count cannot be read, the reply still comes', !unknown.isError && unknown.result.items.length === 6)
  check('the limits still apply before scoring', (await run(fakeDb({ more: [giant] }), { genres: ['Fantasy'], max_volumes: 10 })).result.items.every((x) => x.id !== GIANT && x.regular_volumes <= 10))
}

// ---------------------------------------------------------------------------
console.log('== 3. No preference')
{
  const r = await run(fakeDb({ more: [giant], merch: { [GIANT]: 20 } }), {})
  check('no score and no match in what the model reads', r.cards.every((c) => c.match === undefined) && r.result.items.every((x) => x.match === undefined) && /^No score/.test(r.result.order), r.result.order)
  check('ordered by the rank inside each publisher', r.scores.every((x) => x.relevance === 0) && r.scores.every((x, i) => i === 0 || x.catalog <= r.scores[i - 1].catalog + 1e-9), r.scores)
  const perPublisher = {}
  for (const x of r.result.items) perPublisher[x.publisher] = (perPublisher[x.publisher] ?? 0) + 1
  check('six picks, at most two per publisher', r.result.items.length === 6 && Object.values(perPublisher).every((n) => n <= 2), perPublisher)
  check('the note says what the order is, and no longer "recent series"', /their publishers have the most to show for/.test(r.result.note) && !/recent series/.test(r.result.note), r.result.note)
  check('a card without a genre reason still shows its facts', r.cards.some((c) => /^มีฉบับพิเศษ/.test(c.subtitle ?? '')), r.cards.map((c) => c.subtitle))
  check('the result stays small for an 8K window', JSON.stringify(r.result).length < 3600, JSON.stringify(r.result).length)

  const db = fakeDb()
  await run(db, {})
  const calls = db.calls.map((c) => c.name)
  check('one read of the scoring columns, full rows only for the picks', calls.filter((n) => n === 'seriesSignals').length === 1 && db.calls.filter((c) => c.name === 'seriesOverviews').every((c) => c.args[0].length <= 6), calls)
}

// ---------------------------------------------------------------------------
console.log('== 4. Readers’ shelves (series_popularity)')
{
  const T = { plain: id(520), special: id(521), few: id(522) }
  const more = [
    { id: T.plain, title: 'SHELVED', series_type: 'artbook', genre_names: ['Fantasy'], volumes: 1 },
    { id: T.special, title: 'SPECIALS ONLY', series_type: 'artbook', genre_names: ['Fantasy'], volumes: 1, specials: 4 },
    { id: T.few, title: 'THREE READERS', series_type: 'artbook', genre_names: ['Fantasy'], volumes: 1 },
  ]
  const ask = { genres: ['Fantasy'], item_type: 'artbook' }
  const order = (r) => r.result.items.map((x) => x.title).join(' > ')

  const missing = await run(fakeDb({ more }), ask)
  check('function missing: the catalog signals decide, nothing is said about readers', order(missing).startsWith('SPECIALS ONLY') && !missing.isError && !/reader/.test(JSON.stringify(missing.result)) && !/ผู้อ่าน/.test(JSON.stringify(missing.cards)), order(missing))

  for (const [label, error] of [['an error', new Error('boom')], ['a timeout', Object.assign(new Error('timeout'), { code: '57014' })], ['a permission error', Object.assign(new Error('denied'), { code: '42501' })]]) {
    const db = fakeDb({ more, readers: { [T.plain]: 40 }, fail: { seriesPopularity: error } })
    const r = await run(db, ask)
    check(`function fails with ${label}: skipped silently, same picks as without it`, !r.isError && order(r) === order(missing) && JSON.stringify(r.scores) === JSON.stringify(missing.scores) && db.calls.some((c) => c.name === 'seriesPopularity'), order(r))
  }

  const present = await run(fakeDb({ more, readers: { [T.plain]: 40, [T.few]: 3 } }), ask)
  check('function present: readers outweigh special editions', order(present) === 'SHELVED > SPECIALS ONLY > THREE READERS', order(present))
  check('…the count is shown as a fact', present.result.items[0].facts === 'อยู่บนชั้นของผู้อ่าน 40 คน' && present.cards[0].subtitle === 'แนว Fantasy · อยู่บนชั้นของผู้อ่าน 40 คน', present.result.items[0])
  check('…and the model is told readers were counted', /readers' shelves/.test(present.result.order) && !/readers' shelves/.test(missing.result.order))
  const few = present.result.items.find((x) => x.id === T.few)
  check(`fewer than ${MIN_READERS_SHOWN} readers: no count, no effect`, few.facts === undefined && scoreOf(present, T.few).quality === scoreOf(missing, T.few).quality * 0.6, [few, scoreOf(present, T.few), scoreOf(missing, T.few)])
  const enPresent = await run(fakeDb({ more, readers: { [T.plain]: 40 } }), ask, 'en')
  check('English: "on 40 readers’ shelves"', enPresent.result.items[0].facts === "on 40 readers' shelves", enPresent.result.items[0].facts)
  check('a count below the threshold is never worded, even if one arrived', qualityFacts({ specials: 0, merch: 0, volumes: 1, active: false, readers: 4 }, null, TODAY, 'th').length === 0)

  // The other optional reads.
  const noNotable = await run(fakeDb({ more, fail: { notableSeries: new Error('boom') } }), ask)
  check('the special-editions list failing changes nothing here', !noNotable.isError && order(noNotable) === order(missing))
  const slow = fakeDb({ more, fail: { seriesSignals: Object.assign(new Error('timeout'), { code: '57014' }) } })
  const fallback = await run(slow, ask)
  check('the wide read timing out falls back to the full rows of the first forty', !fallback.isError && order(fallback) === order(missing) && slow.calls.filter((c) => c.name === 'seriesOverviews').some((c) => c.args[0].length > 6 || c.args[0].length === 3))
  let threw = false
  try {
    await run(fakeDb({ more, fail: { seriesSignals: new Error('database down') } }), ask)
  } catch {
    threw = true
  }
  check('a real database failure is still a failure', threw)
}

// ---------------------------------------------------------------------------
console.log('== 5. Reasons never claim popularity')
{
  const more = [giant, { id: id(530), title: 'MERCH ONE', genre_names: ['Romance'], volumes: 3 }]
  const options = { more, merch: { [GIANT]: 20, [id(530)]: 1 }, readers: { [GIANT]: 500, [id(101)]: 12 } }
  const texts = []
  for (const lang of ['th', 'en']) {
    for (const input of [{}, { genres: ['Fantasy'] }, { genres: ['Fantasy', 'Romance'] }, { like: ['frieren'] }, { genres: ['Romance'] }, { item_type: 'manga' }, { publisher: 'luckpim' }, { genres: ['Romance'], completed_only: true }]) {
      for (const o of [options, { more, merch: options.merch }]) {
        const r = await run(fakeDb(o), input, lang)
        for (const x of r.result.items) texts.push(x.why, x.facts)
        for (const c of r.cards ?? []) texts.push(c.subtitle)
      }
    }
  }
  const said = texts.filter(Boolean)
  check(`no forbidden word in ${said.length} reasons (ดัง, ขายดี, popular, best, rating…)`, said.length > 150 && said.every((t) => !FORBIDDEN.test(t)), said.find((t) => FORBIDDEN.test(t)))
  check('the reasons include every kind of fact', ['มีฉบับพิเศษ', 'มีสินค้า 1 รายการ', 'อยู่บนชั้นของผู้อ่าน 500 คน', 'อยู่บนชั้นของผู้อ่าน 12 คน', 'special editions', '1 merchandise item', "on 500 readers' shelves"].every((w) => said.some((t) => t.includes(w))), [...new Set(said)].slice(0, 30))
  const all = []
  for (const s of [{ specials: 3, merch: 2, volumes: 40, active: true, readers: 77 }, { specials: 1, merch: 1, volumes: 10, active: true, readers: null }]) {
    for (const lang of ['th', 'en']) for (const latest of ['2026-08-26', '2027-01-15']) all.push(...qualityFacts(s, latest, TODAY, lang, 9))
  }
  check('every phrase the function can produce is clean', all.length === 36 && all.every((t) => !FORBIDDEN.test(t)), all.filter((t) => FORBIDDEN.test(t)))
  check('an announced volume is worded as due, not as released', all.includes('มีเล่มกำหนดออก ม.ค. 2570') && all.includes('a volume is due Jan 2027') && all.includes('ยังออกต่อเนื่อง, ล่าสุด ส.ค. 2569'))
  check('at most two facts on a card', qualityFacts({ specials: 3, merch: 2, volumes: 40, active: true, readers: 77 }, '2026-08-26', TODAY, 'th').length === 2)

  const description = toolSpecs().find((t) => t.name === 'recommend').description
  check('the tool description tells the model not to claim popularity', /never call a pick popular or best-selling/.test(description) && /no ratings or sales figures/.test(description))
  check('…and that the score is fit with the request, not a rating', /how well the series fits this request/.test(description) && /not a rating of the book/.test(description))
  check('both system prompts forbid it', /never call a book popular, famous, best-selling or highly rated/.test(SYSTEM_PROMPT) && /ดัง, ขายดี/.test(SYSTEM_PROMPT) && /Never invent them or say popular, ดัง, ขายดี/.test(SYSTEM_PROMPT_LOCAL))
  check('the condensed prompt did not grow (7,516 characters before)', SYSTEM_PROMPT_LOCAL.length <= 7516, SYSTEM_PROMPT_LOCAL.length)
}

// ---------------------------------------------------------------------------
console.log('== 6. supabaseDb: the new reads')
{
  // A stand-in for the Supabase client: records every request and answers from `answer`.
  const stub = (answer) => {
    const requests = []
    const builder = (req) => {
      const b = {
        select: (columns) => ((req.columns = columns), b),
        in: (column, values) => ((req.in = [column, values]), b),
        gt: (column, value) => ((req.gt = [column, value]), b),
        limit: (n, o) => ((req.limit = [n, o]), b),
        order: (column) => ((req.order = column), b),
        range: (from, to) => ((req.range = [from, to]), b),
        then: (resolve, reject) => Promise.resolve(answer(req)).then(resolve, reject),
      }
      return b
    }
    return {
      requests,
      from: (table) => {
        const req = { table }
        requests.push(req)
        return builder(req)
      },
      rpc: (fn, args) => {
        const req = { rpc: fn, args }
        requests.push(req)
        return Promise.resolve(answer(req))
      },
    }
  }
  const ids = (n, from = 0) => Array.from({ length: n }, (_, i) => id(9000 + from + i))

  let client = stub(() => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.series_popularity(p_series_ids) in the schema cache' } }))
  check('series_popularity not deployed (PGRST202) -> null after one request', (await supabaseDb(client, null).seriesPopularity(ids(250))) === null && client.requests.length === 1)

  client = stub((req) => ({ data: req.args.p_series_ids.map((s, i) => ({ series_id: s, readers: i === 0 ? 12 : 0 })), error: null }))
  const counts = await supabaseDb(client, null).seriesPopularity(ids(250))
  check('deployed: 250 ids go out as 100 + 100 + 50', counts instanceof Map && counts.size === 250 && counts.get(id(9000)) === 12 && client.requests.map((r) => r.args.p_series_ids.length).join() === '100,100,50' && client.requests.every((r) => r.rpc === 'series_popularity'))
  check('no ids: no request', (await supabaseDb((client = stub(() => ({ data: [], error: null }))), null).seriesPopularity([])).size === 0 && client.requests.length === 0)

  client = stub(() => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }))
  let code = null
  try {
    await supabaseDb(client, null).seriesPopularity(ids(3))
  } catch (e) {
    code = e.code
  }
  check('any other error is thrown with its code (the tool then skips the signal)', code === '57014')

  client = stub((req) => ({ data: req.in[1].map((s) => ({ id: s, series_type: 'manga', completion_status: 'ongoing', publisher_id: null, genre_names: null, author_names: ['A'], regular_volume_count: '7', special_volume_count: null, merchandise_count: 2, latest_publication_date: '2026-01-01' })), error: null }))
  const signals = await supabaseDb(client, null).seriesSignals(ids(400))
  check('seriesSignals: 400 ids in slices of 150 from series_overview, numbers and lists normalised', signals.length === 400 && client.requests.map((r) => r.in[1].length).join() === '150,150,100' && client.requests.every((r) => r.table === 'series_overview' && !/description|cover_url|original_title/.test(r.columns)) && signals[0].regular_volume_count === 7 && signals[0].special_volume_count === 0 && Array.isArray(signals[0].genre_names))

  client = stub((req) => {
    if (req.table === 'merchandise') return { data: [{ series_id: id(1) }, { series_id: id(1) }, { series_id: id(2) }, { series_id: null }], error: null }
    return { data: req.range[0] === 0 ? [{ series_id: id(1) }, { series_id: id(3) }] : req.range[0] === 1000 ? [{ series_id: id(3) }] : [], error: null }
  })
  const notable = await supabaseDb(client, null).notableSeries()
  check('notableSeries: special editions and merchandise counted per series', notable.size === 3 && JSON.stringify(notable.get(id(1))) === '{"specials":1,"merch":2}' && notable.get(id(3)).specials === 2 && notable.get(id(2)).merch === 1, [...notable])
  check('…from narrow, read-only, paged requests', client.requests.every((r) => r.columns === 'series_id' && r.range[1] - r.range[0] === 999) && client.requests.filter((r) => r.table === 'books').every((r) => r.gt.join() === 'edition_type,regular') && client.requests.length <= 6, client.requests.length)

  const many = Array.from({ length: 80 }, (_, i) => ({ book: { series_id: id(i % 23) } }))
  client = stub(() => ({ data: [{ name: 'Label Inc', book_authors: many }, { name: 'A Person', book_authors: [{ book: { series_id: id(1) } }, { book: { series_id: id(1) } }, { book: null }] }], error: null }))
  const reach = await supabaseDb(client, null).authorReach(['Label Inc', 'A Person', 'Nobody'])
  check('authorReach: distinct series per name, from at most 80 books each, in one request', reach.get('Label Inc') === 23 && reach.get('A Person') === 1 && !reach.has('Nobody') && client.requests.length === 1 && client.requests[0].table === 'authors' && client.requests[0].limit[0] === 80, [...reach])
}

// ---------------------------------------------------------------------------
console.log('== 7. "Recommend anything" is routed for a small model')
{
  const open = ['แนะนำอะไรก็ได้', 'แนะนำหน่อย', 'ช่วยแนะนำหนังสือหน่อยครับ', 'แนะนำหนังสืออะไรก็ได้ค่ะ', 'แนะนำเรื่องดีๆ ให้หน่อยนะ', 'มีอะไรแนะนำไหม', 'อ่านอะไรดี', 'มีเรื่องอะไรน่าอ่านบ้าง', 'recommend something', 'Can you recommend a book?', 'Suggest me something good to read please!', 'What should I read next?', 'any recommendations?']
  check('a request with no preference is recognised', open.every(looksLikeOpenRecommendation), open.filter((t) => !looksLikeOpenRecommendation(t)))
  const other = ['แนะนำนิยายรักโรแมนติกหน่อย', 'แนะนำมังงะแฟนตาซี', 'อยากอ่านแนวคล้าย Frieren', 'แนะนำเรื่องคล้าย Frieren หน่อย', 'แนะนำเรื่องของ Luckpim หน่อย', 'แนะนำร้านหนังสือหน่อย', 'แนะนำวิธีเพิ่ม wishlist หน่อย', 'recommend something like Frieren', 'recommend a fantasy manga', 'what should I read after Frieren', 'Witch Watch ออกถึงเล่มไหนแล้ว', 'อะไรดี', '', 'แนะนำ' + 'หน่อย'.repeat(20)]
  check('anything with a genre, a title, a format or another subject is left to the model', other.every((t) => !looksLikeOpenRecommendation(t)), other.filter(looksLikeOpenRecommendation))

  // A model that would answer from memory: it only ever writes text.
  const scripted = (extra = {}) => {
    const starts = []
    return {
      starts,
      provider: {
        name: 'scripted',
        model: 'test',
        isFinalError: () => false,
        ...extra,
        start(init) {
          starts.push(init)
          return {
            async turn({ onText }) {
              onText('ลองดูเรื่องเหล่านี้')
              return { stop: 'end', toolCalls: [], usage: { input: 1, output: 1, cache_read: 0, cache_write: 0 } }
            },
            toolResults() {},
            reject() {},
            ...(extra.seedable ? { seed: (call, result) => (starts.at(-1).seeded = { call, result }) } : {}),
          }
        },
      },
    }
  }
  const chat = async (s, text) => {
    const events = []
    await runChat({ turns: [{ role: 'user', text }], page: { path: '/' }, locale: 'th-TH' }, { provider: s.provider, db: fakeDb(), userId: null, now: () => NOW }, (e) => events.push(e))
    return events
  }
  const s1 = scripted({ routeOpenRecommendations: true, seedable: true })
  const e1 = await chat(s1, 'แนะนำอะไรก็ได้')
  const seeded = s1.starts[0].seeded
  check('routed: recommend runs before the model, the cards arrive, the model reads the result', e1.map((e) => e.type).join() === 'status,cards,delta,done' && e1[0].label === 'กำลังเลือกหนังสือแนะนำ…' && e1[1].cards.length === 6 && seeded.call.name === 'recommend' && JSON.parse(seeded.result.content).items.length === 6 && seeded.result.isError === false, e1.map((e) => e.type))
  check('…with no preference in the call', JSON.stringify(seeded.call.input) === JSON.stringify(rec()))
  const s2 = scripted({ routeOpenRecommendations: true, seedable: true })
  const e2 = await chat(s2, 'แนะนำมังงะแฟนตาซี')
  check('a request with a preference goes straight to the model', e2.map((e) => e.type).join() === 'delta,done' && !s2.starts[0].seeded)
  const s3 = scripted({ seedable: true })
  const e3 = await chat(s3, 'แนะนำอะไรก็ได้')
  check('only for providers that ask for it (Claude decides for itself)', e3.map((e) => e.type).join() === 'delta,done' && !s3.starts[0].seeded)
  const local = ollamaProvider({ model: 'x', fetch: async () => new Response('{}') })
  check('the local provider asks for it', local.routeOpenRecommendations === true && local.routeDescriptions === true)
}

// ---------------------------------------------------------------------------
console.log('== 8. The match score')
const total = (xs) => xs.reduce((a, b) => a + b, 0)
/** What the contract promises about a match. */
const sound = (m) => !!m && Number.isInteger(m.score) && total(m.parts.map((p) => p.points)) === m.score && total(m.parts.map((p) => p.max)) === 100 && m.parts.every((p) => Number.isInteger(p.points) && Number.isInteger(p.max) && p.points >= 0 && p.points <= p.max)
{
  const all = { request: 0.5, taste: 0.5, catalog: 0.5, fresh: 1 }
  check('all four parts: 60, 20, 10, 10', JSON.stringify(matchOf(all).parts.map((p) => [p.key, p.max])) === '[["request",60],["taste",20],["catalog",10],["fresh",10]]')
  check('nothing asked for and no taste known: no match at all', matchOf({ ...all, request: null, taste: null }) === null)
  check('nothing asked for: the taste stands in for the request', JSON.stringify(matchOf({ ...all, request: null }).parts.map((p) => [p.key, p.max])) === '[["taste",75],["catalog",12],["fresh",13]]', matchOf({ ...all, request: null }))
  let ok = true
  let n = 0
  for (const taste of [null, 0, 0.33, 0.5, 1]) for (const catalog of [null, 0, 0.17, 0.5, 0.996]) for (const fresh of [null, 0, 1]) for (let request = 0; request <= 1; request += 0.07) {
    const m = matchOf({ request, taste, catalog, fresh })
    n++
    if (!sound(m) || m.score > 100 || m.parts.length !== 1 + [taste, catalog, fresh].filter((x) => x !== null).length) ok = false
  }
  check(`whole points that add up to the score, maxima that add up to 100, over ${n} combinations`, ok)
  check('a part without data is left out and the rest share its points', JSON.stringify(matchMaxima(['request', 'catalog', 'fresh'])) === '{"request":75,"catalog":12,"fresh":13}' && JSON.stringify(matchMaxima(['request', 'catalog'])) === '{"request":86,"catalog":14}' && matchMaxima(['request']).request === 100, [matchMaxima(['request', 'catalog', 'fresh']), matchMaxima(['request', 'catalog'])])

  const w = genreWeights([{ name: 'Romance', series_count: 3000 }, { name: 'School', series_count: 450 }, { name: 'Gore', series_count: 2 }, { name: 'New' }])
  check('a rarer genre weighs more, within 1 to 2', w('Romance') === 1 && w('School') > 1.3 && w('Gore') === 2 && w('New') === 1 && w('unheard of') === 1)
  check('without counts all genres weigh the same', genreWeights([{ name: 'Romance' }])('Romance') === 1)
  const rare = genreCoverage(['Romance', 'Gore'], ['Gore'], w)
  const common = genreCoverage(['Romance', 'Gore'], ['Romance'], w)
  check('having the rare one of two genres is worth more than having the common one', rare > common && common > 0 && genreCoverage(['Romance', 'Gore'], ['Romance', 'Gore', 'Drama'], w) === 1)
  check('either one alone is clearly less than both, more than taste could make up for', 60 * (1 - rare) > 20)
  check('requestFit leaves out what was not asked for', requestFit({ genres: 1, creator: null, site: null, story: null, limits: null }) === 1 && requestFit({ genres: null, creator: null, site: null, story: null, limits: null }) === null && requestFit({ genres: 1, creator: 0, site: null, story: null, limits: null }) < 0.7)

  check('percentile: the middle when alone or all equal, never 1', percentile(3, [3]) === 0.5 && percentile(0, [0, 0, 0]) === 0.5 && percentile(9, [1, 2, 9]) < 1 && percentile(9, [1, 2, 9]) > percentile(2, [1, 2, 9]) && percentile(1, []) === 0.5)
  check('…so first of many counts for more than first of three', percentile(1, [0, 0, 1]) < percentile(1, [...Array(99).fill(0), 1]))
  check('older: dated and past twelve months; undated is unknown, not old', isOlder('2020-01-10', TODAY) && !isOlder(null, TODAY) && !isOlder('2026-08-01', TODAY) && !isOlder('nonsense', TODAY))

  const row = (genre_names, author_names = [], rid = 'x') => ({ id: rid, genre_names, author_names })
  const p = tasteProfile([{ row: row(['Fantasy', 'Short Stories'], ['Kanehito YAMADA'], 'a'), weight: 2 }], [{ row: row(['Horror'], ['B. Author'], 'b'), weight: 2 }])
  check('taste: liked above unknown above disliked', tasteFit(p, row(['Fantasy'])) > 0.7 && tasteFit(p, row(['Drama'])) === 0.5 && tasteFit(p, row(['Horror'])) < 0.3 && tasteFit(p, row([])) === 0.5)
  check('taste: a liked author, in either name order; the disliked series itself is 0', tasteFit(p, row(['Horror'], ['Yamada Kanehito'])) >= 0.9 && tasteFit(p, row(['Fantasy'], ['B. Author'])) <= 0.3 && tasteFit(p, row(['Fantasy'], [], 'b')) === 0)
  const known = tasteProfile([], [{ row: row(['Fantasy', 'Romance'], [], 'c'), weight: 2 }], ['Fantasy'])
  check('taste: the genres being asked for are not learnt from refusals, the others are', tasteFit(known, row(['Fantasy'])) === 0.5 && tasteFit(known, row(['Fantasy', 'Romance'])) < 0.3)
  check('taste: a format is not a taste, and nothing known is null', tasteFit(p, row(['Short Stories'])) === 0.5 && tasteProfile([], []) === null)

  // Through the tool.
  const wide = await runTool('recommend', rec({ genres: ['Fantasy', 'Romance'] }), { ...ctxOf(fakeDb({ more: [giant] })), shown: [] })
  check('every card of an ask with a condition carries a sound match, in falling order', wide.cards.length === 6 && wide.cards.every((c) => sound(c.match)) && wide.cards.every((c, i) => i === 0 || c.match.score <= wide.cards[i - 1].match.score), wide.cards.map((c) => c.match))
  check('one of two asked genres scores clearly below both', wide.cards[3].match.score - wide.cards[4].match.score >= 15, wide.cards.map((c) => c.match.score))
  check('the model reads the same score, and what it means', wide.result.items.every((x, i) => x.match === wide.cards[i].match.score) && /not a rating/.test(wide.result.score_meaning))
  check('notes on the parts are short, in Thai, and claim nothing', wide.cards.flatMap((c) => c.match.parts).every((x) => x.note && x.note.length <= 110 && !FORBIDDEN.test(x.note)), wide.cards[0].match)
  check('without ctx.shown the fresh part is left out', (await run(fakeDb(), { genres: ['Fantasy'] })).cards.every((c) => sound(c.match) && !c.match.parts.some((x) => x.key === 'fresh' || x.key === 'taste')))
  for (const [label, input] of [['a type', { item_type: 'manga' }], ['a publisher', { publisher: 'luckpim' }], ['a length', { max_volumes: 4 }]]) check(`${label} alone is a condition`, (await run(fakeDb(), input)).cards.every((c) => sound(c.match)))
  const unfinished = await run(fakeDb(), { genres: ['Comedy'], completed_only: true })
  check('a wish that had to be ignored costs points', sound(unfinished.cards[0].match) && unfinished.cards[0].match.parts[0].points < unfinished.cards[0].match.parts[0].max, unfinished.cards[0].match)
  const dateless = fakeDb({ more: [{ id: id(560), title: 'DATED', series_type: 'artbook', publisher_id: P.siam, genre_names: ['Fantasy'], latest: '2018-01-01' }, { id: id(561), title: 'UNDATED', series_type: 'artbook', publisher_id: P.siam, genre_names: ['Fantasy'] }] })
  const signalsOf = dateless.seriesSignals
  dateless.seriesSignals = async (ids) => (await signalsOf(ids)).map((s) => (s.id === id(561) ? { ...s, latest_publication_date: null } : s))
  const undated = await run(dateless, { genres: ['Fantasy'], item_type: 'artbook' })
  check('a series without a recorded date does not score below a dated one', undated.cards.find((c) => c.id === id(561)).match.score >= undated.cards.find((c) => c.id === id(560)).match.score, undated.cards.map((c) => [c.title, c.match.score]))
}

// ---------------------------------------------------------------------------
console.log('== 9. Selection')
{
  let n = 0
  const make = (publisher, fit, score, over = {}) => ({ id: `s${String(++n).padStart(3, '0')}`, publisher, fit, score, shown: false, older: false, seldom: false, family: null, sameCreator: false, ...over })
  const pubs = (xs) => new Set(xs.map((x) => x.publisher)).size
  const pick = (items, o = {}) => selectPicks(items, { today: TODAY, ...o })

  const crowded = [...Array.from({ length: 10 }, (_, i) => make('A', 1, 100 - i)), make('B', 1, 80), make('C', 1, 79)]
  const a = pick(crowded)
  check('six picks, three publishers, when a large one holds the top ten', a.length === 6 && pubs(a) === 3, a)
  check('…best score first', a.every((x, i) => i === 0 || x.score <= a[i - 1].score))
  check('a named publisher or spread off: the order of the scores', pick(crowded, { spread: false }).map((x) => x.score).join() === '100,99,98,97,96,95')
  const worse = [...Array.from({ length: 6 }, (_, i) => make('A', 1, 100 - i)), make('B', 0.8, 85), make('C', 0.5, 60, { older: true })]
  check('never a clearly worse fit for balance, nor for the older slot', pick(worse).every((x) => x.publisher === 'A'), pick(worse))
  const few = [make('A', 1, 99), make('A', 1, 98), make('A', 1, 97), make('B', 0.4, 50)]
  check('too few series: all of them', pick(few).length === 4)
  const deep = [...Array.from({ length: 4 }, (_, i) => make('A', 1, 100 - i)), make('A', 0.7, 80), make('A', 0.7, 79), make('B', 0.7, 71), make('C', 0.7, 70)]
  check('the next step of fit goes to publishers not yet there', pubs(pick(deep)) === 3, pick(deep))

  const six = ['A', 'B', 'C', 'D', 'E', 'F'].map((x, i) => make(x, 1, 100 - i))
  const withOld = pick([...six, make('G', 1, 88, { older: true }), make('H', 1, 90, { seldom: true })])
  check('one place goes to an older series that fits as well', withOld.length === 6 && withOld.filter((x) => x.older).length === 1 && withOld.at(-1).older && !withOld.some((x) => x.id === six[5].id), withOld)
  check('…to a seldom reached one when none is older', pick([...six, make('H', 1, 90, { seldom: true })]).some((x) => x.seldom))
  check('…and to nobody when one is already among the picks', pick([{ ...six[0], older: true }, ...six.slice(1), make('G', 1, 88, { older: true })]).filter((x) => x.older).length === 1)
  const tight = pick([make('A', 1, 99), make('A', 1, 98), make('A', 1, 97), make('A', 1, 96), make('B', 1, 80), make('C', 1, 79), make('A', 1, 70, { older: true })])
  check('…without losing the third publisher', pubs(tight) === 3 && tight.some((x) => x.older), tight)

  const seen = pick([...Array.from({ length: 5 }, (_, i) => make('A', 1, 90 - i, { shown: true })), ...['A', 'A', 'B', 'B'].map((x) => make(x, 1, 85)), make('C', 0.6, 70)])
  check('unseen ones that fit equally come before anything already shown', seen.filter((x) => !x.shown).length === 4 && seen.filter((x) => x.shown).length === 2 && !seen.some((x) => x.publisher === 'C'), seen)
  const kin = pick([make('A', 1, 99, { family: 'x' }), make('A', 1, 98, { family: 'x' }), make('B', 1, 97, { family: 'x' }), ...six.map((x) => ({ ...x, score: 50 }))])
  check('one relative of the liked title is enough', kin.filter((x) => x.family).length === 1)
  const same = pick([...Array.from({ length: 5 }, () => make('A', 1, 95, { sameCreator: true })), ...six.map((x) => ({ ...x, fit: 0.6, score: 60 }))])
  check('at most two by the liked author, unless nothing else is left', same.filter((x) => x.sameCreator).length === 2 && pick(Array.from({ length: 5 }, () => make('A', 1, 95, { sameCreator: true }))).length === 5)

  const equals = Array.from({ length: 40 }, (_, i) => make(`P${i}`, 1, 90))
  const day = (today) => selectPicks(equals, { today }).map((x) => x.id).join()
  check('equals keep their order within a day and take turns between days', day('2026-12-22') === day('2026-12-22') && day('2026-12-22') !== day('2026-12-23'))
  const spread = Array.from({ length: 2000 }, (_, i) => rotation(id(i), TODAY))
  check('the rotation is even, also over ids that differ in one digit', spread.every((x) => x >= 0 && x < 1) && Math.abs(total(spread) / 2000 - 0.5) < 0.03)
}

// ---------------------------------------------------------------------------
console.log('== 10. Shown, rejected, taste, story')
{
  const call = (db, input, extra, lang = 'th') => runTool('recommend', rec(input), { ...ctxOf(db, lang), ...extra })
  const refs = (r) => r.cards.map((c) => ({ kind: 'series', id: c.id }))
  const ask = { genres: ['Fantasy'] }
  const first = await call(fakeDb(), ask, { shown: [], rejected: [] })
  const again = await call(fakeDb(), ask, { shown: refs(first), rejected: [] })
  check('shown: asking again brings the unseen ones first', again.cards.slice(0, 3).every((c) => !refs(first).some((x) => x.id === c.id)), again.cards.map((c) => c.title))
  check('…and one that comes back has lost the fresh points and is marked', again.cards.filter((c) => refs(first).some((x) => x.id === c.id)).every((c) => c.match.parts.find((p) => p.key === 'fresh').points === 0) && again.cards.every((c, i) => !!again.result.items[i].already_shown === refs(first).some((x) => x.id === c.id)))

  let rejected = []
  let rounds = 0
  let back = 0
  let last
  do {
    last = await call(fakeDb(), ask, { shown: rejected, rejected })
    back += (last.cards ?? []).filter((c) => rejected.some((x) => x.id === c.id)).length
    rejected = [...rejected, ...refs(last)]
  } while (last.cards.length && ++rounds < 10)
  const everyFantasy = fakeDb().catalog.series.filter((s) => s.genre_names.includes('Fantasy')).length
  check('rejected: nothing ever comes back, until every series that fits was offered once', back === 0 && rejected.length === everyFantasy && rounds < 10, [back, rejected.length, everyFantasy])
  check('…then it says so instead of repeating', last.result.items.length === 0 && last.result.everything_turned_down === true && new RegExp(`already turned down everything that fits \\(${everyFantasy} series\\)`).test(last.result.note) && !/Loosen/.test(last.result.note), last.result)
  const finished = await call(fakeDb(), { genres: ['Romance'], completed_only: true }, { rejected: [{ kind: 'series', id: S.long }] })
  check('…also when the only finished one was turned down: no unfinished one instead', finished.result.items.length === 0 && finished.result.everything_turned_down === true, finished.result)

  const volume = fakeDb().catalog.books.find((b) => b.series_id === S.witch)
  for (const [label, ref] of [['with its series', { kind: 'book', id: volume.id, seriesId: S.witch }], ['without it: the book is read', { kind: 'book', id: volume.id, reason: 'not_the_one' }]]) {
    const r = await call(fakeDb(), { genres: ['Comedy'] }, { rejected: [ref] })
    check(`the series of a rejected book stays away (${label})`, !r.cards?.some((c) => c.id === S.witch) && r.result.everything_turned_down === true, r.result)
  }

  const taste = await call(fakeDb(), {}, { taste: { liked: [S.witch], disliked: [] } })
  check('nothing asked for: picks close to what they liked, scored by that, without the liked one itself', taste.cards.length > 0 && taste.cards.every((c) => sound(c.match) && c.match.parts[0].key === 'taste' && c.id !== S.witch), taste.cards.map((c) => c.match))
  check('…and the model is told why, but no titles', /has, wants or opened/.test(taste.result.note) && !/WITCH/i.test(taste.result.note), taste.result.note)
  const onlyDown = await call(fakeDb(), {}, { taste: { liked: [], disliked: [S.witch] } })
  check('only a dislike known and nothing asked for: no match', onlyDown.cards.every((c) => c.match === undefined))

  // Owned, wanted and opened, each on its own.
  const inFantasy = (await call(fakeDb(), ask, { shown: [] })).cards.map((c) => c.id)
  const target = inFantasy[inFantasy.length - 1]
  const nearestStory = (seeds, ids) => new Map(ids.filter((x) => x !== seeds[0]).map((x) => [x, { seed: seeds[0], value: x === target ? 1 : 0.2 }]))
  const shelfDb = (shelf) => Object.assign(fakeDb(), { shelfSeriesIds: async () => ({ owned: [], want: [], ...shelf }) })
  for (const [label, db, ctx, words] of [
    ['owned', shelfDb({ owned: [S.long] }), { userId: 'u' }, 'ที่คุณมี'],
    ['wanted', shelfDb({ want: [S.long] }), { userId: 'u' }, 'ที่คุณอยากได้'],
    ['opened', fakeDb(), { taste: { liked: [], disliked: [], viewed: [S.long] } }, 'ที่คุณเคยเปิดดู'],
  ]) {
    const r = await call(db, ask, { shown: [], nearestStory, ...ctx })
    const note = r.cards[0].match.parts.find((p) => p.key === 'taste')?.note ?? ''
    check(`${label}: the series with the closest story comes first and its card says why`, r.cards[0].id === target && note.includes(words) && r.cards.every((c) => sound(c.match)), [r.cards.map((c) => c.match.score), note])
    check(`…${label}: equal fits no longer share one score`, new Set(r.cards.map((c) => c.match.score)).size > 1, r.cards.map((c) => c.match.score))
  }
  // Two very different series: S.long's kind scores higher everywhere, S.witch's must still get its share.
  const all = fakeDb().catalog.series.map((x) => x.id)
  const twoSeeds = (seeds, ids) => new Map(ids.map((x) => (all.indexOf(x) % 2 ? [x, { seed: S.long, value: 1 }] : [x, { seed: S.witch, value: 0.7 }])))
  const both = await call(fakeDb(), {}, { shown: [], taste: { liked: [], disliked: [], viewed: [S.long, S.witch] }, nearestStory: twoSeeds })
  const ofWitch = both.cards.filter((c) => all.indexOf(c.id) % 2 === 0).length
  check('nothing asked for: two different tastes share the list', both.cards.length === 6 && ofWitch >= 2 && ofWitch <= 4, both.cards.map((c) => [c.title, c.match.score]))
  const wants = await call(shelfDb({ want: [inFantasy[0]], owned: [inFantasy[1]] }), ask, { shown: [], userId: 'u' })
  check('what they have or want already is not suggested to them', !wants.cards.some((c) => c.id === inFantasy[0] || c.id === inFantasy[1]), wants.cards.map((c) => c.title))
  const brokenNear = await call(fakeDb(), ask, { shown: [], taste: { liked: [S.long], disliked: [] }, nearestStory: () => { throw new Error('x') } })
  check('a story comparison that fails leaves genres and authors', brokenNear.cards.length === 6 && brokenNear.cards.every((c) => sound(c.match)))
  const liked = await call(fakeDb(), ask, { shown: [], taste: { liked: [S.witch], disliked: [id(200)] } })
  check('taste: its part is there and the match stays sound', liked.cards.every((c) => sound(c.match) && c.match.parts.find((p) => p.key === 'taste')?.max === 20), liked.cards[0].match)
  check('…and it is not told to the model', !/taste|ชอบ/.test(JSON.stringify(liked.result)))
  const romance = (r) => r.cards.filter((c) => r.result.items.find((x) => x.id === c.id).genres.includes('Romance')).length
  const refusedRomance = await call(fakeDb(), ask, { shown: [], rejected: [{ kind: 'series', id: id(200), reason: 'wrong_genre' }, { kind: 'series', id: id(204), reason: 'wrong_genre' }] })
  check('turned down as the wrong genre: what else they share moves down', romance(refusedRomance) === 0, refusedRomance.result.items.map((x) => x.genres))
  const readBefore = await call(fakeDb(), ask, { shown: [], rejected: [{ kind: 'series', id: id(200), reason: 'already_read' }] })
  check('already read says nothing about taste', readBefore.cards.every((c) => !c.match.parts.some((p) => p.key === 'taste')))
  const tasteDown = fakeDb()
  const readSignals = tasteDown.seriesSignals
  tasteDown.seriesSignals = async (ids) => {
    if (ids.length === 1) throw new Error('boom')
    return readSignals(ids)
  }
  const without = await call(tasteDown, ask, { taste: { liked: [S.witch], disliked: [] } })
  check('taste that cannot be read is left out, not guessed', without.cards.length === 6 && without.cards.every((c) => sound(c.match) && !c.match.parts.some((p) => p.key === 'taste')))

  const queries = []
  const near = id(207)
  const storySimilarity = async (query, ids) => {
    queries.push([query, ids.length])
    return new Map([[near, 0.95], [id(201), 0.1]])
  }
  const story = await call(fakeDb(), { like: ['witch watch'] }, { storySimilarity })
  const plain = await call(fakeDb(), { like: ['witch watch'] }, {})
  check('story similarity: asked with the seed and every candidate', queries.length === 1 && queries[0][0].seedSeriesIds.join() === S.witch && queries[0][0].words === null && queries[0][1] > 6, queries)
  check('…a close story comes first, a far one does not come', story.cards[0].id === near && !story.cards.some((c) => c.id === id(201)) && story.cards.every((c) => sound(c.match)), story.cards.map((c) => [c.title, c.match.score]))
  check('…no liked title and no words: it is not asked', (await call(fakeDb(), ask, { storySimilarity }), queries.length === 1))
  check('…the visitor’s own words are passed on', (await call(fakeDb(), ask, { storySimilarity, storyWords: 'มังกร' }), queries[1][0].words === 'มังกร' && queries[1][0].seedSeriesIds.length === 0))
  for (const [label, broken] of [['fails', async () => { throw new Error('x') }], ['throws at once', () => { throw new Error('x') }], ['knows nothing', async () => new Map()]]) {
    const r = await call(fakeDb(), { like: ['witch watch'] }, { storySimilarity: broken })
    check(`…when it ${label}: the same picks as without it`, JSON.stringify(r.cards) === JSON.stringify(plain.cards))
  }
}

// ---------------------------------------------------------------------------
console.log('== 11. "Like X"')
{
  const more = [
    { id: id(570), title: 'STAR SAGA ภาคโหมโรง', genre_names: ['Comedy', 'Short Stories'], author_names: ['S. Writer'], volumes: 1 },
    { id: id(571), title: 'STAR SAGA ART BOOK', series_type: 'artbook', volumes: 1 },
    { id: id(572), title: 'STAR SAGA ดาวตก', genre_names: ['Romance', 'Short Stories'], author_names: ['S. Writer'], volumes: 9 },
    { id: id(573), title: 'STAR SAGA ดาวรุ่ง', genre_names: ['Romance'], author_names: ['S. Writer'], volumes: 12 },
    { id: id(574), title: 'TEN TALES', genre_names: ['Short Stories'], publisher_id: P.siam, volumes: 3 },
    { id: id(575), title: 'LONELY PROLOGUE', genre_names: ['Fantasy', 'Short Stories'], volumes: 1 },
    { id: id(576), title: 'NO GENRES', volumes: 2 },
  ]
  const withFormat = () => {
    const db = fakeDb({ more })
    db.catalog.genres.push({ id: id(14), name: 'Short Stories', slug: 'short-stories' })
    return db
  }
  check('formats are told from story genres', isFormatGenre('Short Stories') && isFormatGenre('รวมเรื่องสั้น') && !isFormatGenre('Fantasy') && !isFormatGenre('Slice of Life'))
  const main = await run(withFormat(), { like: ['star saga'] })
  check('the main series is the seed, not the prologue, the art book or the first hit', main.result.based_on.like[0] === 'STAR SAGA ดาวรุ่ง' && main.result.based_on.genres.join() === 'Romance' && main.result.note === undefined, main.result.based_on)
  check('…and at most one of its other editions is recommended', main.result.items.filter((x) => /STAR SAGA/.test(x.title)).length <= 1, titles(main))
  const exact = await run(withFormat(), { like: ['STAR SAGA ภาคโหมโรง'] })
  check('a side book named by its own title is the seed', exact.result.based_on.like[0] === 'STAR SAGA ภาคโหมโรง' && exact.result.based_on.genres.join() === 'Comedy', exact.result.based_on)
  const lonely = await run(withFormat(), { like: ['lonely'] })
  check('only a side book in the catalog: its story genre counts, the format does not', lonely.result.based_on.genres.join() === 'Fantasy' && !titles(lonely).includes('TEN TALES') && /closest entry is a side book/.test(lonely.result.note), [lonely.result.based_on, titles(lonely), lonely.result.note])
  const asked = await run(withFormat(), { genres: ['Short Stories'] })
  check('asked for by name, short stories are a wish like any other', titles(asked).includes('TEN TALES') && asked.cards.every((c) => sound(c.match)), titles(asked))
  const bare = await run(withFormat(), { like: ['no genres'] })
  check('a liked title without genres: says so instead of picking at random', bare.result.items.length === 0 && /records no genre/.test(bare.result.note), bare.result)
  const slow = Object.assign(new Error('timeout'), { code: '57014' })
  const timedOut = await run(fakeDb({ fail: { searchSeries: slow } }), { like: ['frieren'] })
  check('a search that timed out is not reported as "not in the catalog"', timedOut.isError === true && !/not in the catalog/i.test(JSON.stringify(timedOut.result)), timedOut.result)
  const partly = await run(fakeDb({ fail: { searchSeries: slow } }), { like: ['frieren'], genres: ['Fantasy'] })
  check('…and with a genre given, the genre is used', partly.cards.length === 6 && /Could not be looked up in time/.test(partly.result.note), partly.result.note)
  const genreOnly = await run(withFormat(), { like: ['lonely'] })
  check('sharing one broad genre with X is not a near-perfect match', genreOnly.cards.every((c) => c.match.score < 80), genreOnly.cards.map((c) => c.match.score))
}


console.log(`\n== ${pass} passed, ${fail} failed`)
if (fail) console.log('Failures:\n  ' + failures.join('\n  '))
process.exitCode = fail ? 1 : 0
