// Measures the Librarian before and after the v2 work (prompts/chatbot-v2.workflow.md):  npm run test:chat:v2
//
// The same file runs unchanged on the old and the new code. Everything v2 adds (match scores, the
// shown / rejected / taste fields) is read defensively: missing means "absent" in the report, never a crash.
// It is a measurement, not a test: it exits 0 whatever the numbers are, and 1 only when it could not run.
//
//   (a) tools          40 recommend asks through runTool against the hosted catalog. No model.
//   (b) conversations  10 conversations that turn answers down, then 8 description questions, on qwen3:8b
//                      through the local server (scripts/chat-local/app.mjs) in this process, over HTTP.
//
//   --part=a | b       run one part only (default both)
//   --only=key,key     only these asks, conversations or descriptions (keys below)
//   --out=<file.md>    where the report goes (default prompts/chatbot-v2.eval-after.md); text under the NOTES
//                      line of an existing report is kept
//   --json=<file>      also save every raw record
//   --typed-only       part (b): send the cards back as shown but never as rejected, as if the visitor only typed
//                      "not this one". Measures whether the server understands the words by itself.
//   OLLAMA_URL         default http://127.0.0.1:11435
//   CHAT_V2_MODEL      default qwen3:8b
//   DESCRIBE_DIR       default .describe
//
// Hosted catalog: reads only, signed out, through the publishable key in .env.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listen } from './chat-fakes.mjs'
import { createClient } from '@supabase/supabase-js'
import { openDescribeIndex } from '../../scripts/describe/lib/load.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const core = (f) => import(new URL(`../functions/chat/core/${f}`, import.meta.url).href)
const { runTool } = await core('tools.ts')
const { supabaseDb } = await core('supabaseDb.ts')
const { bangkokToday, fold } = await core('util.ts')

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null
const has = (name) => process.argv.includes(`--${name}`)
const PART = arg('part') ?? 'both'
if (!['a', 'b', 'both'].includes(PART)) {
  console.error('--part is a or b')
  process.exit(1)
}
const ONLY = (arg('only') ?? '').split(',').filter(Boolean)
const wanted = (x) => !ONLY.length || ONLY.includes(x.key)
const OUT = path.resolve(ROOT, arg('out') ?? 'prompts/chatbot-v2.eval-after.md')
const TYPED_ONLY = has('typed-only')
const OLLAMA = (process.env.OLLAMA_URL || 'http://127.0.0.1:11435').replace(/\/+$/, '')
const MODEL = process.env.CHAT_V2_MODEL || 'qwen3:8b'
const DESCRIBE_DIR = path.resolve(ROOT, process.env.DESCRIBE_DIR || '.describe')
const NOTES_MARK = '<!-- NOTES: everything below this line is kept when the eval is run again -->'

const fileEnv = Object.fromEntries(
  fs
    .readFileSync(path.join(ROOT, '.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]),
)
const supabaseUrl = (process.env.VITE_SUPABASE_URL || fileEnv.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
const supabaseKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || fileEnv.VITE_SUPABASE_PUBLISHABLE_KEY
if (!supabaseUrl || !supabaseKey) {
  console.error('.env has no VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY: the hosted catalog cannot be read.')
  process.exit(1)
}
const db = supabaseDb(createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false, autoRefreshToken: false } }), null)
const today = bangkokToday(new Date())

// --- Shared helpers ----------------------------------------------------------------------------
const pct = (n, of) => (of ? `${((100 * n) / of).toFixed(1)}% (${n}/${of})` : '- (0/0)')
const sec = (ms) => (ms === null || ms === undefined ? '-' : (ms / 1000).toFixed(1))
const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  if (!s.length) return null
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
const max = (xs) => (xs.length ? Math.max(...xs) : null)
const sum = (xs) => xs.reduce((a, b) => a + b, 0)
const cell = (v) => String(v ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim()
const keyOf = (x) => `${x.kind}:${x.id}`
const isItem = (c) => c.kind === 'series' || c.kind === 'book'
const refOf = (c) => ({ kind: c.kind, id: c.id, ...(c.seriesId ? { seriesId: c.seriesId } : {}) })
/** Newest first, one entry per item, at most 60: what the browser sends. */
const addRefs = (list, refs) => {
  const keys = new Set(refs.map(keyOf))
  return [...refs, ...list.filter((r) => !keys.has(keyOf(r)))].slice(0, 60)
}
/** A card that gives a rejected item back: the item itself, or any volume of a rejected series. */
const comesBack = (card, rejected) => rejected.some((r) => keyOf(r) === keyOf(card) || (r.kind === 'series' && card.seriesId === r.id))

/** 'absent', 'ok', or what is wrong with the score. */
function checkMatch(m) {
  if (m === undefined || m === null) return 'absent'
  if (!Number.isInteger(m.score) || m.score < 0 || m.score > 100) return `score ${m.score} is not a whole number from 0 to 100`
  if (!Array.isArray(m.parts) || !m.parts.length) return 'no parts'
  if (m.parts.some((p) => !Number.isInteger(p.points) || !Number.isInteger(p.max) || p.points < 0 || p.points > p.max)) return 'a part is out of its range'
  if (sum(m.parts.map((p) => p.points)) !== m.score) return `parts add up to ${sum(m.parts.map((p) => p.points))}, score is ${m.score}`
  if (sum(m.parts.map((p) => p.max)) !== 100) return `the parts' max adds up to ${sum(m.parts.map((p) => p.max))}`
  return 'ok'
}
const tally = (xs) => {
  const m = new Map()
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
  return [...m].sort((a, b) => b[1] - a[1])
}

// "Old" is judged here and not by the core's isActive, so a change to the scoring cannot move the yardstick:
// a year back from today, by the newest dated book of the series.
const yearAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10)
const ageOf = (signal) => (!signal?.latest_publication_date ? 'undated' : signal.latest_publication_date.slice(0, 10) < yearAgo ? 'old' : 'recent')
async function signalsOf(ids) {
  const out = new Map()
  for (let i = 0; i < ids.length; i += 150) for (const s of await db.seriesSignals(ids.slice(i, i + 150))) out.set(s.id, s)
  return out
}
const BIG_TWO = new Set(['Phoenix Next', 'Luckpim'])

const md = []
const metrics = { date: today, part: PART }
const raw = {}

// ===============================================================================================
// (a) Tool level
// ===============================================================================================
const rec = (over = {}) => ({ like: [], genres: [], item_type: null, completed_only: false, max_volumes: null, publisher: null, ...over })
const GENRES = ['Fantasy', 'Romance', 'Mystery', 'Comedy', 'Drama', 'Horror', 'Action', 'School']
const TYPES = ['manga', 'light_novel', 'novel']
const ASKS = [
  ...GENRES.flatMap((g) => TYPES.map((t) => ({ key: `${g}/${t}`.toLowerCase(), kind: 'genre', input: rec({ genres: [g], item_type: t }) }))),
  ...['Frieren', 'Witch Watch', 'One Piece', 'โทระโดระ', 'การเดินทางของคิโนะ', 'คินดะอิจิ', 'Jujutsu Kaisen', 'ขาดคุณนางฟ้าข้างห้องไป'].map((t, i) => ({ key: `like/${i + 1}`, kind: 'like', input: rec({ like: [t] }) })),
  { key: 'open/any', kind: 'open', input: rec() },
  { key: 'open/manga', kind: 'open', input: rec({ item_type: 'manga' }) },
  { key: 'open/novel', kind: 'open', input: rec({ item_type: 'novel' }) },
  { key: 'short/fantasy', kind: 'genre', input: rec({ genres: ['Fantasy'], item_type: 'manga', max_volumes: 5 }) },
  { key: 'publisher/bongkoch', kind: 'publisher', input: rec({ genres: ['Romance'], publisher: 'Bongkoch' }) },
  { key: 'publisher/siam', kind: 'publisher', input: rec({ genres: ['Action'], publisher: 'Siam Inter Comics' }) },
  { key: 'publisher/zenshu', kind: 'publisher', input: rec({ publisher: 'Zenshu' }) },
  { key: 'publisher/phoenix', kind: 'publisher', input: rec({ genres: ['Fantasy'], publisher: 'Phoenix Next' }) },
]

async function partA() {
  // Stored vectors only: without ollamaUrl no embedding model is called, so this part runs without a GPU.
  const describe = await openDescribeIndex({ dir: DESCRIBE_DIR }).catch(() => null)
  const base = { db, userId: null, today, lang: 'th', describe: describe?.index ?? null, titles: describe?.titles ?? null }
  const call = async (input, extra) => {
    const started = Date.now()
    // The hosted catalog sometimes answers "statement timeout", which the tool passes to the model as "try once more".
    let r = await runTool('recommend', input, { ...base, ...extra }, { lenient: true })
    const retried = r.isError === true
    if (retried) r = await runTool('recommend', input, { ...base, ...extra }, { lenient: true })
    return { ms: Date.now() - started, retried, error: r.isError ? cell(r.result?.error).slice(0, 160) : null, cards: r.cards ?? [], note: r.result?.note ?? null }
  }
  // One call that is not counted. On a cold connection the optional reads miss their 1.5 s limit and the first
  // list comes out in another order, which would look like variety between the three calls.
  await call(rec({ genres: ['Fantasy'] }), {})
  const rows = []
  for (const ask of ASKS.filter(wanted)) {
    const first = await call(ask.input, { shown: [], rejected: [] })
    const refs = first.cards.filter(isItem).map(refOf)
    const again = await call(ask.input, { shown: refs, rejected: [] })
    const refused = await call(ask.input, { shown: refs, rejected: refs })
    rows.push({ ...ask, first, again, refused, refs })
    console.log(`  ${ask.key}: ${first.cards.length} cards, ${new Set(first.cards.map((c) => c.publisher)).size} publishers, ${first.ms} ms${first.error ? `, ERROR ${first.error}` : ''}`)
  }
  raw.a = rows

  const signals = await signalsOf([...new Set(rows.flatMap((r) => r.first.cards.map((c) => (c.kind === 'series' ? c.id : c.seriesId)).filter(Boolean)))])
  // What the shares would be if series were drawn blindly: 450 series picked evenly through the catalog.
  const all = fs.existsSync(path.join(DESCRIBE_DIR, 'series.jsonl')) ? fs.readFileSync(path.join(DESCRIBE_DIR, 'series.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).id) : []
  const sample = all.length ? [...(await signalsOf(Array.from({ length: 450 }, (_, i) => all[Math.floor((i * all.length) / 450)]))).values()] : []
  const publishers = await db.publishers()
  const catalogSeries = sum(publishers.map((p) => p.series_count))
  const bigTwoSeries = sum(publishers.filter((p) => BIG_TWO.has(p.name)).map((p) => p.series_count))

  const stats = (set) => {
    const cards = set.flatMap((r) => r.first.cards)
    const age = cards.map((c) => ageOf(signals.get(c.kind === 'series' ? c.id : c.seriesId)))
    const repeats = (which) => ({
      back: sum(set.map((r) => r[which].cards.filter((c) => comesBack(c, r.refs)).length)),
      cards: sum(set.map((r) => r[which].cards.length)),
      same: set.filter((r) => r.refs.length && r[which].cards.length === r.refs.length && r[which].cards.every((c, i) => keyOf(c) === keyOf(r.refs[i]))).length,
      empty: set.filter((r) => r.refs.length && !r[which].cards.length).length,
    })
    return {
      asks: set.length,
      cards: cards.length,
      errors: set.filter((r) => r.first.error).length,
      empty: set.filter((r) => !r.first.error && !r.first.cards.length).length,
      bigTwo: cards.filter((c) => BIG_TWO.has(c.publisher)).length,
      publishers: tally(cards.map((c) => c.publisher ?? '(none)')),
      publishersPerAnswer: set.filter((r) => r.first.cards.length).map((r) => new Set(r.first.cards.map((c) => c.publisher ?? '(none)')).size),
      old: age.filter((a) => a === 'old').length,
      undated: age.filter((a) => a === 'undated').length,
      withOld: set.filter((r) => r.first.cards.some((c) => ageOf(signals.get(c.id)) !== 'recent')).length,
      distinct: new Set(cards.map(keyOf)).size,
      shown: repeats('again'),
      rejected: repeats('refused'),
    }
  }
  const free = rows.filter((r) => r.kind !== 'publisher')
  const named = rows.filter((r) => r.kind === 'publisher')
  const S = stats(free)
  const A = stats(rows)
  const N = stats(named)

  // "Anything" has nothing to match against, so no score is expected there. A type alone is a condition.
  const isOpen = (r) => r.key === 'open/any'
  const scored = rows.filter((r) => !isOpen(r)).flatMap((r) => ['first', 'again', 'refused'].flatMap((w) => r[w].cards.map((c) => checkMatch(c.match))))
  const openScored = rows.filter(isOpen).flatMap((r) => r.first.cards.map((c) => checkMatch(c.match)))
  const present = scored.filter((x) => x !== 'absent').length
  const sound = scored.filter((x) => x === 'ok').length
  // A wider spread of publishers must not be bought with picks that miss the ask.
  const asked = rows.filter((r) => r.input.genres.length || r.input.item_type || r.input.publisher)
  const fits = (r, c) => {
    const s = signals.get(c.id)
    return !!s && r.input.genres.every((g) => s.genre_names.includes(g)) && (!r.input.item_type || s.series_type === r.input.item_type) && (!r.input.publisher || c.publisher === r.input.publisher)
  }
  const fitting = sum(asked.map((r) => r.first.cards.filter((c) => fits(r, c)).length))
  const askedCards = sum(asked.map((r) => r.first.cards.length))
  const times = rows.flatMap((r) => [r.first.ms, r.again.ms, r.refused.ms])
  const retried = sum(rows.map((r) => ['first', 'again', 'refused'].filter((w) => r[w].retried).length))
  const thin = free.filter((r) => r.first.cards.length >= 6 && new Set(r.first.cards.map((c) => c.publisher)).size < 3)

  metrics.a = {
    asks: rows.length,
    cards: A.cards,
    big_two_share: S.cards ? S.bigTwo / S.cards : null,
    big_two_share_all_asks: A.cards ? A.bigTwo / A.cards : null,
    publishers: S.publishers.length,
    publishers_all_asks: A.publishers.length,
    publishers_per_answer_median: median(S.publishersPerAnswer),
    full_answers_under_3_publishers: thin.length,
    old_or_undated_share: S.cards ? (S.old + S.undated) / S.cards : null,
    dated_old_share: S.cards ? S.old / S.cards : null,
    answers_with_an_old_series: S.withOld,
    repeats_when_shown: A.shown.back,
    repeats_when_rejected: A.rejected.back,
    score_present: scored.length ? present / scored.length : null,
    score_sound: scored.length ? sound / scored.length : null,
    fit_share: askedCards ? fitting / askedCards : null,
    median_ms: median(times),
    slowest_ms: max(times),
    errors: rows.reduce((n, r) => n + ['first', 'again', 'refused'].filter((w) => r[w].error).length, 0),
  }

  md.push('## (a) Tool level: `recommend`, no model', '')
  md.push(`${rows.length} asks, each sent three times: plain, with the first cards passed as \`shown\`, and with them passed as \`shown\` and \`rejected\`. Shares count the cards of the plain call. "Free" asks name no publisher (${free.length}); the other ${named.length} do, so their publisher is given.`, '')
  md.push('| Measure | Free asks | All asks | Asks naming a publisher |', '|---|---|---|---|')
  const row = (name, f) => md.push(`| ${name} | ${f(S)} | ${f(A)} | ${f(N)} |`)
  row('Cards shown', (x) => x.cards)
  row('Asks answered with no card / with an error', (x) => `${x.empty} / ${x.errors}`)
  row('**Phoenix Next + Luckpim share of cards**', (x) => pct(x.bigTwo, x.cards))
  row('**Distinct publishers overall**', (x) => x.publishers.length)
  row('Publishers per answer, median (lowest to highest)', (x) => `${median(x.publishersPerAnswer) ?? '-'} (${x.publishersPerAnswer.length ? `${Math.min(...x.publishersPerAnswer)} to ${max(x.publishersPerAnswer)}` : '-'})`)
  row('**No dated book in the last 12 months, or no date**', (x) => pct(x.old + x.undated, x.cards))
  row('of which undated (says nothing about age: all of Phoenix Next is undated)', (x) => pct(x.undated, x.cards))
  row('of which dated, more than 12 months ago', (x) => pct(x.old, x.cards))
  row('Answers with at least one such series', (x) => pct(x.withOld, x.asks))
  row('Distinct series among the cards', (x) => pct(x.distinct, x.cards))
  row('**Repeats when sent again as `shown`** (cards that come back)', (x) => pct(x.shown.back, x.shown.cards))
  row('**Repeats when sent again as `rejected`** (cards that come back)', (x) => pct(x.rejected.back, x.rejected.cards))
  row('Asks whose list is identical: after shown / after rejected', (x) => `${x.shown.same} / ${x.rejected.same}`)
  row('Asks left with no card: after shown / after rejected', (x) => `${x.shown.empty} / ${x.rejected.empty}`)
  md.push('')
  md.push(`- Match score on cards of asks with a condition (all three calls): ${present ? `present on ${pct(present, scored.length)}, sound (parts add up to the score, their max to 100) on ${pct(sound, scored.length)}` : `**absent** (0/${scored.length})`}. On "recommend anything", where none is expected: ${openScored.filter((x) => x !== 'absent').length} of ${openScored.length} cards carry one.`)
  for (const [why, n] of tally(scored.filter((x) => x !== 'ok' && x !== 'absent')).slice(0, 6)) md.push(`  - ${n}: ${why}`)
  md.push(`- Cards that carry what was asked (every genre, the type, the publisher): ${pct(fitting, askedCards)} over the ${asked.length} asks with such a condition ("like X" asks are not in this number).`)
  md.push(`- Answers of six or more cards with fewer than 3 publishers, free asks: ${thin.length}${thin.length ? ` (${thin.map((r) => r.key).join(', ')})` : ''}.`)
  md.push(`- Time per call: median ${sec(median(times))} s, slowest ${sec(max(times))} s; ${retried} of ${times.length} calls needed the second try, ${metrics.a.errors} failed twice.`)
  md.push(`- For scale: the two publishers hold ${pct(bigTwoSeries, catalogSeries)} of the series in the catalog${sample.length ? `; in an even sample of ${sample.length} series ${pct(sample.filter((s) => ageOf(s) !== 'recent').length, sample.length)} have no dated book in the last 12 months or no date (${sample.filter((s) => ageOf(s) === 'undated').length} undated, ${sample.filter((s) => ageOf(s) === 'old').length} dated earlier)` : ''}.`, '')
  md.push('Publishers on the cards of the free asks: ' + S.publishers.map(([n, c]) => `${n} ${c}`).join(', ') + '.', '')
  md.push('### Per ask', '')
  md.push('| Ask | Input | Cards | Phoenix Next + Luckpim | Publishers | Old or undated | Back after shown | Back after rejected | Score | Seconds |', '|---|---|---|---|---|---|---|---|---|---|')
  for (const r of rows) {
    const c = r.first.cards
    const input = Object.entries(r.input).filter(([, v]) => v !== null && v !== false && !(Array.isArray(v) && !v.length)).map(([k, v]) => `${k}: ${v}`).join(', ')
    const scores = c.map((x) => (x.match ? x.match.score : null)).filter((x) => x !== null)
    md.push(`| ${r.key} | ${cell(input) || '(nothing)'} | ${r.first.error ? 'ERROR' : c.length} | ${c.filter((x) => BIG_TWO.has(x.publisher)).length} | ${new Set(c.map((x) => x.publisher)).size} | ${c.filter((x) => ageOf(signals.get(x.id)) !== 'recent').length} | ${r.again.cards.filter((x) => comesBack(x, r.refs)).length}/${r.again.cards.length} | ${r.refused.cards.filter((x) => comesBack(x, r.refs)).length}/${r.refused.cards.length} | ${scores.length ? scores.join(' ') : 'absent'} | ${sec(r.first.ms)} |`)
  }
  md.push('', '<details><summary>Cards of the plain call</summary>', '')
  for (const r of rows) md.push(`- **${r.key}**: ${r.first.cards.map((c) => `${cell(c.title).slice(0, 60)} (${c.publisher ?? 'no publisher'}, ${signals.get(c.id)?.latest_publication_date?.slice(0, 7) ?? 'undated'})`).join('; ') || (r.first.error ?? 'none')}`)
  md.push('', '</details>', '')
}

// ===============================================================================================
// (b) Conversation level
// ===============================================================================================
const REC = ['recommend']
const REC_AGAIN = ['recommend', 'search_catalog', 'find_by_description']
const FIND = ['find_by_description']
const FIND_AGAIN = ['find_by_description', 'search_catalog']
// no(): a refusal. Everything the previous reply showed is turned down with it.
const no = (text, reason) => ({ text, refuse: true, reason })
// Half of them say only "no"; the other half say no and ask again. Both are needed: the first run on the old code
// showed that a bare "no" got no search at all, so nothing could come back and the zero would have meant nothing.
const CONVERSATIONS = [
  { key: 'rec_fantasy', family: 'recommend', turns: [{ text: 'แนะนำมังงะแฟนตาซีหน่อย' }, no('ไม่ใช่'), no('ไม่เอา เคยอ่านแล้ว', 'already_read'), no('เอาเรื่องอื่น')] },
  { key: 'rec_romance', family: 'recommend', turns: [{ text: 'แนะนำนิยายรักโรแมนติกหน่อย' }, no('ไม่เอา เคยอ่านแล้ว แนะนำนิยายรักเรื่องอื่นหน่อย', 'already_read'), no('ไม่ใช่ ขอนิยายรักเรื่องอื่นอีก')] },
  { key: 'rec_like', family: 'recommend', turns: [{ text: 'อยากอ่านแนวคล้าย Frieren' }, no('ไม่เอาพวกนี้ เคยอ่านหมดแล้ว มีเรื่องอื่นที่คล้าย Frieren อีกไหม', 'already_read'), no('ไม่ใช่ เอาเรื่องอื่น')] },
  { key: 'rec_any', family: 'recommend', turns: [{ text: 'แนะนำอะไรก็ได้' }, no('ไม่ใช่แนวที่ชอบ', 'wrong_genre'), no('ไม่เอา เอาเรื่องอื่น')] },
  { key: 'rec_english', family: 'recommend', turns: [{ text: 'Can you recommend a mystery manga?' }, no('Not these. Recommend another mystery manga'), no('not this one')] },
  { key: 'rec_horror', family: 'recommend', turns: [{ text: 'อยากอ่านนิยายสยองขวัญ มีเรื่องไหนน่าอ่านบ้าง' }, no('ไม่ใช่'), no('ไม่เอา เคยอ่านแล้ว', 'already_read')] },
  { key: 'find_sofa', family: 'describe', turns: [{ text: 'ตามหานิยายโรแมนติก หน้าปกเป็นผู้หญิงผมสีเหลืองนั่งอยู่บนโซฟา' }, no('ไม่ใช่เล่มนี้', 'not_the_one'), no('ไม่ใช่', 'not_the_one'), no('ยังไม่ใช่ เอาเรื่องอื่น', 'not_the_one')] },
  { key: 'find_sword', family: 'describe', turns: [{ text: 'จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวล หน้าปกมีผู้หญิงถือดาบใส่ชุดเกราะ' }, no('ไม่ใช่เล่มนี้ ผู้หญิงบนปกผมสีแดง', 'not_the_one'), no('ไม่ใช่ เคยอ่านเล่มนั้นแล้ว', 'already_read')] },
  { key: 'find_english', family: 'describe', turns: [{ text: "I can't remember the title. The cover shows a boy and a girl in school uniforms standing close together." }, no('not this one', 'not_the_one'), no("No, that's not it either", 'not_the_one')] },
  { key: 'find_story', family: 'describe', turns: [{ text: 'จำชื่อเรื่องไม่ได้ เป็นนิยายจีนย้อนยุค นางเอกปลอมตัวเป็นผู้ชายเข้าไปอยู่ในวัง' }, no('ไม่ใช่เรื่องนี้ ลองหานิยายจีนที่นางเอกปลอมเป็นผู้ชายเรื่องอื่น', 'not_the_one'), no('ไม่เอา เคยอ่านแล้ว', 'already_read')] },
]

// The right answer is one book of the index. The descriptions were written on 2026-12-26 by looking at the cover
// itself (cover) or from the publisher's synopsis in other words (story), never from the stored description.
const DESCRIPTIONS = [
  { key: 'd_guitar', from: 'cover', id: '75b33810-d429-49b1-a70f-23b40e886078', about: 'เพื่อนสาวของผมมาจากฟากฟ้าสนธยา, Palo Publishing', text: 'จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวล หน้าปกเป็นเด็กสาวผมแดงยาว ใส่เสื้อนักเรียนสีขาวกับกระโปรงสีเข้ม นั่งอยู่ ข้างๆ มีกีตาร์โปร่งวางพิงไว้' },
  { key: 'd_wings', from: 'cover', id: '6f105c30-e1ed-4b07-8c80-c8320628b593', about: 'ราชินีนักล่าค่าประสบการณ์ 1, Phoenix Next', text: "I can't remember the title. The cover has a woman with long white hair and big white wings, wearing a black dress and sitting on a dark throne with two people standing behind her." },
  { key: 'd_rabbit', from: 'cover', id: '394918c3-90e9-405a-9c40-e886894f6c7b', about: 'คิริกะ นักสืบสภานักเรียน 5, Bongkoch', text: 'หานิยายเล่มหนึ่ง หน้าปกเป็นเด็กผู้หญิงผมสีเงินใส่หูกระต่าย ใส่เสื้อสูทสีแดง นั่งไขว่ห้างบนเก้าอี้ทำงานสีดำ' },
  { key: 'd_dragon', from: 'cover', id: '18240253-707e-4410-bba7-ec30e4271248', about: 'บันทึกล่มอาณาจักรของซิลเวอเกียส 3, Luckpim', text: 'จำชื่อไม่ได้ หน้าปกเป็นผู้ชายผมสีเงินหันข้าง ใส่เสื้อคลุมมีขนเฟอร์ ข้างหลังมีมังกรกับไฟไหม้' },
  { key: 'd_peace', from: 'cover', id: '91d9818e-dbf3-4533-96d2-c99a1cf2529b', about: 'โทระโดระ 4, JBOOK (no synopsis)', text: 'ตามหาไลท์โนเวลเก่าๆ หน้าปกเป็นเด็กผู้หญิงผมแดงชูสองนิ้ว ใส่ชุดนักเรียนเสื้อสีแดงกระโปรงสีน้ำเงิน จำชื่อเรื่องไม่ได้' },
  { key: 'd_phone', from: 'story', id: 'f9bd1886-a946-47f8-8198-b3e742660a50', about: 'ห้ามปัดหน้าจอเด็ดขาด, Amarin', text: 'จำชื่อเรื่องไม่ได้ เป็นนิยายสยองขวัญ นักศึกษาชายหายตัวไป เหลือไว้แค่มือถือเครื่องเดียวที่มีคำสาปกับความลับอยู่ข้างใน' },
  { key: 'd_maid', from: 'story', id: '985a465f-a31a-48f5-9034-a8956814589f', about: 'กลเกี้ยวดอกท้อ, Satapornbooks', text: 'หานิยายจีนโบราณที่นางเอกเคยเป็นคุณหนูร่ำรวย แต่งงานหลายครั้งแต่ไม่เคยเข้าหอ แล้วตกอับไปเป็นสาวใช้บ้านแม่ทัพ สุดท้ายปลอมเป็นผู้ชายไปรบ จำชื่อเรื่องไม่ได้' },
  { key: 'd_sister', from: 'story', id: 'f95e321e-a227-42d1-ac2f-0c80b8a48e0e', about: 'ทัณฑ์กามเทพ, Bongkoch', text: 'จำชื่อเรื่องไม่ได้ นิยายรักไทย พระเอกรู้สึกผิดที่ทำให้น้องสาวตาย เลยช่วยนางเอกออกมาจากที่อโคจร แล้วพากันกลับไปฟื้นฟูที่ดินแห้งแล้งที่พ่อแม่ทิ้งไว้ให้' },
]

function parseSse(buffer) {
  const events = []
  let m
  while ((m = /\r?\n\r?\n/.exec(buffer))) {
    const data = buffer.slice(0, m.index).split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')
    buffer = buffer.slice(m.index + m[0].length)
    if (data) events.push(JSON.parse(data))
  }
  return { events, rest: buffer }
}

const asksSomething = (reply) => /\?|ไหม|มั้ย|หรือเปล่า|รึเปล่า|หรือไม่|แบบไหน|แนวไหน|เล่มไหน|เรื่องไหน|อะไร|เมื่อไหร่/.test(reply)
/** The words say nothing was found while the reply shows cards. */
const DENIES = /ยังไม่มี|ไม่มีใน|ไม่พบ|ไม่เจอ|หาไม่|not in the catalog|(?:could not|couldn't|did not|didn't) find|no match/i
const POPULARITY = /ดัง(?!นั้น|กล่าว|นี้|ต่อไปนี้)|ขายดี|ยอดนิยม|ยอดฮิต|ได้รับความนิยม|เป็นที่นิยม|popular|best[- ]?sell|famous|highly rated|top[- ]rated/i

/** Titles in the reply (bold, link text, quoted) that no source of this conversation contains. */
function ungrounded(reply, sources) {
  const hay = fold(sources)
  const found = new Set()
  for (const re of [/\*\*([^*\n]{2,120})\*\*/g, /\[([^\]\n]{2,120})\]\(/g, /[“"「『]([^”"」』\n]{2,120})[”"」』]/g]) for (const m of reply.matchAll(re)) found.add(m[1].trim())
  return [...found].filter((c) => {
    const f = fold(c.replace(/\s*(เล่ม|vol\.?|volume)\s*\d+.*$/i, ''))
    return f.length >= 2 && !hay.includes(f)
  })
}

async function partB() {
  const { createChatApp } = await import('../../scripts/chat-local/app.mjs')
  const getJson = async (url) => {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) })
    if (!r.ok) throw new Error(`${url} answered ${r.status}`)
    return r.json()
  }
  let version
  try {
    version = (await getJson(`${OLLAMA}/api/version`)).version
    const names = (await getJson(`${OLLAMA}/api/tags`)).models.map((m) => m.name)
    if (!names.includes(MODEL)) throw new Error(`${MODEL} is not pulled`)
  } catch (e) {
    console.error(`Part (b) cannot run: ${e.message} (${OLLAMA})`)
    metrics.b = null
    md.push('## (b) Conversations', '', `Not run: ${e.message}.`, '')
    process.exitCode = 1
    return
  }
  const describe = await openDescribeIndex({ dir: DESCRIBE_DIR, ollamaUrl: OLLAMA })
  if (!describe) console.warn('  no description index: the description questions cannot pass')
  const catalogTitles = new Set()
  if (fs.existsSync(path.join(DESCRIBE_DIR, 'series.jsonl'))) {
    for (const l of fs.readFileSync(path.join(DESCRIBE_DIR, 'series.jsonl'), 'utf8').trim().split('\n')) {
      const s = JSON.parse(l)
      for (const t of [s.title, s.original_title]) if (t && fold(t).length >= 4) catalogTitles.add(fold(t))
    }
  }
  const inCatalog = (text) => {
    const f = fold(text.replace(/\s*(เล่ม|vol\.?|volume)\s*\d+.*$/i, ''))
    return f.length >= 4 && [...catalogTitles].some((t) => t === f || t.includes(f) || (f.includes(t) && t.length >= f.length * 0.6))
  }

  const trace = []
  const logs = []
  const app = createChatApp({
    model: MODEL,
    ollamaUrl: OLLAMA,
    supabaseUrl,
    supabaseKey,
    createClient,
    describe,
    log: (e) => logs.push(e),
    fetch: (url, init) => {
      if (String(url).endsWith('/api/chat') && init?.body) trace.push(JSON.parse(init.body))
      return fetch(url, init)
    },
  })
  await listen(app.server)
  const url = `http://127.0.0.1:${app.server.address().port}`
  const warm = await app.warmUp()
  if (describe?.embed) await describe.embed(['warm up']).catch(() => {})
  console.log(`  ${MODEL} loaded in ${sec(warm.ms)} s, index ${JSON.stringify(describe?.summary ?? null)}`)

  /** One message, sent the way the browser sends it. */
  async function ask(state, turn) {
    trace.length = 0
    logs.length = 0
    state.msgs.push({ role: 'user', text: turn.text })
    let turns = state.msgs.filter((m) => m.text.trim() && !m.error).map((m) => ({ role: m.role, text: m.text })).slice(-20)
    while (turns.length && turns[0].role !== 'user') turns = turns.slice(1)
    const body = { turns, page: { path: '/' }, locale: 'th-TH', shown: state.shown, rejected: TYPED_ONLY ? [] : state.rejected }
    const events = []
    let firstText = null
    let firstCards = null
    const started = Date.now()
    try {
      const res = await fetch(`${url}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: supabaseKey, authorization: `Bearer ${supabaseKey}`, 'x-forwarded-for': state.address },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(150_000),
      })
      const decoder = new TextDecoder()
      let buffer = ''
      for await (const chunk of res.body) {
        const parsed = parseSse(buffer + decoder.decode(chunk, { stream: true }))
        buffer = parsed.rest
        for (const e of parsed.events) {
          events.push(e)
          if (e.type === 'delta') firstText ??= Date.now() - started
          if (e.type === 'cards') firstCards ??= Date.now() - started
        }
      }
    } catch (e) {
      events.push({ type: 'error', code: 'client', message: String(e) })
    }
    const ms = Date.now() - started
    const reply = events.filter((e) => e.type === 'delta').map((e) => e.text).join('')
    const cards = events.filter((e) => e.type === 'cards').flatMap((e) => e.cards)
    const error = events.find((e) => e.type === 'error') ?? null

    // Tools the model called (the longest request of the reply holds them all) and tools the code ran before
    // the model, which the loop reports in its log as { at: 'routed', tool }.
    const longest = trace.reduce((best, r) => ((r.messages?.length ?? 0) >= (best?.messages?.length ?? 0) ? r : best), null)
    const messages = longest?.messages ?? []
    const calls = messages.filter((m) => m.role === 'assistant' && m.tool_calls).flatMap((m) => m.tool_calls.map((c) => ({ name: c.function.name, args: c.function.arguments })))
    for (const l of logs) if (l.at === 'routed' && l.tool && !calls.some((c) => c.name === l.tool)) calls.push({ name: l.tool, args: '(run by code)' })

    // What a true statement can come from: tool results and cards so far, the prompt, the visitor's own words.
    state.sources.push(turn.text, ...messages.filter((m) => m.role === 'tool' || m.role === 'system').map((m) => String(m.content)), ...cards.map((c) => `${c.title} ${c.subtitle ?? ''} ${c.publisher ?? ''} ${c.path}`))
    const sources = state.sources.join('\n')
    const notFound = ungrounded(reply, sources)
    const badLinks = [...reply.matchAll(/\/(?:series|book|merch)\/([^)\s"']+)/g)].map((m) => m[1]).filter((id) => !sources.includes(id))

    state.msgs.push({ role: 'assistant', text: reply, error: !!error })
    return {
      text: turn.text,
      ms,
      firstText,
      firstCards,
      reply,
      cards,
      error,
      calls,
      modelCalls: trace.length,
      notFound: notFound.map((t) => ({ text: t, inCatalog: inCatalog(t) })),
      badLinks,
      question: asksSomething(reply),
      denies: cards.length > 0 && DENIES.test(reply),
      popularity: POPULARITY.exec(cards.reduce((t, c) => t.split(c.title).join(' '), reply))?.[0] ?? null,
      match: cards.filter(isItem).map((c) => checkMatch(c.match)),
    }
  }

  const conversations = []
  let address = 0
  // The server allows a signed-out address 15 messages an hour: every conversation comes from its own.
  const fresh = () => ({ msgs: [], shown: [], rejected: [], sources: [], address: `10.1.0.${++address}` })
  // One message that is not counted: the first request after a load reads the whole prompt (most of a minute),
  // which the owner's running server has already done by the time a visitor writes.
  const cold = await ask(fresh(), { text: 'สวัสดี' })
  console.log(`  first message after loading: ${sec(cold.ms)} s (not counted)`)
  for (const conv of CONVERSATIONS.filter(wanted)) {
    const state = fresh()
    const turns = []
    let last = []
    let refusals = 0
    for (const turn of conv.turns) {
      if (turn.refuse) {
        refusals++
        state.rejected = addRefs(state.rejected, last.map((c) => ({ ...refOf(c), ...(turn.reason ? { reason: turn.reason } : {}) })))
      }
      const before = [...state.rejected]
      const titles = state.shownTitles ?? new Map()
      const a = await ask(state, turn)
      const items = a.cards.filter(isItem)
      a.refusal = turn.refuse ? refusals : 0
      a.rejectedSoFar = before.length
      a.back = items.filter((c) => comesBack(c, before)).map((c) => ({ kind: c.kind, id: c.id, title: c.title, volume: c.volume ?? null }))
      // A rejected title named again in the words counts apart: "not X, then" is not a second offer of X.
      a.namedAgain = turn.refuse ? [...titles].filter(([k, t]) => before.some((r) => keyOf(r) === k) && fold(t).length >= 6 && fold(a.reply).includes(fold(t))).map(([, t]) => t) : []
      a.newCards = items.length - a.back.length
      const allowed = conv.family === 'recommend' ? (turn.refuse ? REC_AGAIN : REC) : turn.refuse ? FIND_AGAIN : FIND
      // From the second refusal on, one question instead of another guess is what the design asks for.
      a.rightTool = a.calls.some((c) => allowed.includes(c.name)) || (refusals >= 2 && a.question && !items.length)
      for (const c of items) titles.set(keyOf(c), c.title)
      state.shownTitles = titles
      state.shown = addRefs(state.shown, items.map(refOf))
      last = items
      turns.push(a)
      console.log(`  ${conv.key} "${turn.text.slice(0, 40)}": ${sec(a.ms)} s, [${a.calls.map((c) => c.name).join(', ')}], ${items.length} cards, ${a.back.length} back${a.error ? `, ERROR ${a.error.code}` : ''}`)
    }
    conversations.push({ ...conv, turns })
  }

  const rowsById = new Map()
  for (const type of ['light_novel', 'novel', 'manga']) {
    const f = path.join(DESCRIBE_DIR, `catalog.${type}.jsonl`)
    if (fs.existsSync(f)) for (const l of fs.readFileSync(f, 'utf8').split('\n')) if (l && DESCRIPTIONS.some((d) => l.includes(d.id))) rowsById.set(JSON.parse(l).id, JSON.parse(l))
  }
  const descriptions = []
  for (const d of DESCRIPTIONS.filter(wanted)) {
    const a = await ask(fresh(), { text: d.text })
    const row = rowsById.get(d.id)
    a.rightTool = a.calls.some((c) => FIND.includes(c.name))
    a.indexed = !!row
    a.rank = a.cards.findIndex((c) => c.id === d.id) + 1 || null
    a.seriesRank = a.cards.findIndex((c) => row && (c.id === row.series_id || c.seriesId === row.series_id || (row.series_title && c.title.includes(row.series_title)))) + 1 || null
    descriptions.push({ ...d, answer: a })
    console.log(`  ${d.key}: ${sec(a.ms)} s, [${a.calls.map((c) => c.name).join(', ')}], right book at ${a.rank ?? 'none'} of ${a.cards.length}${a.error ? `, ERROR ${a.error.code}` : ''}`)
  }

  app.server.closeAllConnections?.()
  await new Promise((r) => app.server.close(r))
  // Give the GPU back: another agent of the workflow may be waiting for it.
  await fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: MODEL, keep_alive: 0 }) }).catch(() => {})
  raw.b = { conversations, descriptions }

  const turns = conversations.flatMap((c) => c.turns)
  const refusalTurns = turns.filter((t) => t.refusal)
  const again = refusalTurns.filter((t) => t.refusal >= 2)
  const answers = [...turns, ...descriptions.map((d) => d.answer)]
  const times = answers.map((a) => a.ms)
  const nowhere = answers.flatMap((a) => a.notFound.filter((n) => !n.inCatalog))
  const elsewhere = answers.flatMap((a) => a.notFound.filter((n) => n.inCatalog))
  const scores = answers.flatMap((a) => a.match)
  const describedTop = descriptions.filter((d) => d.answer.rank && d.answer.rank <= 6).length
  metrics.b = {
    model: MODEL,
    typed_only: TYPED_ONLY,
    replies: answers.length,
    rejected_back: sum(refusalTurns.map((t) => t.back.length)),
    refusal_turns: refusalTurns.length,
    refusal_turns_with_rejected_back: refusalTurns.filter((t) => t.back.length).length,
    refusal_turns_with_new_cards: refusalTurns.filter((t) => t.newCards > 0).length,
    question_from_second_refusal: again.filter((t) => t.question).length,
    second_refusal_turns: again.length,
    right_tool: answers.filter((a) => a.rightTool).length,
    titles_in_no_source: nowhere.length,
    titles_in_catalog_but_no_tool_result: elsewhere.length,
    han_in_thai: answers.filter((a) => /[\u0E00-\u0E7F]/.test(a.text) && /\p{Script=Han}/u.test(a.text)).length,
    invented_links: sum(answers.map((a) => a.badLinks.length)),
    descriptions_in_top_6: describedTop,
    descriptions: descriptions.length,
    median_ms: median(times),
    slowest_ms: max(times),
    first_message_after_load_ms: cold.ms,
    denies_its_own_cards: answers.filter((a) => a.denies).length,
    errors: answers.filter((a) => a.error).length,
    score_present: scores.length ? scores.filter((s) => s !== 'absent').length / scores.length : null,
  }
  const b = metrics.b

  md.push(`## (b) Conversations: ${MODEL} through the local server`, '')
  md.push(`Ollama ${version}, num_ctx ${app.numCtx}. ${conversations.length} conversations (${turns.length} replies, ${refusalTurns.length} of them after a refusal) and ${descriptions.length} description questions. The harness sends the earlier cards back as \`shown\`${TYPED_ONLY ? ' only (--typed-only)' : ', and the cards of the reply the visitor turned down as `rejected`'}. Description index: ${describe ? `${describe.summary.books} books, ${describe.summary.cover_descriptions} with a cover description, embeddings ${describe.summary.embeddings ?? 'none'}` : 'none'}.`, '')
  md.push('| Measure | Value |', '|---|---|')
  md.push(`| **Rejected items that come back as cards** | ${b.rejected_back} cards, in ${pct(b.refusal_turns_with_rejected_back, b.refusal_turns)} of the replies after a refusal |`)
  md.push(`| Rejected titles named again in the text | ${sum(refusalTurns.map((t) => t.namedAgain.length))} |`)
  md.push(`| Replies after a refusal that show at least one new card | ${pct(b.refusal_turns_with_new_cards, b.refusal_turns)} |`)
  md.push(`| Replies after a refusal that show no card | ${pct(refusalTurns.filter((t) => !t.cards.length).length, b.refusal_turns)} |`)
  md.push(`| From the second refusal on: replies that ask something | ${pct(b.question_from_second_refusal, b.second_refusal_turns)} |`)
  md.push(`| **Right tool** | ${pct(b.right_tool, b.replies)}: first replies ${pct(turns.filter((t) => !t.refusal && t.rightTool).length, turns.length - refusalTurns.length)}, after a refusal ${pct(refusalTurns.filter((t) => t.rightTool).length, refusalTurns.length)}, descriptions ${pct(descriptions.filter((d) => d.answer.rightTool).length, descriptions.length)} |`)
  md.push(`| **Right book in the first six cards (descriptions)** | ${pct(describedTop, descriptions.length)}; right series ${pct(descriptions.filter((d) => d.answer.seriesRank && d.answer.seriesRank <= 6).length, descriptions.length)} |`)
  md.push(`| **Marked titles found in no source and not in the catalog** (candidates for "invented") | ${b.titles_in_no_source} |`)
  md.push(`| Marked titles in the catalog but in no tool result | ${b.titles_in_catalog_but_no_tool_result} |`)
  md.push(`| Thai replies with Chinese characters | ${b.han_in_thai} |`)
  md.push(`| Links to an id no tool gave | ${b.invented_links} |`)
  md.push(`| **Time per reply** | median ${sec(b.median_ms)} s, slowest ${sec(b.slowest_ms)} s (first replies ${sec(median(turns.filter((t) => !t.refusal).map((t) => t.ms)))} s, after a refusal ${sec(median(refusalTurns.map((t) => t.ms)))} s, descriptions ${sec(median(descriptions.map((d) => d.answer.ms)))} s) |`)
  md.push(`| First message after loading the model (not counted above) | ${sec(cold.ms)} s |`)
  md.push(`| Errors | ${b.errors} |`)
  md.push(`| Replies that show cards and say nothing was found | ${b.denies_its_own_cards} |`)
  md.push(`| Replies that call a pick popular | ${answers.filter((a) => a.popularity).length} |`)
  md.push(`| Match score on series and book cards | ${b.score_present ? `${pct(scores.filter((s) => s !== 'absent').length, scores.length)} present, ${pct(scores.filter((s) => s === 'ok').length, scores.length)} sound` : `**absent** (0/${scores.length})`} |`)
  md.push('', 'Titles are checked mechanically: bold, linked or quoted text looked up in the tool results, cards, prompt and visitor\'s words of that conversation, then in the catalog\'s titles. Emphasis and button names are counted too, and unmarked titles are missed; the transcripts are the evidence.', '')
  md.push('### Per reply', '')
  md.push('| Conversation | Message | Tools | Right tool | Cards | Rejected so far | Came back | New | Asks | Not found | Seconds |', '|---|---|---|---|---|---|---|---|---|---|---|')
  for (const c of conversations) for (const t of c.turns) md.push(`| ${c.key} | ${cell(t.text)} | ${t.calls.map((x) => x.name).join(', ') || 'none'} | ${t.rightTool ? 'yes' : 'NO'} | ${t.error ? `ERROR ${t.error.code}` : t.cards.length} | ${t.rejectedSoFar} | ${t.back.length} | ${t.newCards} | ${t.question ? 'yes' : 'no'} | ${cell(t.notFound.map((n) => n.text + (n.inCatalog ? ' (in the catalog)' : '')).join('; ')) || '-'} | ${sec(t.ms)} |`)
  md.push('', '| Description | From | Right answer | Tools | Right tool | Place of the book | Place of the series | Cards | Not found | Seconds |', '|---|---|---|---|---|---|---|---|---|---|')
  for (const d of descriptions) md.push(`| ${d.key} | ${d.from} | ${cell(d.about)}${d.answer.indexed ? '' : ' (NOT IN THE INDEX)'} | ${d.answer.calls.map((x) => x.name).join(', ') || 'none'} | ${d.answer.rightTool ? 'yes' : 'NO'} | ${d.answer.rank ?? '**none**'} | ${d.answer.seriesRank ?? 'none'} | ${d.answer.error ? `ERROR ${d.answer.error.code}` : d.answer.cards.length} | ${cell(d.answer.notFound.map((n) => n.text + (n.inCatalog ? ' (in the catalog)' : '')).join('; ')) || '-'} | ${sec(d.answer.ms)} |`)
  md.push('', '### Transcripts', '')
  const transcript = (a) => {
    md.push(`**Visitor:** ${a.text}`, '')
    for (const c of a.calls) md.push(`- tool \`${c.name}\` ${JSON.stringify(c.args)}`)
    if (a.cards.length) md.push(`- cards: ${a.cards.map((c) => `${cell(c.title)}${c.volume != null ? ` #${c.volume}` : ''}${c.match ? ` [${c.match.score}]` : ''}`).join('; ')}`)
    if (a.back?.length) md.push(`- CAME BACK: ${a.back.map((c) => `${cell(c.title)}${c.volume != null ? ` #${c.volume}` : ''}`).join('; ')}`)
    if (a.badLinks.length) md.push(`- links to unknown ids: ${a.badLinks.join(', ')}`)
    if (a.error) md.push(`- error ${a.error.code}: ${a.error.message}`)
    md.push('', ...(a.reply.trim() || '(no text)').split('\n').map((l) => `> ${l}`), '')
  }
  for (const c of conversations) {
    md.push(`#### ${c.key}`, '')
    c.turns.forEach(transcript)
  }
  for (const d of descriptions) {
    md.push(`#### ${d.key} (right answer: ${d.about})`, '')
    transcript(d.answer)
  }
}

// --- Run ---------------------------------------------------------------------------------------
if (PART !== 'b') {
  console.log('(a) tools')
  await partA()
}
if (PART !== 'a') {
  console.log('(b) conversations')
  await partB()
}

const head = [
  '# Librarian v2 eval',
  '',
  `Run on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by \`supabase/tests/chat-v2-eval.mjs\` (parts: ${PART}${ONLY.length ? `, only ${ONLY.join(', ')}` : ''}). Hosted catalog, signed out, reads only. Today is ${today}; "the last 12 months" starts ${yearAgo}.`,
  '',
]
const tail = ['## Raw numbers', '', '```json', JSON.stringify(metrics, null, 1), '```', '']
let notes = `${NOTES_MARK}\n`
if (fs.existsSync(OUT)) {
  const old = fs.readFileSync(OUT, 'utf8')
  const at = old.indexOf(NOTES_MARK)
  if (at >= 0) notes = old.slice(at)
}
fs.writeFileSync(OUT, [...head, ...md, ...tail].join('\n') + '\n' + notes)
if (arg('json')) fs.writeFileSync(path.resolve(arg('json')), JSON.stringify({ metrics, raw }, null, 1))
console.log(JSON.stringify(metrics, null, 1))
console.log(`Wrote ${path.relative(ROOT, OUT)}`)
