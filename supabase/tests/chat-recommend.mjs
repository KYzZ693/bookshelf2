// How the Librarian scores recommendations (supabase/functions/chat/core/recommendScore.ts and the
// `recommend` tool). Fakes only: nothing here talks to a network. Run by `npm run test:chat`.
//
//   1. quality(): range, monotonicity, weights
//   2. relevance decides first; quality only orders equal relevance
//   3. no preference: ordered by quality, two per publisher
//   4. readers' shelves (series_popularity): missing, failing, present
//   5. reasons: true facts in the visitor's language, never a popularity claim
//   6. supabaseDb: the new reads against a stub client
//   7. "recommend anything" on a small model: the loop asks the catalog before the model speaks
import { NOW, P, fakeDb, id } from './chat-fakes.mjs'

const core = (f) => import(new URL(`../functions/chat/core/${f}`, import.meta.url).href)
const { quality, qualityParts, qualityFacts, finalScore, isActive, monthYear, looksLikeOpenRecommendation, QUALITY_WEIGHTS, QUALITY_SPAN, MIN_READERS_SHOWN } = await core('recommendScore.ts')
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

  const grid = { specials: [0, 1, 2, 4, 8, 40], merch: [0, 1, 5, 15, 60], volumes: [0, 1, 3, 10, 30, 110], active: [false, true], readers: [null, 0, 5, 12, 100, 4000] }
  let inRange = true
  let monotone = true
  let count = 0
  for (const specials of grid.specials) for (const merch of grid.merch) for (const volumes of grid.volumes) for (const active of grid.active) for (const readers of grid.readers) {
    const s = { specials, merch, volumes, active, readers }
    const q = quality(s)
    count++
    if (!(q >= 0 && q <= 1) || !Number.isFinite(q)) inRange = false
    // one step up in any one signal never lowers quality
    const ups = [{ ...s, specials: specials + 1 }, { ...s, merch: merch + 1 }, { ...s, volumes: volumes + 1 }, { ...s, active: true }, ...(readers === null ? [] : [{ ...s, readers: readers + 1 }])]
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
  check('quality is worth less than one shared genre', QUALITY_SPAN > 0 && QUALITY_SPAN < 1 && finalScore(1, 1) < finalScore(2, 0) && finalScore(0, 1) < finalScore(1, 0))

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
    check(`${label}: both series with two genres come before the one-genre giant`, titles(r).join(' > ') === 'BOTH GENRES, ONE SPECIAL > BOTH GENRES, NOTHING ELSE > ONE GENRE GIANT > ONE GENRE, PLAIN', titles(r))
    const g = scoreOf(r, GIANT)
    check(`${label}: the giant has the highest possible quality and the lower relevance`, g.relevance === 1 && g.quality === 1 && scoreOf(r, id(501)).relevance === 2 && scoreOf(r, id(501)).quality < 0.1 && scoreOf(r, id(502)).relevance === 2, r.scores)
  }
  const mixed = await run(fakeDb({ more: [giant], merch: { [GIANT]: 20 } }), { genres: ['Fantasy', 'Romance'] })
  check('in the mixed catalog the giant is the first of the one-genre series', mixed.scores.findIndex((x) => x.id === GIANT) === mixed.scores.findIndex((x) => x.relevance === 1) && mixed.scores[0].relevance === 2, mixed.scores)
  // Three of the four two-genre series there are Luckpim's: the two-per-publisher rule must not trade the third for a one-genre series.
  check('two per publisher never trades a better fit for a worse one', mixed.scores.slice(0, 4).every((x) => x.relevance === 2) && mixed.scores[4].id === GIANT && mixed.result.items.filter((x) => x.publisher === 'Luckpim').length === 3, mixed.result.items.map((x) => [x.title, x.publisher]))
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
  check('"like X": the same author comes before a one-genre series of any quality', like.result.items[0].why.includes('Kanehito Yamada') && like.result.items[1].why.includes('Kanehito Yamada') && like.result.items[2].id === GIANT, like.result.items.map((x) => [x.title, x.why]))
  // A publisher's name entered as an author on many series is not "the same author".
  const label = [
    { id: id(540), title: 'LABELLED SEED', author_names: ['Real Person', 'Label Inc'] },
    { id: id(541), title: 'BY THE SAME PERSON', author_names: ['Real Person'], publisher_id: P.siam },
    ...Array.from({ length: 10 }, (_, i) => ({ id: id(550 + i), title: `LABEL ONLY ${i}`, author_names: ['Label Inc'], volumes: 30, specials: 8, latest: '2026-12-01', publisher_id: i % 2 ? P.phoenix : P.siam })),
  ]
  const labelled = await run(fakeDb({ more: label }), { like: ['labelled seed'] })
  check('a name credited on many series does not count as the same author', labelled.result.items[0].id === id(541) && labelled.result.items[0].why === 'same author (Real Person)' && labelled.result.items.every((x) => !/Label Inc/.test(x.why ?? '')) && labelled.scores[0].relevance === 3 && labelled.scores.slice(1).every((x) => x.relevance === 0), labelled.result.items.map((x) => [x.title, x.why]))
  const unknown = await run(fakeDb({ more: label, fail: { authorReach: new Error('boom') } }), { like: ['labelled seed'] })
  check('…and when that count cannot be read, the reply still comes', !unknown.isError && unknown.result.items.length === 6)
  check('the limits still apply before scoring', (await run(fakeDb({ more: [giant] }), { genres: ['Fantasy'], max_volumes: 10 })).result.items.every((x) => x.id !== GIANT && x.regular_volumes <= 10))
}

// ---------------------------------------------------------------------------
console.log('== 3. No preference')
{
  const r = await run(fakeDb({ more: [giant], merch: { [GIANT]: 20 } }), {})
  check('the series with the most to show for is first', r.result.items[0].id === GIANT && r.result.items[1].title === 'WITCH WATCH', titles(r))
  check('ordered by quality, relevance 0 for all', r.scores.every((x) => x.relevance === 0) && r.scores.every((x, i) => i === 0 || x.quality <= r.scores[i - 1].quality + 1e-12), r.scores)
  const perPublisher = {}
  for (const x of r.result.items) perPublisher[x.publisher] = (perPublisher[x.publisher] ?? 0) + 1
  check('six picks, at most two per publisher', r.result.items.length === 6 && Object.values(perPublisher).every((n) => n <= 2), perPublisher)
  check('the note says what the order is, and no longer "recent series"', /most to show for/.test(r.result.note) && !/recent series/.test(r.result.note), r.result.note)
  check('a card without a genre reason still shows its facts', r.cards[0].subtitle.startsWith('มีฉบับพิเศษ 10 แบบ'), r.cards[0].subtitle)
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
  check('seriesSignals: 400 ids in slices of 150 from series_overview, numbers and lists normalised', signals.length === 400 && client.requests.map((r) => r.in[1].length).join() === '150,150,100' && client.requests.every((r) => r.table === 'series_overview' && !/description|cover_url|title/.test(r.columns)) && signals[0].regular_volume_count === 7 && signals[0].special_volume_count === 0 && Array.isArray(signals[0].genre_names))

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

console.log(`\n== ${pass} passed, ${fail} failed`)
if (fail) console.log('Failures:\n  ' + failures.join('\n  '))
process.exitCode = fail ? 1 : 0
