// Librarian on a local model, unit tests (part of `npm run test:chat`; no Ollama and no network needed):
//   L1. lenient tool arguments for small models (repair, clear errors)
//   L2. the text gate: a tool call written as text never becomes reply text
//   L3. the Ollama provider against a stub HTTP server: streamed text, a tool call, malformed tool calls,
//       a broken connection, model not found, the six-round cap, history trimming, cancel
//   L4. the local server (scripts/chat-local/app.mjs): CORS, health, the contract, queue, rate limit,
//       disconnect, timeout, nothing of the visitor's text in the logs
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NOW, S, USER, fakeDb, listen } from './chat-fakes.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const core = (f) => import(new URL(`../functions/chat/core/${f}`, import.meta.url).href)
const { runChat } = await core('loop.ts')
const { runTool, repairInput, toolSpecs } = await core('tools.ts')
const { ollamaProvider, TextGate, looksLikeToolCall, estimateTokens, OllamaError } = await core('providers/ollama.ts')
const { SYSTEM_PROMPT_LOCAL } = await core('systemPromptLocal.ts')
const { SYSTEM_PROMPT } = await core('systemPrompt.ts')
const { validateAppPath } = await core('routes.ts')
const { createChatApp, ReplyQueue, memoryLimiter, visitorAddress, DEFAULT_ORIGINS, DEFAULT_MODEL, NUM_CTX } = await import('../../scripts/chat-local/app.mjs')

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(15)
  }
  return false
}
const close = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })

// ---------------------------------------------------------------------------
// A stub Ollama. `script` is a list of steps, one per POST /api/chat:
//   { text: ['a', 'b'] }                 streamed text
//   { tools: [{ name, arguments }] }     tool calls (optionally with text)
//   { status: 404, error: '…' }          an HTTP error
//   { breakAfter: ['a'] }                some text, then the connection drops without a closing chunk
//   { hang: true }                       headers, then nothing until the client goes away
//   { hold: promise, text: [...] }       waits for the promise before answering
// ---------------------------------------------------------------------------
async function stubOllama(script, { models = ['qwen3:test'] } = {}) {
  const requests = []
  const closed = []
  let step = 0
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/version') return void res.end(JSON.stringify({ version: '0.40.0-stub' }))
    if (req.method === 'GET' && req.url === '/api/tags') return void res.end(JSON.stringify({ models: models.map((name) => ({ name, model: name })) }))
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', async () => {
      if (req.url === '/api/generate') return void res.end(JSON.stringify({ done: true }))
      const body = JSON.parse(raw)
      const index = requests.length
      requests.push(body)
      res.on('close', () => closed.push(index))
      const s = typeof script === 'function' ? script(body, index) : (script[step++] ?? { text: ['(script ended)'] })
      if (s.hold) await s.hold
      if (s.status) {
        res.writeHead(s.status, { 'content-type': 'application/json' })
        return void res.end(JSON.stringify({ error: s.error ?? 'error' }))
      }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      const line = (o) => res.write(JSON.stringify({ model: body.model, created_at: 'now', ...o }) + '\n')
      if (s.hang) return void line({ message: { role: 'assistant', content: '' }, done: false })
      for (const t of s.breakAfter ?? []) line({ message: { role: 'assistant', content: t }, done: false })
      if (s.breakAfter) {
        await sleep(20)
        return void res.destroy()
      }
      for (const t of s.text ?? []) {
        line({ message: { role: 'assistant', content: t }, done: false })
        if (s.slow) await sleep(s.slow)
      }
      if (s.tools) line({ message: { role: 'assistant', content: '', tool_calls: s.tools.map((t, i) => ({ type: 'function', function: { index: i, name: t.name, arguments: t.arguments } })) }, done: false })
      if (s.midError) return void res.end(JSON.stringify({ error: s.midError }) + '\n')
      res.end(JSON.stringify({ model: body.model, message: { role: 'assistant', content: '' }, done: true, done_reason: s.length ? 'length' : 'stop', prompt_eval_count: 1234, eval_count: 56 }) + '\n')
    })
  })
  const url = await listen(server)
  return { url, requests, closed, server, stop: () => close(server) }
}

const ask = (text, extra = {}) => ({ turns: [{ role: 'user', text }], page: { path: '/' }, locale: 'th-TH', ...extra })

async function run(script, body, extra = {}) {
  const ollama = await stubOllama(script)
  const events = []
  const logs = []
  const db = extra.db ?? fakeDb()
  const provider = ollamaProvider({ model: 'qwen3:test', baseUrl: ollama.url, numCtx: extra.numCtx ?? 8192, log: (e) => logs.push(e), ...(extra.provider ?? {}) })
  await runChat(body, { provider, db, userId: null, now: () => NOW, log: (e) => logs.push(e), ...(extra.deps ?? {}) }, (e) => events.push(e))
  await ollama.stop()
  return { events, logs, db, requests: ollama.requests, closed: ollama.closed, types: events.map((e) => e.type), text: events.filter((e) => e.type === 'delta').map((e) => e.text).join('') }
}
const endsOnce = (types) => types.filter((t) => t === 'done' || t === 'error').length === 1 && ['done', 'error'].includes(types.at(-1))

// ---------------------------------------------------------------------------
console.log('== L1. Lenient tool arguments')
{
  const spec = Object.fromEntries(toolSpecs().map((t) => [t.name, t.schema]))
  check('toolSpecs: nine tools, plain JSON Schema', toolSpecs().length === 9 && toolSpecs().every((t) => t.schema.type === 'object' && t.description.length > 40))
  const r1 = repairInput(spec.search_catalog, { query: 'witch watch' })
  check('missing optional fields become null', JSON.stringify(r1) === JSON.stringify({ query: 'witch watch', publisher: null, item_type: null, genre: null, status: null }), r1)
  const r2 = repairInput(spec.check_availability, { title: 'Witch Watch', series_id: 'null', volume: '3', extra: 1 })
  check('"null" as a word, a number as text, an unknown field', r2.series_id === null && r2.volume === 3 && !('extra' in r2), r2)
  const r3 = repairInput(spec.recommend, { like: 'Frieren', genres: null, item_type: 'Light Novel', completed_only: 'false' })
  check('a single title becomes a list, null list becomes [], enum spelling, boolean as text', JSON.stringify(r3.like) === '["Frieren"]' && Array.isArray(r3.genres) && r3.item_type === 'light_novel' && r3.completed_only === false && r3.max_volumes === null, r3)
  const r4 = repairInput(spec.open_page, { path: '/new', label: 'Open', auto: 'true' })
  check('open_page: boolean as text', r4.auto === true, r4)
  const r5 = repairInput(spec.search_catalog, '{"query":"frieren"}')
  check('arguments given as a JSON string are parsed', r5.query === 'frieren' && r5.genre === null, r5)
  const r6 = repairInput(spec.get_series, { series_id: S.witch })
  check('a required field with no safe default stays missing', !('focus' in r6), r6)

  const ctx = { db: fakeDb(), userId: null, today: '2026-12-22', lang: 'th' }
  const ok = await runTool('search_catalog', { query: 'witch watch' }, ctx, { lenient: true })
  check('lenient: a near-miss input runs', !ok.isError && (ok.cards?.length ?? 0) > 0, ok.result)
  const bad = await runTool('get_series', { series_id: S.witch }, ctx, { lenient: true })
  check('lenient: a refused input says what is wrong and what to do', bad.isError && /focus is missing/.test(bad.result.error) && /Call get_series again/.test(bad.result.error), bad.result)
  const bad2 = await runTool('check_availability', { title: 'x', series_id: null, volume: 'three' }, ctx, { lenient: true })
  check('lenient: a wrong type is named', bad2.isError && /volume must be number or null/.test(bad2.result.error), bad2.result)
  const unknown = await runTool('find_book', {}, ctx, { lenient: true })
  check('lenient: an unknown tool lists the real ones', unknown.isError && unknown.result.available_tools?.includes('search_catalog'), unknown.result)
  const strict = await runTool('search_catalog', { query: 'witch watch' }, ctx)
  check('strict (Claude) path is unchanged: INVALID_JSON', strict.isError && 'INVALID_JSON' in strict.result, strict.result)
  const path1 = await runTool('open_page', { path: 'https://evil.example/', label: 'x', auto: true }, ctx, { lenient: true })
  check('lenient does not loosen the route allow-list', path1.isError && !path1.action && !validateAppPath('https://evil.example/').ok, path1.result)
}

// ---------------------------------------------------------------------------
console.log('== L2. Text gate')
{
  const names = toolSpecs().map((t) => t.name)
  const gate = (chunks, hadCalls = false) => {
    const out = []
    const g = new TextGate((t) => out.push(t), names)
    for (const c of chunks) g.push(c)
    g.end(hadCalls)
    return { text: out.join(''), parts: out, bad: g.bad, raw: g.raw }
  }
  const plain = gate(['มี ', 'WITCH WATCH', ' ในแคตตาล็อก'])
  check('plain text streams through chunk by chunk', plain.text === 'มี WITCH WATCH ในแคตตาล็อก' && plain.parts.length === 3 && !plain.bad, plain)
  const tag = gate(['<tool', '_call>\n{"name": "search_catalog", "arguments": {"query": "x"}}\n</tool_call>'])
  check('<tool_call> at the start: nothing shown, marked bad', tag.text === '' && tag.bad, tag)
  const json = gate(['{"name": "search_catalog", ', '"arguments": {"query": "witch"}}'])
  check('a JSON tool call as text: nothing shown, marked bad', json.text === '' && json.bad, json)
  const fenced = gate(['```json\n{"name":"recommend","parameters":{"genres":["Fantasy"]}}\n```'])
  check('a fenced JSON tool call: nothing shown, marked bad', fenced.text === '' && fenced.bad, fenced)
  const mid = gate(['ขอค้นหาก่อนนะ ', '<tool_call>{"name":"search_catalog"}</tool_call>'])
  check('<tool_call> after some text: the text stays, the call is cut, marked bad', mid.text.trim() === 'ขอค้นหาก่อนนะ' && mid.bad, mid)
  const split = gate(['ลองดูนะ <to', 'ol_call>{"name":"x"}'])
  check('a tag split across chunks is still caught', split.text.trim() === 'ลองดูนะ' && split.bad, split)
  const lt = gate(['a < b และ ', '<3 มังงะ'])
  check('an ordinary "<" is not swallowed', lt.text === 'a < b และ <3 มังงะ' && !lt.bad, lt)
  const brace = gate(['{เล่มพิเศษ} มี 2 แบบ'])
  check('a reply that merely starts with a brace is shown at the end', brace.text === '{เล่มพิเศษ} มี 2 แบบ' && !brace.bad, brace)
  const link = gate(['[WITCH WATCH](/series/1) มี 12 เล่ม'])
  check('a reply that starts with a link streams', link.text.startsWith('[WITCH WATCH]') && !link.bad, link)
  const think = gate(['<think>the user wants…</think>', 'มี 12 เล่ม'])
  check('a leaked <think> block is removed', think.text === 'มี 12 เล่ม' && !think.bad, think)
  const draft = gate(['{"query": "witch watch"}'], true)
  check('JSON next to a real tool call is dropped, not shown', draft.text === '' && !draft.bad, draft)
  check('looksLikeToolCall: function-call spelling', looksLikeToolCall('search_catalog(query="witch watch")', names) && !looksLikeToolCall('WITCH WATCH (Luckpim) มี 12 เล่ม', names))
  check('estimateTokens counts Thai heavier than Latin', estimateTokens('ก'.repeat(100)) > estimateTokens('a'.repeat(100)) * 2)
}

// ---------------------------------------------------------------------------
console.log('== L3. Ollama provider against a stub server')
{
  const search = { name: 'search_catalog', arguments: { query: 'witch watch', publisher: null, item_type: null, genre: null, status: null } }

  // a. streamed text
  const a = await run([{ text: ['กดปุ่ม ', '"Want"', ' ใต้ชื่อหนังสือ'] }], ask('เพิ่มเข้า wishlist ยังไง'))
  check('text without a lookup is held until it is read, then sent whole', a.types.at(-1) === 'done' && a.types.slice(0, -1).every((t) => t === 'delta') && a.text === 'กดปุ่ม "Want" ใต้ชื่อหนังสือ', a.types)
  const p = a.requests[0]
  check('request: model, stream, thinking off', p.model === 'qwen3:test' && p.stream === true && p.think === false, { model: p.model, stream: p.stream, think: p.think })
  check('request: num_ctx set explicitly, output capped, low temperature', p.options.num_ctx === 8192 && p.options.num_predict > 0 && p.options.temperature <= 0.5, p.options)
  check('request: tools in Ollama function shape', p.tools.length === 9 && p.tools.every((t) => t.type === 'function' && t.function.name && t.function.parameters.type === 'object'))
  check('request: one system message, exactly the condensed prompt (stable, so the model server keeps it evaluated)', p.messages[0].role === 'system' && p.messages[0].content === SYSTEM_PROMPT_LOCAL && p.messages.filter((m) => m.role === 'system').length === 1)
  check('request: the request context travels with the visitor turn', p.messages[1].role === 'user' && p.messages[1].content.includes('Today is 2026-12-22') && p.messages[1].content.endsWith('เพิ่มเข้า wishlist ยังไง') && p.messages.length === 2, p.messages[1])
  check('usage is logged without any text', a.logs.some((l) => l.at === 'done' && l.provider === 'ollama' && l.model === 'qwen3:test' && l.input === 1234 && l.output === 56) && !JSON.stringify(a.logs).includes('wishlist'), a.logs)
  check('condensed prompt keeps the truth rule, the scope and the wishlist guide, and is under half the full one', /must come from a tool result/.test(SYSTEM_PROMPT_LOCAL) && /Only Book Shelf/.test(SYSTEM_PROMPT_LOCAL) && /"Owned" and "Want"/.test(SYSTEM_PROMPT_LOCAL) && SYSTEM_PROMPT_LOCAL.length < SYSTEM_PROMPT.length * 0.6, `${SYSTEM_PROMPT_LOCAL.length} vs ${SYSTEM_PROMPT.length}`)
  const full = await run([{ text: ['ok'] }], ask('hi'), { provider: { systemPrompt: SYSTEM_PROMPT, think: true } })
  check('options: full prompt and thinking can be switched on', full.requests[0].messages[0].content === SYSTEM_PROMPT && full.requests[0].think === true)

  // b. a tool call, then the answer
  const b = await run([{ tools: [search] }, { text: ['มี WITCH WATCH ในแคตตาล็อก'] }], ask('มี witch watch ไหม'))
  // The text may arrive as more than one delta: the last few characters are held back until the turn ends (core/tidy.ts).
  check('tool call: status, cards, delta, done', /^status,cards,(delta,)+done$/.test(b.types.join(',')) && b.text === 'มี WITCH WATCH ในแคตตาล็อก', b.types)
  check('tool call: the card comes from the catalog', b.events[1].cards[0].id === S.witch && b.events[1].cards[0].title === 'WITCH WATCH', b.events[1].cards[0])
  const m2 = b.requests[1].messages
  check('second request: the assistant tool call, then a tool message with tool_name', m2.at(-2).role === 'assistant' && m2.at(-2).tool_calls[0].function.name === 'search_catalog' && typeof m2.at(-2).tool_calls[0].function.arguments === 'object' && m2.at(-1).role === 'tool' && m2.at(-1).tool_name === 'search_catalog' && m2.at(-1).content.includes('WITCH WATCH'), m2.slice(-2))

  // c. malformed tool calls
  const c1 = await run([{ tools: [{ name: 'search_catalog', arguments: { query: 'witch watch' } }] }, { text: ['มี'] }], ask('มี witch watch ไหม'))
  check('missing optional arguments are repaired and the tool runs', c1.types.includes('cards') && !c1.requests[1].messages.at(-1).content.includes('error'), c1.types)
  const c2 = await run([{ tools: [{ name: 'get_series', arguments: { id: S.witch } }] }, { tools: [{ name: 'get_series', arguments: { series_id: S.witch, focus: 'overview' } }] }, { text: ['12 เล่ม'] }], ask('witch watch มีกี่เล่ม'))
  const err = JSON.parse(c2.requests[1].messages.at(-1).content)
  check('bad arguments: the model gets a clear error and can correct itself', /series_id is missing/.test(err.error) && c2.types.includes('cards') && c2.types.at(-1) === 'done', err)
  const c3 = await run([{ tools: [{ name: 'lookup', arguments: {} }] }, { text: ['ขออภัย'] }], ask('x y'))
  check('an unknown tool name is an error result, not a crash', JSON.parse(c3.requests[1].messages.at(-1).content).error.includes('Unknown tool') && c3.types.at(-1) === 'done')
  const c4 = await run([{ tools: [{ name: 'search_catalog', arguments: '{"query": "witch watch"}' }] }, { text: ['มี'] }], ask('มี witch watch ไหม'))
  check('arguments sent as a JSON string are parsed', c4.types.includes('cards'), c4.types)
  const c5 = await run([{ text: ['<tool_call>\n{"name": "search_catalog", "arguments": {"query": "witch watch"}}\n</tool_call>'] }, { tools: [search] }, { text: ['มี WITCH WATCH'] }], ask('มี witch watch ไหม'))
  check('a tool call written as text is a failed round, never reply text', !c5.text.includes('tool_call') && !c5.text.includes('search_catalog') && c5.text === 'มี WITCH WATCH' && c5.types.at(-1) === 'done', c5.text)
  check('…and the model is told why', c5.requests[1].messages.at(-1).role === 'user' && /tool call as text/.test(c5.requests[1].messages.at(-1).content) && c5.requests[1].messages.at(-2).role === 'assistant')
  check('…and it counts against the round cap', c5.logs.some((l) => l.at === 'bad_tool_call') && c5.logs.find((l) => l.at === 'done').tool_rounds === 2, c5.logs)
  const c6 = await run(() => ({ text: ['{"name": "search_catalog", "arguments": {"query": "x"}}'] }), ask('มี witch watch ไหม'))
  check('a model that only ever writes tool calls as text: seven calls, a polite fallback, no JSON shown', c6.requests.length === 7 && !c6.text.includes('{') && c6.text.length > 10 && c6.types.at(-1) === 'done', { n: c6.requests.length, text: c6.text })

  // d. the round cap
  const d = await run((body) => (body.tools ? { tools: [search] } : { text: ['สรุปได้เท่านี้'] }), ask('มี witch watch ไหม'))
  check('six tool rounds, then a call without tools', d.requests.length === 7 && d.requests.slice(0, 6).every((r) => Array.isArray(r.tools)) && !('tools' in d.requests[6]) && d.text === 'สรุปได้เท่านี้', d.requests.map((r) => !!r.tools))

  // e. a broken connection
  const e1 = await run([{ breakAfter: [] }, { text: ['ได้เลย'] }], ask('สวัสดี'))
  check('connection dropped before any text: the turn is issued once more', e1.requests.length === 2 && e1.text === 'ได้เลย' && e1.types.at(-1) === 'done', e1.types)
  const e2 = await run([{ breakAfter: [] }, { breakAfter: [] }, { text: ['no'] }], ask('สวัสดี'))
  check('dropped twice: one error, unavailable, in Thai', e2.requests.length === 2 && endsOnce(e2.types) && e2.events.at(-1).code === 'unavailable' && /Booky/.test(e2.events.at(-1).message), e2.events)
  const a2 = await run([{ tools: [search] }, { text: ['มี ', 'WITCH ', 'WATCH'] }], ask('มี witch watch ไหม'))
  check('text after a lookup streams as it is written', a2.types.filter((t) => t === 'delta').length === 3 && a2.text === 'มี WITCH WATCH', a2.types)
  const e0 = await run([{ breakAfter: ['ครึ่งแรกของคำตอบที่ยาวพอ', 'แต่ยังไม่มีใครเห็น'] }, { text: ['ได้เลย'] }], ask('สวัสดี'))
  check('dropped while the text was still held: asked again, the half is never shown', e0.requests.length === 2 && e0.text === 'ได้เลย' && e0.types.at(-1) === 'done', e0.types)
  const e3 = await run([{ tools: [search] }, { breakAfter: ['ครึ่งแรกของคำตอบที่ยาวพอ', 'จะไปถึงผู้ถามแล้ว'] }, { text: ['no'] }], ask('มี witch watch ไหม'))
  check('dropped after text reached the visitor: no retry, an error', e3.requests.length === 2 && e3.events.at(-1).type === 'error', e3.types)
  const e4 = await run([{ status: 404, error: 'model "qwen3:test" not found, try pulling it first' }, { text: ['no'] }], ask('hello there'))
  check('model not pulled (404): final, not retried, unavailable in English', e4.requests.length === 1 && e4.events.at(-1).code === 'unavailable' && /Booky/.test(e4.events.at(-1).message) && e4.logs.some((l) => l.at === 'reply' && l.error === 'OllamaError' && l.status === 404), e4.logs)
  const e5 = await run([{ text: [], midError: 'CUDA out of memory' }, { text: ['ตอบได้แล้ว'] }], ask('สวัสดี'))
  check('an error line in the stream: retried once', e5.requests.length === 2 && e5.text === 'ตอบได้แล้ว', e5.types)
  const e6 = await run([{ status: 400, error: 'registry.ollama.ai/library/x does not support thinking' }, { text: ['ok'] }], ask('hello there'))
  check('a model without a thinking mode: asked again without the think field', e6.requests.length === 2 && 'think' in e6.requests[0] && !('think' in e6.requests[1]) && e6.text === 'ok', e6.types)
  const down = []
  await runChat(ask('hello there'), { provider: ollamaProvider({ model: 'qwen3:test', baseUrl: 'http://127.0.0.1:9', numCtx: 4096 }), db: fakeDb(), userId: null, now: () => NOW }, (e) => down.push(e))
  check('Ollama not running: unavailable', down.length === 1 && down[0].code === 'unavailable', down)
  check('OllamaError keeps its status', new OllamaError(404, 'x').status === 404)

  // f. cut short
  const f = await run([{ text: ['ยาวมาก'], length: true }], ask('สวัสดี'))
  check('done_reason length ends the reply with what was written', f.text === 'ยาวมาก' && f.types.at(-1) === 'done')

  // g. history that does not fit the context window is trimmed from the old end
  const long = 'ก'.repeat(700)
  const turns = []
  for (let i = 0; i < 8; i++) turns.push({ role: 'user', text: `${i} ${long}` }, { role: 'assistant', text: `${i} ${long}` })
  turns.push({ role: 'user', text: 'คำถามล่าสุด' })
  const g = await run([{ text: ['ok'] }], { turns, page: { path: '/' } }, { numCtx: 8192 })
  const gm = g.requests[0].messages
  check('old turns are dropped, the newest kept, the first kept turn is the visitor\'s', gm.length < turns.length + 1 && gm.at(-1).content.endsWith('คำถามล่าสุด') && gm[1].role === 'user' && g.logs.some((l) => l.at === 'history_trimmed'), { kept: gm.length, of: turns.length + 1 })
  const g2 = await run([{ text: ['ok'] }], { turns, page: { path: '/' } }, { numCtx: 32768 })
  check('a large window keeps every turn', g2.requests[0].messages.length === turns.length + 1)

  // h. cancel
  const abort = new AbortController()
  const ollama = await stubOllama([{ hang: true }])
  const events = []
  const pending = runChat(ask('สวัสดี'), { provider: ollamaProvider({ model: 'qwen3:test', baseUrl: ollama.url, numCtx: 8192 }), db: fakeDb(), userId: null, now: () => NOW, signal: abort.signal }, (e) => events.push(e))
  await until(() => ollama.requests.length === 1)
  abort.abort()
  await pending
  const sawClose = await until(() => ollama.closed.length === 1)
  check('cancel: the model request is closed and no event is sent', sawClose && events.length === 0, { closed: ollama.closed, events })
  await ollama.stop()
}

// ---------------------------------------------------------------------------
console.log('== L4. The local server')
const SECRET_KEY = 'sb_publishable_TESTKEY'
async function startApp(script, config = {}) {
  const ollama = await stubOllama(script, config.stub)
  const logs = []
  const app = createChatApp({
    model: 'qwen3:test',
    ollamaUrl: ollama.url,
    numCtx: 8192,
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: SECRET_KEY,
    db: (userId) => fakeDb(userId ? { collection: {} } : {}),
    verifyUser: async (token) => (token === 'aaa.bbb.ccc' ? USER : null),
    now: () => NOW,
    log: (e) => logs.push(e),
    ...config,
  })
  const url = await listen(app.server)
  return { app, url, ollama, logs, stop: async () => (await close(app.server), await ollama.stop()) }
}
function parseSse(text) {
  return text
    .split(/\r?\n\r?\n/)
    .map((block) => block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n'))
    .filter(Boolean)
    .map((d) => JSON.parse(d))
}
async function post(url, body, headers = {}, init = {}) {
  const res = await fetch(`${url}/chat`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body), ...init })
  const text = await res.text()
  return { res, text, events: res.headers.get('content-type')?.includes('event-stream') ? parseSse(text) : [] }
}

{
  check('defaults: the live site and the dev ports are the allowed origins', JSON.stringify(DEFAULT_ORIGINS) === JSON.stringify(['https://kyzz693.github.io', 'http://localhost:5173', 'http://localhost:4173', 'http://localhost:4174']))
  check('defaults: the default model has a measured context size', typeof DEFAULT_MODEL === 'string' && NUM_CTX[DEFAULT_MODEL] >= 4096, { DEFAULT_MODEL, NUM_CTX })
  const entry = fs.readFileSync(path.join(ROOT, 'scripts', 'chat-local', 'server.mjs'), 'utf8')
  check('server.mjs listens on 127.0.0.1 only', /\.listen\(port, '127\.0\.0\.1'/.test(entry) && !/0\.0\.0\.0/.test(entry))

  // CORS, health, the contract
  const s = await startApp([{ tools: [{ name: 'search_catalog', arguments: { query: 'witch watch' } }] }, { text: ['มี ', 'WITCH WATCH'] }])
  const pre = await fetch(`${s.url}/chat`, { method: 'OPTIONS', headers: { origin: 'https://kyzz693.github.io', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,apikey,content-type' } })
  check('preflight from the live site: 204 with the headers the frontend sends', pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://kyzz693.github.io' && /authorization/.test(pre.headers.get('access-control-allow-headers')) && /apikey/.test(pre.headers.get('access-control-allow-headers')) && /POST/.test(pre.headers.get('access-control-allow-methods')))
  const preBad = await fetch(`${s.url}/chat`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })
  check('preflight from another site: no allow-origin', preBad.headers.get('access-control-allow-origin') === null)
  const bad = await post(s.url, ask('มี witch watch ไหม'), { origin: 'https://evil.example' })
  check('POST from another site: 403, the model is not asked', bad.res.status === 403 && s.ollama.requests.length === 0)
  const get = await fetch(`${s.url}/chat`)
  check('GET /chat: 405', get.status === 405)
  check('unknown path: 404', (await fetch(`${s.url}/nope`)).status === 404)

  const health = await (await fetch(`${s.url}/health`)).json()
  check('health: model, Ollama state, queue', health.ok === true && health.model === 'qwen3:test' && health.ollama.reachable && health.ollama.model_pulled && health.queue.answering === 0 && health.queue.waiting === 0 && health.num_ctx === 8192, health)
  check('health: no secrets', !JSON.stringify(health).includes(SECRET_KEY) && !JSON.stringify(health).includes('supabase'))

  const ok = await post(s.url, ask('มี witch watch ไหม'), { origin: 'http://localhost:5173', apikey: SECRET_KEY, authorization: `Bearer ${SECRET_KEY}` })
  check('POST /chat: an event stream with the CORS header', ok.res.status === 200 && ok.res.headers.get('content-type').startsWith('text/event-stream') && ok.res.headers.get('access-control-allow-origin') === 'http://localhost:5173')
  check('POST /chat: status, cards, delta, delta, done', JSON.stringify(ok.events.map((e) => e.type)) === JSON.stringify(['status', 'cards', 'delta', 'delta', 'done']) && ok.events[1].cards[0].title === 'WITCH WATCH', ok.events.map((e) => e.type))
  check('SSE frames carry the event name and the whole event as data', /event: delta\ndata: \{"type":"delta"/.test(ok.text) && ok.text.startsWith(': ok\n\n'))
  check('logs carry no visitor text and no key', !JSON.stringify(s.logs).includes('witch') && !JSON.stringify(s.logs).includes(SECRET_KEY) && s.logs.some((l) => l.at === 'done' && l.signed_in === false), s.logs)

  const junk = await post(s.url, '{not json')
  check('unreadable body: bad_request', junk.events.length === 1 && junk.events[0].code === 'bad_request', junk.events)
  const long = await post(s.url, ask('ก'.repeat(801)))
  check('a message over 800 characters: too_long, in Thai', long.events.length === 1 && long.events[0].code === 'too_long' && /800/.test(long.events[0].message), long.events)
  const many = await post(s.url, { turns: Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'hello' })), page: { path: '/' } })
  check('more than 20 turns: too_long', many.events[0]?.code === 'too_long', many.events)
  const huge = await post(s.url, JSON.stringify({ turns: [{ role: 'user', text: 'x'.repeat(300_000) }], page: { path: '/' } })).catch((e) => ({ events: [{ code: 'too_long', dropped: String(e) }] }))
  check('a body over 256 KB is refused', huge.events[0]?.code === 'too_long', huge.events)
  await s.stop()

  // Ollama down
  const dead = await startApp([], { ollamaUrl: 'http://127.0.0.1:9' })
  const h2 = await (await fetch(`${dead.url}/health`)).json()
  check('health when Ollama is down: ok false, still answers', h2.ok === false && h2.ollama.reachable === false, h2)
  const d2 = await post(dead.url, ask('hello there'))
  check('chat when Ollama is down: a polite unavailable', d2.events.length === 1 && d2.events[0].code === 'unavailable', d2.events)
  await dead.stop()
  const missing = await startApp([], { stub: { models: ['other:1b'] } })
  const h3 = await (await fetch(`${missing.url}/health`)).json()
  check('health when the model is not pulled: ok false', h3.ok === false && h3.ollama.reachable && !h3.ollama.model_pulled, h3)
  await missing.stop()
}

{
  // Visitor address
  check('address: forwarded header believed from this machine, last hop', JSON.stringify(visitorAddress('127.0.0.1', { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' })) === JSON.stringify({ address: '203.0.113.9', forwarded: true }))
  check('address: forwarded header ignored from any other peer', visitorAddress('10.0.0.5', { 'x-forwarded-for': '203.0.113.9' }).address === '10.0.0.5')
  check('address: no header, the peer itself', visitorAddress('::1', {}).address === '::1' && visitorAddress('::1', {}).forwarded === false)

  // Rate limit
  let clock = NOW.getTime()
  const limiter = memoryLimiter(() => new Date(clock))
  const takes = []
  for (let i = 0; i < 4; i++) takes.push(await limiter.take('ip:a', 3))
  check('limiter: n allowed, then refused', JSON.stringify(takes) === '[true,true,true,false]', takes)
  check('limiter: another subject has its own count', (await limiter.take('ip:b', 3)) === true)
  clock += 3_600_000
  check('limiter: the next clock hour starts fresh', (await limiter.take('ip:a', 3)) === true)

  const s = await startApp(() => ({ text: ['ok'] }))
  const from = (ip, extra = {}) => post(s.url, ask('hello there'), { 'x-forwarded-for': ip, ...extra })
  const codes = []
  for (let i = 0; i < 16; i++) codes.push((await from('203.0.113.9')).events.at(-1))
  check('15 messages an hour for a signed-out address, the 16th is rate_limited', codes.slice(0, 15).every((e) => e.type === 'done') && codes[15].code === 'rate_limited' && /sign|log/i.test(codes[15].message), codes[15])
  check('a refused message does not reach the model', s.ollama.requests.length === 15)
  check('another address is not affected', (await from('198.51.100.7')).events.at(-1).type === 'done')
  const signedIn = []
  for (let i = 0; i < 61; i++) signedIn.push((await from('203.0.113.9', { authorization: 'Bearer aaa.bbb.ccc' })).events.at(-1))
  check('signed in: counted per user, 60 an hour, even from a limited address', signedIn.slice(0, 60).every((e) => e.type === 'done') && signedIn[60].code === 'rate_limited', signedIn[60])
  check('a forged token is a signed-out visitor', (await from('203.0.113.9', { authorization: 'Bearer xxx.yyy.zzz' })).events.at(-1).code === 'rate_limited')
  check('the server noticed the forwarding header', (await (await fetch(`${s.url}/health`)).json()).forwarded_header_seen === true)
  await s.stop()
}

{
  // Queue: unit
  const q = new ReplyQueue(1, 2)
  const r1 = await q.acquire()
  const seen = { b: [], c: [] }
  const pb = q.acquire({ onPosition: (n) => seen.b.push(n) })
  const leave = new AbortController()
  const pc = q.acquire({ onPosition: (n) => seen.c.push(n), signal: leave.signal })
  const full = await q.acquire().catch((e) => e.code)
  check('queue: one answering, two waiting, the next is refused', q.active === 1 && q.waiting.length === 2 && full === 'queue_full')
  check('queue: each waiter is told how many are ahead', JSON.stringify(seen) === JSON.stringify({ b: [1], c: [2] }), seen)
  r1()
  const r2 = await pb
  check('queue: release hands the turn to the first in line and moves the rest up', q.active === 1 && q.waiting.length === 1 && JSON.stringify(seen.c) === '[2,1]', seen)
  leave.abort()
  check('queue: a waiter who leaves is removed', (await pc.catch((e) => e.code)) === 'left' && q.waiting.length === 0)
  r2()
  r2()
  check('queue: released twice counts once', q.active === 0)

  // Queue: through the server
  let open
  const gate = new Promise((r) => (open = r))
  const s = await startApp((body, i) => (i === 0 ? { hold: gate, text: ['คำตอบแรก'] } : { text: ['คำตอบถัดไป'] }), { queueMax: 1 })
  const first = post(s.url, ask('คำถามแรก'), { 'x-forwarded-for': '203.0.113.1' })
  await until(() => s.ollama.requests.length === 1)
  const second = post(s.url, ask('คำถามสอง'), { 'x-forwarded-for': '203.0.113.2' })
  await until(() => s.app.queue.waiting.length === 1)
  const h = await (await fetch(`${s.url}/health`)).json()
  check('health shows one answering and one waiting', h.queue.answering === 1 && h.queue.waiting === 1, h.queue)
  const third = await post(s.url, ask('question three'), { 'x-forwarded-for': '203.0.113.3' })
  check('queue full: unavailable with a "busy, try again in a minute" message', third.events.length === 1 && third.events[0].code === 'unavailable' && /busy/.test(third.events[0].message) && /minute/.test(third.events[0].message), third.events)
  check('only one model request runs at a time', s.ollama.requests.length === 1)
  open()
  const [a, b] = await Promise.all([first, second])
  check('the first visitor is answered', a.events.at(-1).type === 'done' && a.events.some((e) => e.text === 'คำตอบแรก'), a.events)
  check('the waiting visitor saw the queue status in Thai, then the answer', b.events[0].type === 'status' && b.events[0].label === 'รอคิวอยู่ อีก 1 คน' && b.events.at(-1).type === 'done', b.events)
  check('the queue is empty afterwards', s.app.queue.active === 0 && s.app.queue.waiting.length === 0)
  await s.stop()

  // English queue status, and leaving the line
  let open2
  const gate2 = new Promise((r) => (open2 = r))
  const s2 = await startApp((body, i) => (i === 0 ? { hold: gate2, text: ['one'] } : { text: ['two'] }))
  const p1 = post(s2.url, ask('first question'), { 'x-forwarded-for': '203.0.113.1' })
  await until(() => s2.ollama.requests.length === 1)
  const walk = new AbortController()
  const p2 = post(s2.url, ask('second question'), { 'x-forwarded-for': '203.0.113.2' }, { signal: walk.signal }).catch((e) => e.name)
  await until(() => s2.app.queue.waiting.length === 1)
  const p3 = post(s2.url, ask('third question'), { 'x-forwarded-for': '203.0.113.3' })
  await until(() => s2.app.queue.waiting.length === 2)
  walk.abort()
  const left = await until(() => s2.app.queue.waiting.length === 1)
  check('a visitor who leaves the line gives up the place', left && (await p2) === 'AbortError')
  open2()
  const c = await p3
  const labels = c.events.filter((e) => e.type === 'status').map((e) => e.label)
  check('the visitor behind moves up: "2 ahead" then "1 ahead"', JSON.stringify(labels) === JSON.stringify(['Waiting in line, 2 ahead', 'Waiting in line, 1 ahead']) && c.events.at(-1).type === 'done', labels)
  await p1
  check('the visitor who left never reached the model', s2.ollama.requests.length === 2)
  await s2.stop()
}

{
  // Disconnect while the model is answering
  const s = await startApp((body, i) => (i === 0 ? { hang: true } : { text: ['ok'] }))
  const walk = new AbortController()
  const p = post(s.url, ask('คำถามที่ยกเลิก'), {}, { signal: walk.signal }).catch((e) => e.name)
  await until(() => s.ollama.requests.length === 1)
  walk.abort()
  await p
  const cancelled = await until(() => s.ollama.closed.includes(0))
  const freed = await until(() => s.app.queue.active === 0)
  check('disconnect: the model request is cancelled and the slot is freed', cancelled && freed, { closed: s.ollama.closed, active: s.app.queue.active })
  const next = await post(s.url, ask('next question'))
  check('the next visitor is answered straight away', next.events.at(-1).type === 'done' && !next.events.some((e) => e.type === 'status'), next.events)
  await s.stop()

  // Timeout
  const t = await startApp([{ hang: true }, { text: ['ok'] }], { replyTimeoutMs: 150 })
  const t0 = Date.now()
  const slow = await post(t.url, ask('คำถามที่ช้า'))
  check('a reply that takes too long ends with a polite error', slow.events.length === 1 && slow.events[0].code === 'unavailable' && /นานเกินไป/.test(slow.events[0].message) && Date.now() - t0 < 2500, slow.events)
  check('the timeout cancels the model request and frees the slot', (await until(() => t.ollama.closed.includes(0))) && t.app.queue.active === 0 && t.logs.some((l) => l.at === 'timeout'))
  check('logs never contain the visitor\'s words', !JSON.stringify(t.logs).includes('คำถาม') && !JSON.stringify(s.logs).includes('คำถาม'))
  await t.stop()
}

console.log(`\n== chat-local: ${pass} passed, ${fail} failed`)
if (failures.length) {
  console.log('Failures:\n  ' + failures.join('\n  '))
  process.exitCode = 1
}
