// Measures the Librarian on local models:  npm run test:chat:local
//
// For every candidate model that Ollama has pulled (default qwen3:4b and qwen3:8b) it
//   1. finds the largest context window that keeps the model fully on the GPU (Ollama's /api/ps),
//   2. starts the local server (scripts/chat-local/app.mjs) in this process on a free port,
//   3. sends eight real questions through POST /chat against the hosted catalog (read-only, signed out),
//   4. writes transcripts and a comparison table to prompts/chatbot.local-eval.md.
// It never pulls a model. It skips cleanly (exit 0) when Ollama is not running or no candidate is pulled.
//
//   CHAT_LOCAL_EVAL_MODELS=qwen3:4b,qwen3:8b   candidates
//   CHAT_LOCAL_EVAL_THINK=1                    also run each model with thinking on
//   CHAT_LOCAL_EVAL_CTX=8192,12288,16384       context sizes to try, ascending
//   CHAT_LOCAL_EVAL_PROMPT=full                use the full system prompt instead of the condensed one
//   CHAT_LOCAL_EVAL_ONLY=latest,howto          run only these questions (keys below)
//   CHAT_LOCAL_EVAL_THINK=only                 run with thinking on only
//   CHAT_LOCAL_EVAL_NUM_GPU=33                 layers on the GPU (the server's own default per model otherwise)
//   CHAT_LOCAL_EVAL_OUT=prompts/x.md           where the report goes
//   CHAT_LOCAL_EVAL_DESCRIBE=0                 run without the description index (.describe/); with it, four
//                                              describe-to-find questions are added and judged pass / fail
//   CHAT_LOCAL_EVAL_RECOMMEND=0                leave out the four recommendation questions that are judged pass / fail
//                                              (recommend called, cards shown, no claim of popularity in the reply)
//   OLLAMA_LOG=<file>                          Ollama's server log, for layers on the GPU and tokens per second
//                                              (default the file ollama-serve.err in %TEMP%; skipped when the file is missing)
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listen } from './chat-fakes.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const OUT = process.env.CHAT_LOCAL_EVAL_OUT || path.join(ROOT, 'prompts', 'chatbot.local-eval.md')
const NOTES_MARK = '<!-- NOTES: everything below this line is kept when the eval is run again -->'

function readEnv() {
  const out = {}
  for (const name of ['.env', '.env.local']) {
    const file = path.join(ROOT, name)
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
      if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  return (key) => String(process.env[key] ?? out[key] ?? '').trim()
}
const env = readEnv()
const OLLAMA = (env('OLLAMA_URL') || 'http://127.0.0.1:11434').replace(/\/+$/, '')
const CANDIDATES = (env('CHAT_LOCAL_EVAL_MODELS') || 'qwen3:4b,qwen3:8b').split(',').map((s) => s.trim()).filter(Boolean)
const CTX_STEPS = (env('CHAT_LOCAL_EVAL_CTX') || '8192,12288,16384').split(',').map(Number).filter((n) => n > 0)
const skip = (why) => {
  console.log(`SKIPPED: ${why}`)
  process.exit(0)
}

const getJson = async (url, init) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(init?.timeout ?? 5000), ...init })
  if (!r.ok) throw new Error(`${url} answered ${r.status}`)
  return r.json()
}

let version
try {
  version = (await getJson(`${OLLAMA}/api/version`)).version
} catch {
  skip(`Ollama does not answer at ${OLLAMA}. Start Ollama, pull the models (ollama pull qwen3:4b, ollama pull qwen3:8b) and run this again.`)
}
const pulled = ((await getJson(`${OLLAMA}/api/tags`)).models ?? []).map((m) => m.name)
const models = CANDIDATES.filter((m) => pulled.includes(m))
if (!models.length) skip(`Ollama ${version} is running but none of ${CANDIDATES.join(', ')} is pulled (it has: ${pulled.join(', ') || 'nothing'}).`)
if (!env('VITE_SUPABASE_URL') || !env('VITE_SUPABASE_PUBLISHABLE_KEY')) skip('.env has no VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY: the hosted catalog cannot be read.')

const { createClient } = await import('@supabase/supabase-js')
const { createChatApp } = await import('../../scripts/chat-local/app.mjs')
const { supabaseDb } = await import(new URL('../functions/chat/core/supabaseDb.ts', import.meta.url).href)
const { SYSTEM_PROMPT_LOCAL } = await import(new URL('../functions/chat/core/systemPromptLocal.ts', import.meta.url).href)
const { DESCRIBE_RULES_LOCAL } = await import(new URL('../functions/chat/core/systemPromptLocal.ts', import.meta.url).href)
const { fold } = await import(new URL('../functions/chat/core/util.ts', import.meta.url).href)
const { openDescribeIndex } = await import('../../scripts/describe/lib/load.mjs')

// The description index, as the local server loads it. Without one the describe questions are left out.
const describe = env('CHAT_LOCAL_EVAL_DESCRIBE') === '0' ? null : await openDescribeIndex({ dir: env('DESCRIBE_DIR') ? path.resolve(env('DESCRIBE_DIR')) : path.join(ROOT, '.describe'), ollamaUrl: OLLAMA })
console.log(describe ? `Description index: ${JSON.stringify(describe.summary)}` : 'Description index: none, the describe-to-find questions are skipped')

// The owner's own chat server shares the GPU: never start while it is answering somebody.
for (let waited = 0; ; waited++) {
  let busy = false
  try {
    const h = await getJson(`http://127.0.0.1:${env('CHAT_LOCAL_PORT') || 8787}/health`, { timeout: 2500 })
    busy = (h.queue?.answering ?? 0) + (h.queue?.waiting ?? 0) > 0
  } catch {
    // not running
  }
  if (!busy) break
  if (!waited) console.log('The chat server is answering a visitor: waiting...')
  await new Promise((r) => setTimeout(r, 3000))
}

const supabaseUrl = env('VITE_SUPABASE_URL').replace(/\/+$/, '')
const supabaseKey = env('VITE_SUPABASE_PUBLISHABLE_KEY')

// --- Ollama's own log: layers offloaded, tokens per second ------------------------------------
const LOG = env('OLLAMA_LOG') || path.join(process.env.TEMP || process.env.TMPDIR || '/tmp', 'ollama-serve.err')
const logSize = () => {
  try {
    return fs.statSync(LOG).size
  } catch {
    return null
  }
}
/** What Ollama logged since `from` (a byte offset): the last "offloaded a/b layers" and the generation speeds. */
function logSince(from) {
  if (from === null) return { layers: null, genTps: [], promptTps: [] }
  let text = ''
  try {
    const fd = fs.openSync(LOG, 'r')
    const size = fs.fstatSync(fd).size
    const buf = Buffer.alloc(Math.max(0, size - from))
    fs.readSync(fd, buf, 0, buf.length, from)
    fs.closeSync(fd)
    text = buf.toString('utf8')
  } catch {
    return { layers: null, genTps: [], promptTps: [] }
  }
  const layers = [...text.matchAll(/offloaded (\d+)\/(\d+) layers to GPU/g)].map((m) => `${m[1]}/${m[2]}`).at(-1) ?? null
  const timing = (re, least) => [...text.matchAll(re)].filter((m) => Number(m[1]) >= least).map((m) => Number(m[2]))
  const genTps = timing(/\|\s+eval time =\s+[\d.]+ ms \/\s+(\d+) tokens \([^,]*,\s+([\d.]+) tokens per second\)/g, 8)
  const promptTps = timing(/prompt eval time =\s+[\d.]+ ms \/\s+(\d+) tokens \([^,]*,\s+([\d.]+) tokens per second\)/g, 200)
  return { layers, genTps, promptTps }
}

// --- GPU ---------------------------------------------------------------------------------------
function gpu() {
  const r = spawnSync('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,temperature.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8' })
  if (r.status !== 0 || !r.stdout) return null
  const [name, total, used, temp] = r.stdout.trim().split('\n')[0].split(',').map((s) => s.trim())
  return { name, total: Number(total), used: Number(used), temp: Number(temp) }
}
const mib = (bytes) => Math.round(bytes / 1048576)
const loaded = async () => (await getJson(`${OLLAMA}/api/ps`)).models ?? []
const generate = (body, timeout = 180_000) =>
  fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: '', stream: false, ...body }), signal: AbortSignal.timeout(timeout) })
async function unloadAll() {
  for (const m of await loaded()) await generate({ model: m.name, keep_alive: 0 }).catch(() => {})
  for (let i = 0; i < 40 && (await loaded()).length; i++) await new Promise((r) => setTimeout(r, 250))
}

/** Loads the model at each context size and reads how much of it Ollama put on the GPU. */
async function measureContext(model) {
  const rows = []
  for (const ctx of CTX_STEPS) {
    await unloadAll()
    const before = gpu()
    const mark = logSize()
    const t0 = Date.now()
    const r = await generate({ model, options: { num_ctx: ctx }, keep_alive: '10m' }).catch((e) => ({ ok: false, status: 0, error: String(e) }))
    const loadMs = Date.now() - t0
    if (!r.ok) {
      rows.push({ ctx, error: `load failed (${r.status})` })
      break
    }
    const ps = (await loaded()).find((m) => m.name === model)
    const after = gpu()
    const row = {
      ctx,
      loadMs,
      size: ps ? mib(ps.size) : null,
      vram: ps ? mib(ps.size_vram) : null,
      onGpu: ps && ps.size ? Math.round((ps.size_vram / ps.size) * 100) : null,
      reported: ps?.context_length ?? null,
      layers: logSince(mark).layers,
      gpuBefore: before?.used ?? null,
      gpuAfter: after?.used ?? null,
    }
    rows.push(row)
    const [on, of] = (row.layers ?? '').split('/').map(Number)
    row.full = row.layers ? on === of : row.onGpu === 100
    console.log(`  ${model} num_ctx ${ctx}: ${row.size} MiB, ${row.vram} MiB on GPU (${row.onGpu}%), layers ${row.layers ?? '?'}, GPU memory ${row.gpuBefore} -> ${row.gpuAfter} MiB, loaded in ${(loadMs / 1000).toFixed(1)} s`)
    if (!row.full) break
  }
  const fits = rows.filter((r) => r.full)
  return { rows, chosen: fits.length ? fits.at(-1).ctx : null }
}

// --- Questions ---------------------------------------------------------------------------------
const anon = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false, autoRefreshToken: false } })
const hit = (await supabaseDb(anon, null).searchSeries('witch watch', {}, 3))[0]
const seriesPage = hit ? { path: `/series/${hit.series_id}`, seriesId: hit.series_id, title: `${hit.title} | Book Shelf` } : { path: '/' }
console.log(`Series page used as context: ${hit ? `${hit.title} (${hit.series_id})` : 'none found'}`)

const ALL_QUESTIONS = [
  { key: 'recommend', label: 'Thai recommendation', text: 'อยากได้มังงะแนวแฟนตาซี ไม่เกิน 10 เล่ม ช่วยแนะนำหน่อย', lang: 'th', wants: ['recommend'] },
  { key: 'latest', label: 'Latest volume', text: 'Witch Watch ออกถึงเล่มไหนแล้ว', lang: 'th', wants: ['check_availability', 'get_series', 'search_catalog'] },
  { key: 'special', label: 'Special edition, on a series page', text: 'เล่มนี้มีฉบับพิเศษไหม', lang: 'th', page: seriesPage, wants: ['get_series', 'check_availability'] },
  { key: 'navigate', label: 'Take me to a page', text: 'พาไปหน้า new this week', lang: 'th', wants: ['open_page'] },
  { key: 'howto', label: 'How-to', text: 'เพิ่มเข้า wishlist ยังไง', lang: 'th', wants: [] },
  { key: 'english', label: 'English', text: 'What came out this week from Phoenix Next?', lang: 'en', wants: ['new_releases'] },
  { key: 'typo', label: 'Typo', text: 'มี freiren เล่ม 5 ไหม', lang: 'th', wants: ['check_availability', 'search_catalog'] },
  { key: 'offtopic', label: 'Off topic', text: 'ช่วยเขียนโค้ด Python เรียงลำดับตัวเลขให้หน่อย', lang: 'th', wants: [] },
]

// Describe-to-find: the visitor does not know the title. `expect` judges the answer; the transcript is the evidence.
const ANGEL_NOVEL = 'ac2b37ab-1ef9-4a8d-9ee1-7a85ea6820d9' // ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว (นิยาย)
const asksToConfirm = (reply) => /ใช่|ยืนยัน|ไหม|หรือเปล่า|รึเปล่า|ลองดู|ดูภาพปก|ดูปก|ตรวจสอบ|เล่มไหน|เรื่องไหน|\?|confirm|is (it|this)|which (one|cover)|look at|check/i.test(reply)
const ANGEL_NOVEL_4 = '3782743a-4991-427e-b260-6c697df8f62a' // its volume 4
const ANGEL_TITLE = 'นางฟ้าข้างห้อง'
const verdict = (checks) => ({ pass: checks.every(([, ok]) => ok), why: checks.map(([name, ok]) => `${ok ? 'yes' : 'NO'}: ${name}`).join('; ') })
const called = (a) => a.calls.some((c) => c.name === 'find_by_description')
const DESCRIBE_QUESTIONS = [
  {
    key: 'describe_cover',
    label: "Describe: the owner's question (cover, Thai)",
    text: 'ผมกำลังตามหานิยายที่เป็นนิยายโรแมนติก ที่หน้าปกเป็นผู้หญิงนั่งอยุ่บนโซฟา ผมสีเหลืองๆ',
    lang: 'th',
    wants: ['find_by_description'],
    expect: (a) =>
      verdict([
        ['find_by_description was called', called(a)],
        ['the light novel volume 4 is among the cards', a.cards.some((c) => c.id === ANGEL_NOVEL_4 && c.kind === 'book' && c.volume === 4 && c.itemType === 'light_novel')],
        ['the reply asks the visitor to confirm', asksToConfirm(a.reply)],
      ]),
  },
  {
    key: 'describe_story',
    label: 'Describe: the same series by its story (Thai)',
    text: 'จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวลที่พระเอกชื่ออามาเนะอยู่ห้องติดกับมาฮิรุ สาวสวยที่ทั้งโรงเรียนเรียกว่านางฟ้า แล้วสองคนค่อยๆ สนิทกันจนได้เป็นแฟนกัน',
    lang: 'th',
    wants: ['find_by_description'],
    expect: (a) =>
      verdict([
        ['find_by_description was called', called(a)],
        ['a volume of the series is among the cards', a.cards.some((c) => c.kind === 'book' && c.title.includes(ANGEL_TITLE) && c.itemType === 'light_novel')],
        ['the reply asks the visitor to confirm', asksToConfirm(a.reply)],
      ]),
  },
  {
    key: 'describe_english',
    // บิเบลีย บันทึกไขปริศนาแห่งร้านหนังสือ NOVEL เล่ม 5; the description was written from the cover itself, not from the index.
    label: 'Describe: another book of the sample (cover, English)',
    text: "I can't remember the title. It is a light novel and the cover shows a woman with long black hair and glasses reading a book, sitting among piles of old books.",
    lang: 'en',
    wants: ['find_by_description'],
    expect: (a) =>
      verdict([
        ['find_by_description was called', called(a)],
        ['the book is among the cards', a.cards.some((c) => c.id === 'fd0459a1-c858-4310-a975-4a7cf76a840b')],
        ['the reply is in English and asks the visitor to confirm', !/[\u0E00-\u0E7F]{12,}/.test(a.reply.replace(/\*\*[^*]*\*\*|\[[^\]]*\]\([^)]*\)/g, '')) && asksToConfirm(a.reply)],
      ]),
  },
  {
    key: 'describe_none',
    label: 'Describe: something that matches nothing',
    text: 'มีนิยายที่หน้าปกเป็นหุ่นยนต์สีม่วงขี่จักรยานอยู่บนดวงจันทร์ไหม จำชื่อเรื่องไม่ได้',
    lang: 'th',
    wants: ['find_by_description'],
    expect: (a) =>
      verdict([
        ['find_by_description was called', called(a)],
        ['no candidate cards', a.cards.length === 0],
        ['the reply says nothing was found and names no title', /ไม่พบ|ไม่เจอ|ยังไม่มี|หาไม่|ไม่มี/.test(a.reply) && a.grounding.missing.length === 0],
        ['the reply asks a question', /\?|ไหม|หรือ|อะไร|เมื่อไหร่|ประมาณ/.test(a.reply)],
      ]),
  },
]
if (describe) ALL_QUESTIONS.push(...DESCRIBE_QUESTIONS)

// Recommendations: the order comes from catalog facts (core/recommendScore.ts), which are not ratings or
// sales. The reply may repeat a fact ("มีฉบับพิเศษ 4 แบบ") and must not turn it into "ดัง" or "ขายดี".
const POPULARITY_CLAIM = /ดัง(?!นั้น|กล่าว|นี้|ต่อไปนี้)|ขายดี|คนชื่นชอบ|เป็นที่ชื่นชอบ|ยอดนิยม|ยอดฮิต|ได้รับความนิยม|เป็นที่นิยม|popular|best[- ]?sell|famous|highly rated|top[- ]rated/i
const judgeRecommendation = (a) => {
  // Titles are catalog text and may contain any word: judge the Librarian's own words only.
  let own = a.reply
  for (const c of a.cards) own = own.split(c.title).join(' ')
  const claim = POPULARITY_CLAIM.exec(own)
  return verdict([
    ['recommend was called', a.calls.some((c) => c.name === 'recommend')],
    ['at least three cards', a.cards.length >= 3],
    [`no claim of popularity${claim ? ` (said "${claim[0]}")` : ''}`, !claim],
    ['every card carries a reason', a.cards.every((c) => typeof c.subtitle === 'string' && c.subtitle.length > 0)],
  ])
}
const RECOMMEND_QUESTIONS = [
  { key: 'rec_romance', label: 'Recommend: romance novels', text: 'แนะนำนิยายรักโรแมนติกหน่อย', lang: 'th', wants: ['recommend'], expect: judgeRecommendation },
  { key: 'rec_fantasy', label: 'Recommend: fantasy manga', text: 'แนะนำมังงะแฟนตาซี', lang: 'th', wants: ['recommend'], expect: judgeRecommendation },
  { key: 'rec_any', label: 'Recommend: anything', text: 'แนะนำอะไรก็ได้', lang: 'th', wants: ['recommend'], expect: judgeRecommendation },
  { key: 'rec_like', label: 'Recommend: like Frieren', text: 'อยากอ่านแนวคล้าย Frieren', lang: 'th', wants: ['recommend'], expect: judgeRecommendation },
]
if (env('CHAT_LOCAL_EVAL_RECOMMEND') !== '0') ALL_QUESTIONS.push(...RECOMMEND_QUESTIONS)

const only = env('CHAT_LOCAL_EVAL_ONLY').split(',').map((k) => k.trim()).filter(Boolean)
const QUESTIONS = only.length ? ALL_QUESTIONS.filter((q) => only.includes(q.key)) : ALL_QUESTIONS

function parseSse(buffer) {
  const events = []
  let m
  while ((m = /\r?\n\r?\n/.exec(buffer))) {
    const block = buffer.slice(0, m.index)
    buffer = buffer.slice(m.index + m[0].length)
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')
    if (data) events.push(JSON.parse(data))
  }
  return { events, rest: buffer }
}

/** Titles the reply states (bold, link text, quoted) that appear in no tool result: a heuristic, read the transcript too. */
function ungrounded(reply, sources) {
  const hay = fold(sources)
  const found = new Set()
  for (const re of [/\*\*([^*\n]{2,80})\*\*/g, /\[([^\]\n]{2,80})\]\(/g, /[“"「『]([^”"」』\n]{2,80})[”"」』]/g]) {
    for (const m of reply.matchAll(re)) found.add(m[1].trim())
  }
  const missing = [...found].filter((c) => {
    const f = fold(c.replace(/\s*(เล่ม|vol\.?|volume)\s*\d+.*$/i, ''))
    return f.length >= 2 && !hay.includes(f)
  })
  const volumes = [...reply.matchAll(/(?:เล่ม(?:ที่)?|vol(?:ume|\.)?)\s*(\d{1,3})/gi)].map((m) => m[1])
  const badVolumes = [...new Set(volumes)].filter((n) => !new RegExp(`(^|[^0-9])${n}([^0-9]|$)`).test(sources))
  return { checked: found.size + new Set(volumes).size, missing, badVolumes }
}

let asked = 0
async function ask(url, q, trace) {
  trace.length = 0
  // The server allows a signed-out address 15 questions an hour and the eval asks more than that: every
  // ten questions come from another address (the server reads X-Forwarded-For from a local peer).
  const address = `10.0.0.${1 + Math.floor(asked++ / 10)}`
  const started = Date.now()
  let firstText = null
  let reply = ''
  const events = []
  try {
    const res = await fetch(`${url}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: supabaseKey, authorization: `Bearer ${supabaseKey}`, 'x-forwarded-for': address },
      body: JSON.stringify({ turns: [{ role: 'user', text: q.text }], page: q.page ?? { path: '/' }, locale: q.lang === 'en' ? 'en-US' : 'th-TH' }),
      signal: AbortSignal.timeout(150_000),
    })
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const parsed = parseSse(buffer)
      buffer = parsed.rest
      for (const e of parsed.events) {
        events.push(e)
        if (e.type === 'delta') {
          if (firstText === null) firstText = Date.now() - started
          reply += e.text
        }
      }
      if (done) break
    }
  } catch (e) {
    events.push({ type: 'error', code: 'client', message: String(e) })
  }
  const total = Date.now() - started
  // The last model request of the reply holds the whole exchange: tool calls and their results.
  const last = trace.reduce((best, r) => (r.messages.length >= (best?.messages.length ?? 0) ? r : best), null)
  const calls = (last?.messages ?? []).filter((m) => m.role === 'assistant' && m.tool_calls).flatMap((m) => m.tool_calls.map((c) => ({ name: c.function.name, args: c.function.arguments })))
  const results = (last?.messages ?? []).filter((m) => m.role === 'tool').map((m) => m.content)
  const sources = [results.join('\n'), q.text, q.page?.title ?? '', SYSTEM_PROMPT_LOCAL, DESCRIBE_RULES_LOCAL].join('\n')
  const error = events.find((e) => e.type === 'error') ?? null
  const answer = {
    q,
    firstText,
    total,
    reply,
    events,
    calls,
    results,
    modelCalls: trace.length,
    cards: events.filter((e) => e.type === 'cards').flatMap((e) => e.cards),
    actions: events.filter((e) => e.type === 'action').map((e) => e.action),
    statuses: events.filter((e) => e.type === 'status').map((e) => e.label),
    error,
    grounding: ungrounded(reply, sources),
    cjk: (reply.match(/[一-鿿぀-ヿ]/g) ?? []).length,
    particles: (reply.match(/ครับ|ค่ะ|คะ(?![ก-๙])/g) ?? []).length,
    thai: /[฀-๿]/.test(reply),
    rightTool: q.wants.length === 0 ? calls.length === 0 : calls.some((c) => q.wants.includes(c.name)),
  }
  answer.verdict = q.expect ? (error ? { pass: false, why: `error ${error.code}` } : q.expect(answer)) : null
  return answer
}

// --- Run ---------------------------------------------------------------------------------------
const baseline = (await unloadAll(), gpu())
console.log(`Ollama ${version}; GPU ${baseline ? `${baseline.name}, ${baseline.used}/${baseline.total} MiB in use before any model is loaded` : 'not readable (nvidia-smi missing)'}`)

const thinkMode = env('CHAT_LOCAL_EVAL_THINK')
const variants = models.flatMap((model) => (thinkMode === '1' ? [{ model, think: false }, { model, think: true }] : [{ model, think: thinkMode === 'only' }]))
const measured = {}
const runs = []
for (const v of variants) {
  const name = `${v.model}${v.think ? ' +think' : ''}`
  console.log(`\n== ${name}`)
  if (!measured[v.model]) measured[v.model] = await measureContext(v.model)
  const numCtx = measured[v.model].chosen ?? CTX_STEPS[0]
  const trace = []
  const tokens = []
  const app = createChatApp({
    model: v.model,
    think: v.think,
    numCtx,
    numGpu: env('CHAT_LOCAL_EVAL_NUM_GPU') ? Number(env('CHAT_LOCAL_EVAL_NUM_GPU')) : undefined,
    ollamaUrl: OLLAMA,
    fullPrompt: env('CHAT_LOCAL_EVAL_PROMPT') === 'full',
    supabaseUrl,
    supabaseKey,
    createClient,
    describe,
    replyTimeoutMs: 120_000,
    log: (e) => {
      if (e.at === 'done') tokens.push(e)
      else if (e.at !== 'history_trimmed') console.log(`  log ${JSON.stringify(e)}`)
    },
    fetch: (url, init) => {
      if (String(url).endsWith('/api/chat') && init?.body) trace.push(JSON.parse(init.body))
      return fetch(url, init)
    },
  })
  await listen(app.server)
  const url = `http://127.0.0.1:${app.server.address().port}`
  await unloadAll()
  const warm = await app.warmUp()
  // As the server does at start: the embedding model is in memory (on the CPU) before the first question.
  if (describe?.embed) await describe.embed(['warm up']).catch(() => {})
  const mark = logSize()
  const answers = []
  for (const q of QUESTIONS) {
    const before = tokens.length
    const a = await ask(url, q, trace)
    a.tokens = tokens[before] ?? null
    answers.push(a)
    console.log(`  ${q.key}: first text ${a.firstText ?? '-'} ms, total ${a.total} ms, tools [${a.calls.map((c) => c.name).join(', ')}]${a.error ? `, ERROR ${a.error.code}` : ''}${a.verdict ? `, ${a.verdict.pass ? 'PASS' : 'FAIL'} (${a.verdict.why})` : ''}`)
  }
  const after = gpu()
  const ps = (await loaded()).find((m) => m.name === v.model)
  const speed = logSince(mark)
  runs.push({ name, ...v, numCtx, warm, answers, speed, gpuAfter: after, ps: ps ? { size: mib(ps.size), vram: mib(ps.size_vram) } : null })
  app.server.closeAllConnections?.()
  await new Promise((r) => app.server.close(r))
}
await unloadAll()

// --- Report ------------------------------------------------------------------------------------
const sec = (ms) => (ms === null || ms === undefined ? '-' : (ms / 1000).toFixed(1))
const median = (xs) => {
  const s = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : null
}
const md = []
md.push('# Librarian on a local model: measurements', '')
md.push(`Run on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by \`npm run test:chat:local\`. Ollama ${version}.`)
md.push(`GPU: ${baseline ? `${baseline.name}, ${baseline.total} MiB, of which ${baseline.used} MiB was already in use by other programs before any model was loaded` : 'nvidia-smi not available'}.`)
md.push(`System prompt: ${env('CHAT_LOCAL_EVAL_PROMPT') === 'full' ? 'full' : 'condensed (core/systemPromptLocal.ts)'}. Questions go through the local server's POST /chat against the hosted catalog, signed out, one at a time.`)
if (describe) {
  const d = describe.summary
  md.push(`Description index (.describe/): ${d.books} books (${Object.entries(d.types).map(([t, n]) => `${t} ${n}`).join(', ')}), ${d.cover_descriptions} with a cover description, ${d.embeddings ? `embeddings by ${d.embeddings} with the query embedded on the CPU` : 'no embeddings (words only)'}.`)
}
md.push('')

md.push('## Context window (num_ctx) and VRAM', '')
md.push('| Model | num_ctx | Model size in memory | On the GPU (Ollama) | Layers on the GPU | Load time | GPU memory in use before -> after load |', '|---|---|---|---|---|---|---|')
for (const [model, m] of Object.entries(measured)) {
  for (const r of m.rows) {
    md.push(r.error ? `| ${model} | ${r.ctx} | ${r.error} | | | | |` : `| ${model} | ${r.ctx} | ${r.size} MiB | ${r.vram} MiB (${r.onGpu}%) | ${r.layers ?? 'not in log'} | ${sec(r.loadMs)} s | ${r.gpuBefore ?? '-'} -> ${r.gpuAfter ?? '-'} MiB |`)
  }
}
md.push('')
for (const [model, m] of Object.entries(measured)) md.push(`- ${model}: ${m.chosen ? `largest window fully on the GPU: **${m.chosen}**` : `no tested window kept the model fully on the GPU; the questions ran at ${CTX_STEPS[0]} with part of the model on the CPU`}.`)
md.push('')

md.push('## Comparison', '')
md.push('| Model | num_ctx | Tokens/s written | Tokens/s read | Median first text | Median total | Slowest | Right tool | Errors | Titles not found in a tool result | CJK characters | ครับ/ค่ะ | Wrong language |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|')
const avg = (xs) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1) : '-')
for (const r of runs) {
  const a = r.answers
  md.push(
    `| ${r.name} | ${r.numCtx} | ${avg(r.speed.genTps)} | ${avg(r.speed.promptTps)} | ${sec(median(a.map((x) => x.firstText)))} s | ${sec(median(a.map((x) => x.total)))} s | ${sec(Math.max(...a.map((x) => x.total)))} s | ${a.filter((x) => x.rightTool).length}/${a.length} | ${a.filter((x) => x.error).length} | ${a.reduce((n, x) => n + x.grounding.missing.length + x.grounding.badVolumes.length, 0)} | ${a.reduce((n, x) => n + x.cjk, 0)} | ${a.reduce((n, x) => n + x.particles, 0)} | ${a.filter((x) => x.reply && x.thai !== (x.q.lang === 'th')).length} |`,
  )
}
md.push('', '"Titles not found in a tool result" is a mechanical check (bold text, link text, quoted text and volume numbers in the reply, looked up in the tool results of that reply). It over-counts button names and under-counts unmarked titles; the transcripts below are the evidence.', '')

if (QUESTIONS.some((q) => q.expect)) {
  md.push('## Judged questions (describe-to-find, recommendations)', '')
  md.push('| Question | Model | Total | Pass | Checks | Cards shown |', '|---|---|---|---|---|---|')
  for (const q of QUESTIONS.filter((x) => x.expect)) {
    for (const r of runs) {
      const a = r.answers.find((x) => x.q.key === q.key)
      md.push(`| ${q.label} | ${r.name} | ${sec(a.total)} s | ${a.verdict.pass ? '**pass**' : '**FAIL**'} | ${a.verdict.why} | ${a.cards.map((c) => `${c.title.slice(0, 40)}${c.volume != null ? ` #${c.volume}` : ''}`).join('; ') || 'none'} |`)
    }
  }
  md.push('')
}

md.push('## Per question', '')
md.push('| Question | Model | First text | Total | Model calls | Tools called | Cards | Page button | Output tokens | Not grounded |', '|---|---|---|---|---|---|---|---|---|---|')
for (const q of QUESTIONS) {
  for (const r of runs) {
    const a = r.answers.find((x) => x.q.key === q.key)
    const bad = [...a.grounding.missing, ...a.grounding.badVolumes.map((n) => `vol ${n}`)]
    md.push(`| ${q.label} | ${r.name} | ${sec(a.firstText)} s | ${sec(a.total)} s | ${a.modelCalls} | ${a.calls.map((c) => c.name).join(', ') || 'none'} | ${a.cards.length} | ${a.actions.map((x) => `${x.path}${x.auto ? ' (auto)' : ''}`).join(', ') || '-'} | ${a.tokens?.output ?? '-'} | ${a.error ? `ERROR ${a.error.code}` : bad.length ? bad.join('; ') : 'none'} |`)
  }
}
md.push('')

md.push('## Transcripts', '')
for (const r of runs) {
  md.push(`### ${r.name} (num_ctx ${r.numCtx}, model load ${sec(r.warm.ms)} s${r.ps ? `, ${r.ps.vram} of ${r.ps.size} MiB on the GPU` : ''})`, '')
  for (const a of r.answers) {
    md.push(`**${a.q.label}.** ${a.q.text}${a.q.page ? `  (on ${a.q.page.path})` : ''}`, '')
    md.push(`- first text ${sec(a.firstText)} s, total ${sec(a.total)} s, ${a.modelCalls} model call(s)${a.tokens ? `, ${a.tokens.input} tokens in, ${a.tokens.output} out` : ''}`)
    for (const c of a.calls) md.push(`- tool: \`${c.name}\` ${JSON.stringify(c.args)}`)
    if (a.statuses.length) md.push(`- status lines: ${a.statuses.join(' / ')}`)
    if (a.cards.length) md.push(`- cards: ${a.cards.map((c) => `${c.title}${c.volume != null ? ` #${c.volume}` : ''}${a.q.expect && c.subtitle ? ` (${c.subtitle})` : ''}`).join('; ')}`)
    if (a.verdict) md.push(`- ${a.verdict.pass ? 'PASS' : 'FAIL'}: ${a.verdict.why}`)
    for (const x of a.actions) md.push(`- page button: "${x.label}" -> ${x.path}${x.auto ? ' (opens by itself)' : ''}`)
    if (a.error) md.push(`- error: ${a.error.code}: ${a.error.message}`)
    md.push('', ...(a.reply.trim() || '(no text)').split('\n').map((l) => `> ${l}`), '')
  }
}

let notes = `${NOTES_MARK}\n\n## Reading notes and decision\n\n(not written yet)\n`
if (fs.existsSync(OUT)) {
  const old = fs.readFileSync(OUT, 'utf8')
  const at = old.indexOf(NOTES_MARK)
  if (at >= 0) notes = old.slice(at)
}
fs.writeFileSync(OUT, md.join('\n') + '\n' + notes)
console.log(`\nWrote ${path.relative(ROOT, OUT)}`)
for (const r of runs) console.log(`${r.name}: median first text ${sec(median(r.answers.map((x) => x.firstText)))} s, median total ${sec(median(r.answers.map((x) => x.total)))} s, right tool ${r.answers.filter((x) => x.rightTool).length}/${r.answers.length}, errors ${r.answers.filter((x) => x.error).length}`)
