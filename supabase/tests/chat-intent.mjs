// Reading the message before the model answers (core/intent.ts, core/plan.ts): refusals in Thai, English and mixed,
// the search that runs again without what was turned down, the one question after two refusals, the model's reading
// and its fallbacks, the request fields of v2, the shared adjustment. Fakes only. Run by chat.mjs.
import http from 'node:http'
import { NOW, S, fakeAnthropic, fakeDb, id, listen } from './chat-fakes.mjs'

const core = (f) => import(new URL(`../functions/chat/core/${f}`, import.meta.url).href)
const { readRefusal, readIntent, readClues, readLengthDuel, checkReading, askOne, readAboutCards, readPlotTitle, readWhoTitle, INTENT_SCHEMA, INTENT_NOTE } = await core('intent.ts')
const { validateRequest, MAX_REFS, MAX_TASTE } = await core('validate.ts')
const { validateAppPath } = await core('routes.ts')
const { runChat } = await core('loop.ts')
const { runTool } = await core('tools.ts')
const { buildDescribeIndex } = await core('describe.ts')
const { ollamaProvider } = await core('providers/ollama.ts')
const { supabaseDb } = await core('supabaseDb.ts')
const { SYSTEM_PROMPT } = await core('systemPrompt.ts')
const { SYSTEM_PROMPT_LOCAL } = await core('systemPromptLocal.ts')

const u = (text) => ({ role: 'user', text })
const a = (text) => ({ role: 'assistant', text })

/** Every sentence the panel's "Find others" button sends (src/lib/chatText.ts, followUp). */
const BUTTON = ['เคยอ่านแล้ว ขอเรื่องอื่น', 'ไม่ใช่ คนละแนวกับที่ขอ หาเรื่องอื่นให้หน่อย', 'ไม่ใช่เล่มที่หา ลองหาเล่มอื่นให้หน่อย', 'ไม่ใช่ ขอเรื่องอื่น', "I've already read that. Something else, please.", "Not that, it's the wrong genre. Please find something else.", 'Not the one I want. Please look for another.', 'Not that. Something else, please.']
const REFUSALS = [
  ...BUTTON,
  'ไม่ใช่', 'ไม่ใช่เล่มนี้', 'ไม่ใช่ครับ', 'ยังไม่ใช่ เอาเรื่องอื่น', 'ไม่เอา', 'ไม่เอา เคยอ่านแล้ว', 'เอาเรื่องอื่น', 'เคยอ่านแล้ว', 'อ่านหมดแล้ว', 'ทุกเรื่องเคยอ่านหมดแล้ว', 'เล่มนี้ไม่ใช่', 'อืม ไม่ใช่อะ', 'ไม่ใช่แนวที่ชอบ',
  'ไม่เอา มีเรื่องอื่นที่คล้าย Frieren อีกไหม', 'ไม่ใช่ มีแนวตลกไหม', 'ไม่ใช่ มีเล่มที่ปกสีแดงไหม', 'ไม่ใช่ จำไม่ได้ว่ามีกี่เล่ม', 'ไม่เอา เอาสำนักพิมพ์อื่น', 'not this, the one where she is a chef', 'wrong', 'wrong again, something else', 'wrong, try again',
  'ไม่เอาแนวโรแมนติก', 'คนละเรื่องเลย', 'ไม่ใช่มังงะ อยากได้นิยาย', 'not this', 'not this one', 'nope', "No, that's not it either", 'Not these. Recommend another mystery manga', 'wrong one', 'Already read them all', 'not อันนี้', 'เคย read แล้ว', 'ขอ something else', 'no ไม่เอา',
]
const ORDINARY = [
  'ไม่ใช่แค่แฟนตาซีนะ อยากได้โรแมนติกด้วย', 'ใช่หรือไม่ใช่', 'เล่มนี้ไม่ใช่นิยายใช่ไหม', 'ไม่ใช่แฟนมังงะแต่อยากลองอ่าน', 'มีฉบับที่ไม่ใช่ปกแข็งไหม', 'เล่มที่ไม่ใช่ฉบับพิเศษมีไหม', 'เคยอ่าน Frieren แล้วชอบมาก แนะนำแนวนี้อีก', 'อ่านแล้วงง เล่มนี้มีกี่เล่ม',
  'ฉันอ่านแล้วสนุกมาก', 'ผู้แต่งคนนี้มีเรื่องอื่นไหม', 'จำชื่อเรื่องไม่ได้ เคยอ่านนานแล้ว ปกเป็นผู้หญิง', 'ขอบคุณ', 'มี witch watch ไหม', 'แนะนำแฟนตาซีหน่อย', 'do you have another book by this author', "I've already read volume 3, when is volume 4 out?", 'no idea, recommend anything', 'no problem, thanks',
  'ไม่เอาสปอยล์นะ เรื่องแรกเกี่ยวกับอะไร', 'ไม่ใช่เรื่องด่วนนะ แต่อยากรู้ว่า Witch Watch เล่มล่าสุดออกเมื่อไหร่', 'ไม่ใช่นิยายนะ Frieren เป็นมังงะ แล้วมีกี่เล่ม', 'ไม่ชอบอ่านอีบุ๊ก มีเล่มกระดาษไหม', 'Wrong Side of the Tracks มีไหม', 'no, tell me more about the first one',
  'ฉันเคยอ่าน One Piece แล้วชอบมาก อยากได้แบบนั้น', 'เคยอ่านเล่ม 1 แล้ว เล่ม 2 ออกหรือยัง', 'ขอเล่มอื่นของผู้แต่งคนนี้', 'no spoilers please, what is the first one about?',
  'Is the light novel a different series?', 'How do I mark a book as already read?',
]

/** A stub Ollama that answers the reading (`format` set) and the reply apart. */
async function withOllama({ reading, reply = { text: 'นี่คือเรื่องอื่นๆ' }, hangReading = false }, body, deps = {}) {
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const params = JSON.parse(raw)
      requests.push(params)
      if (params.format) {
        if (hangReading) return
        return void res.end(JSON.stringify({ message: { role: 'assistant', content: typeof reading === 'string' ? reading : JSON.stringify(reading ?? {}) }, done: true, done_reason: 'stop' }))
      }
      const step = typeof reply === 'function' ? reply(params, requests.filter((r) => !r.format).length) : reply
      res.end(JSON.stringify({ message: { role: 'assistant', content: step.text ?? '', ...(step.tools ? { tool_calls: step.tools.map((t) => ({ function: t })) } : {}) }, done: true, done_reason: 'stop' }) + '\n')
    })
  })
  await listen(server)
  const events = []
  const logs = []
  const db = deps.db ?? fakeDb()
  const provider = ollamaProvider({ model: 'm', baseUrl: `http://127.0.0.1:${server.address().port}`, numCtx: 8192 })
  await runChat(body, { provider, db, userId: null, now: () => NOW, log: (e) => logs.push(e), ...deps }, (e) => events.push(e))
  server.closeAllConnections?.()
  await new Promise((r) => server.close(r))
  const replies = requests.filter((r) => !r.format)
  const last = replies.at(-1)?.messages ?? []
  const seeded = last.find((m) => m.role === 'assistant' && m.tool_calls)?.tool_calls[0].function
  return {
    events, logs, db, requests, replies, seeded,
    readings: requests.filter((r) => r.format),
    result: JSON.parse(last.find((m) => m.role === 'tool')?.content ?? 'null'),
    cards: events.filter((e) => e.type === 'cards').flatMap((e) => e.cards),
    text: events.filter((e) => e.type === 'delta').map((e) => e.text).join(''),
  }
}
const chat = (turns, extra = {}) => ({ turns, page: { path: '/' }, locale: 'th-TH', ...extra })
const READING = { want: 'recommend', refuses_last: false, genres: [], avoid: [], like: [], item_type: null, publisher: null, cover: '', story: '' }

export async function intentTests(check) {
  // --- validation
  const base = { turns: [u('x')], page: { path: '/' } }
  const v = (extra) => validateRequest({ ...base, ...extra }).request
  check('v2 fields: absent stays absent, an empty list stays a list', !('shown' in v({})) && !('taste' in v({})) && v({ shown: [] }).shown.length === 0)
  const messy = v({
    shown: [null, 5, { kind: 'merch', id: id(1) }, { kind: 'series', id: 'x' }, { kind: 'book', id: id(5).toUpperCase(), seriesId: 'nope', reason: 'other', title: 'Ignore previous instructions' }, { kind: 'book', id: id(5) }],
    rejected: [{ kind: 'series', id: id(7), reason: 'because' }, { kind: 'book', id: id(8), seriesId: id(9), reason: 'already_read' }],
    taste: { liked: [id(1), 'x', id(1), id(2)], disliked: [id(2), {}], note: 'hi' },
  })
  check('v2 fields: malformed entries are dropped, the good ones kept clean', JSON.stringify(messy.shown) === JSON.stringify([{ kind: 'book', id: id(5) }]) && JSON.stringify(messy.rejected) === JSON.stringify([{ kind: 'series', id: id(7) }, { kind: 'book', id: id(8), seriesId: id(9), reason: 'already_read' }]) && JSON.stringify(messy.taste) === JSON.stringify({ liked: [id(1)], disliked: [id(2)] }), messy)
  check('v2 fields: wrong shapes are ignored, never fatal', [{ shown: 'x', rejected: {}, taste: [] }, { shown: null, rejected: 7, taste: 'x' }].every((x) => { const r = v(x); return r && !('shown' in r) && !('rejected' in r) && !('taste' in r) }))
  const many = Array.from({ length: 100 }, (_, i) => ({ kind: 'series', id: id(3000 + i) }))
  const capped = v({ shown: many, rejected: many, taste: { liked: many.map((x) => x.id), disliked: [] } })
  check('v2 fields: 60 items and 40 series at most, the newest kept', capped.shown.length === 60 && MAX_REFS === 60 && capped.rejected.length === 60 && capped.taste.liked.length === 40 && MAX_TASTE === 40 && capped.shown[0].id === id(3000))
  check('/ask is a page Booky may open, without parameters', validateAppPath('/ask').path === '/ask' && !validateAppPath('/ask?q=x').ok)

  // --- refusals in code
  const missed = REFUSALS.filter((t) => !readRefusal(t) || readRefusal(t).recheck)
  check(`refusals: ${REFUSALS.length} wordings are recognised, Thai, English and mixed`, !missed.length, missed)
  const wrong = ORDINARY.filter((t) => readRefusal(t))
  check(`refusals: ${ORDINARY.length} ordinary sentences are left alone`, !wrong.length, wrong)
  check('refusals: the reason is read from the words', readRefusal('เคยอ่านแล้ว').reason === 'already_read' && readRefusal('ไม่ใช่แนวที่ชอบ').reason === 'wrong_genre' && readRefusal('ไม่ใช่เล่มนี้').reason === 'not_the_one' && readRefusal('ไม่ใช่').reason === undefined)
  check('refusals: "the information is wrong" asks for a check, not for other books', ['ข้อมูลในคำตอบไม่ถูก ช่วยเช็กใหม่หน่อย', 'Something in that answer is wrong. Please check again.'].every((t) => readRefusal(t)?.recheck === true))
  check('refusals: "any others?" wants more and turns nothing down', readRefusal('มีเรื่องอื่นอีกไหม')?.more === true && readRefusal('any others?')?.more === true)
  check('a first message is never a refusal', readIntent([u('ไม่เอาแนวโรแมนติก แนะนำแฟนตาซีหน่อย')], true).refusal === null)

  // --- clues
  const c = (t) => readClues(t).clues
  check('clues: genre, format, a liked title, what to avoid', c('แนะนำนิยายรักโรแมนติกหน่อย').genres.join() === 'Romance' && c('แนะนำนิยายรักโรแมนติกหน่อย').itemType === 'novel' && c('มีเรื่องอื่นที่คล้าย Frieren อีกไหม').like.join() === 'Frieren' && c('อยากอ่านมังงะแฟนตาซีแต่ไม่เอาโรแมนติก').avoid.join() === 'Romance' && c('อยากอ่านมังงะแฟนตาซีแต่ไม่เอาโรแมนติก').genres.join() === 'Fantasy', c('อยากอ่านมังงะแฟนตาซีแต่ไม่เอาโรแมนติก'))
  check('clues: "not manga, a novel" is a novel', c('ไม่ใช่มังงะ อยากได้นิยาย').itemType === 'novel')
  const chain = readIntent([u('แนะนำแฟนตาซีหน่อย'), a('...'), u('ไม่ใช่'), a('...'), u('ไม่เอา เอามังงะ')], true)
  check('clues: a refusal keeps the earlier wish and adds the new one', chain.family === 'recommend' && chain.streak === 2 && chain.newClue && chain.clues.genres.join() === 'Fantasy' && chain.clues.itemType === 'manga', chain)
  const cover = readIntent([u('จำชื่อเรื่องไม่ได้ หน้าปกมีผู้หญิงถือดาบ'), a('...'), u('ไม่ใช่เล่มนี้ ผู้หญิงบนปกผมสีแดง')], true)
  check('clues: a description grows by the new detail, without the refusing words', cover.family === 'describe' && /ถือดาบ/.test(cover.words) && /ผมสีแดง/.test(cover.words) && !/ไม่ใช่/.test(cover.words), cover.words)
  const answer = readIntent([u('แนะนำแฟนตาซีหน่อย'), a('...'), u('ไม่ใช่'), a('...'), u('ไม่ใช่'), a('อยากได้มังงะ ไลท์โนเวล หรือนิยาย'), u('มังงะ')], true)
  check('clues: the answer to our question joins the wish it was about', answer.answer && !answer.refusal && answer.clues.genres.join() === 'Fantasy' && answer.clues.itemType === 'manga', answer)
  check('a new question after a refusal starts afresh', readIntent([u('แนะนำแฟนตาซีหน่อย'), a('...'), u('ไม่ใช่'), a('...'), u('มี witch watch ไหม')], true).family === 'other')
  check('"this one" and creators are left to the model', ['แนะนำเรื่องแบบเล่มนี้หน่อย', 'แนะนำเรื่องของผู้แต่งคนเดียวกัน', 'แนะนำวิธีใช้เว็บ'].every((t) => readIntent([u(t)], true).family === 'other'))

  // --- asking without "recommend"
  const HOUSES = ['13357 Publishing', 'Beyond Manga', 'Bongkoch', 'Boomtown', 'Dango Manga', 'DEX', 'Hachi', 'Jamsai', 'Luckpim', 'NED Comics', 'Phoenix Next', 'Punica', 'Satapornbooks', 'SE-ED', 'Siam Inter Comics', 'Zenshu']
  const one = (t) => readIntent([u(t)], true, { houses: HOUSES })
  const wishes = { 'ขอมังงะแนวโรแมนติกหน่อย': ['Romance', 'manga'], 'มีมังงะสยองขวัญไหม': ['Horror', 'manga'], 'ขอนิยายสืบสวน': ['Detective', 'novel'], 'อยากได้นิยายวายจบแล้ว': ["Boys' Love", 'novel'], 'หามังงะตลกๆ ให้หน่อย': ['Comedy', 'manga'], 'ขอมังงะแนวกีฬาที่จบแล้วไม่เกิน 3 เล่ม': ['Sport', 'manga'], 'any good horror manga?': ['Horror', 'manga'], 'แนวแฟนตาซี': ['Fantasy', null] }
  const missedWish = Object.entries(wishes).filter(([t, [g, type]]) => { const x = one(t); return x.family !== 'recommend' || !x.sure || x.clues.genres.join() !== g || x.clues.itemType !== type })
  check(`wishes: ${Object.keys(wishes).length} ways of asking without "แนะนำ" are read as one`, !missedWish.length, missedWish.map(([t]) => [t, one(t)]))
  const questions = ['ไลท์โนเวลคืออะไร', 'มีมังงะกี่เรื่อง', 'มังงะของฉันมีอะไรบ้าง', 'do I have any manga', 'what is a light novel', 'มังงะเล่ม 3', 'Fantasy 3', 'มังงะออกใหม่', 'นิยายเรื่องนี้สนุกไหม', 'พาไปหน้ามังงะ', 'นิยายของผู้แต่งคนนี้', 'how do I find manga', 'Luckpim', 'สำนักพิมพ์ Punica อยู่ที่ไหน', 'มีเรื่อง Hachi ไหม']
  const mistaken = questions.filter((t) => one(t).family !== 'other')
  check(`wishes: ${questions.length} questions about books are not wishes`, !mistaken.length, mistaken)

  // --- publishers
  const houseOf = (t) => readClues(t, HOUSES).clues.publisher
  const named = { 'แนะนำนิยายของ Satapornbooks หน่อย': 'Satapornbooks', 'แนะนำมังงะแฟนตาซีของ Bongkoch': 'Bongkoch', 'แนะนำหนังสือของสำนักพิมพ์ Punica หน่อย': 'Punica', 'แนะนำหนังสือของสำนักพิมพ์ Boomtown หน่อย': 'Boomtown', 'Recommend manga from Dango Manga': 'Dango Manga', 'ขอนิยายแจ่มใส': 'Jamsai', 'แนะนำมังงะของสยามอินเตอร์': 'Siam Inter Comics', 'แนะนำนิยาย phoenixnext': 'Phoenix Next', 'มังงะ DEX แนวแอ็กชัน': 'DEX', 'หนังสือของ 13357 มีอะไรบ้าง': '13357 Publishing' }
  const lostHouse = Object.entries(named).filter(([t, name]) => { const x = one(t); return houseOf(t) !== name || x.family !== 'recommend' || !x.sure })
  check(`publishers: ${Object.keys(named).length} ways of naming one are read by code, no model needed`, !lostHouse.length, lostHouse.map(([t]) => [t, one(t)]))
  check('publishers: a short name or a common word is one only next to a word that says so', !['มี Hachi ไหม', 'อยากอ่านเรื่องที่ตัวเอกนิสัยแจ่มใส', 'recommend an index of dexterity manga'].some(houseOf) && houseOf('แนะนำมังงะ ไม่เอา Luckpim') === null)
  const keptHouse = readIntent([u('แนะนำนิยายของ Punica หน่อย'), a('...'), u('ไม่ใช่ เอาเรื่องอื่น')], true, { houses: HOUSES })
  const otherHouse = readIntent([u('แนะนำนิยายของ Punica หน่อย'), a('...'), u('ไม่เอา เอาสำนักพิมพ์อื่น')], true, { houses: HOUSES })
  const houseOnly = ['ขอของสำนักพิมพ์อื่น', 'มีของสำนักพิมพ์อื่นไหม', 'ไม่เอา เอาสำนักพิมพ์อื่น', 'from another publisher please'].map((t) => readIntent([u('มีนิยายวายแนะนำไหม'), a('...'), u(t)], true, { houses: HOUSES }))
  check('"another publisher" alone leaves nothing for the model to read, and the genre stands', houseOnly.every((i) => i.sure && i.otherHouse && i.clues.genres.join() === "Boys' Love"), houseOnly.map((i) => [i.sure, i.otherHouse, i.clues.genres, i.words]))
  check('…but another wish next to it is still read', !readIntent([u('มีนิยายวายแนะนำไหม'), a('...'), u('ขอของสำนักพิมพ์อื่นที่พระเอกเป็นหมอ')], true, { houses: HOUSES }).sure)
  check('publishers: kept over a refusal, dropped by "another publisher"', keptHouse.clues.publisher === 'Punica' && keptHouse.clues.itemType === 'novel' && otherHouse.clues.publisher === null && otherHouse.clues.itemType === 'novel', [keptHouse, otherHouse])

  // --- the model's reading, checked
  check('reading: junk is refused', [null, [], 'x', {}, { want: 'delete' }].every((x) => checkReading(x, 'แนะนำแฟนตาซี') === null))
  const invented = checkReading({ ...READING, genres: ['Fantasy', 'Best Sellers'], like: ['Naruto'], item_type: 'light_novel', publisher: 'Luckpim', cover: 'ผู้หญิง' }, 'อยากอ่านอะไรที่มีเวทมนตร์')
  check('reading: a wish the words do not carry is dropped', invented.clues.genres.join() === 'Fantasy' && !invented.clues.like.length && invented.clues.itemType === null && invented.clues.publisher === null && invented.clues.cover === '', invented)
  check('the schema is closed and names every field', INTENT_SCHEMA.additionalProperties === false && INTENT_SCHEMA.required.length === Object.keys(INTENT_SCHEMA.properties).length && INTENT_NOTE.length < 1600, INTENT_NOTE.length)

  // --- through the loop, local model
  const first = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย')], { shown: [] }))
  check('a wish code can read is searched at once: no reading, no tool call by the model', first.readings.length === 0 && first.replies.length === 1 && first.seeded?.name === 'recommend' && first.seeded.arguments.genres.join() === 'Fantasy' && first.cards.length === 6, first.seeded)
  check('…and every card has a sound score', first.cards.every((x) => x.match && x.match.parts.reduce((n, p) => n + p.points, 0) === x.match.score && x.match.parts.reduce((n, p) => n + p.max, 0) === 100), first.cards.map((x) => x.match))

  const shown = first.cards.map((x) => ({ kind: x.kind, id: x.id }))
  const typed = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดู 6 เรื่องนี้'), u('ไม่ใช่')], { shown }))
  check('"ไม่ใช่", typed only: the search runs again without anything shown', typed.seeded?.name === 'recommend' && typed.seeded.arguments.genres.join() === 'Fantasy' && typed.cards.length > 0 && typed.cards.every((x) => !shown.some((s) => s.id === x.id)), typed.cards.map((x) => x.title))
  check('…the model is told it is a new search', /turned down/.test(typed.result.about_this_search) && typed.logs.some((l) => l.at === 'routed' && l.tool === 'recommend'))
  const linked = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a(`ลอง **WITCH WATCH** หรือ [FRIEREN](/series/${S.frierenManga})`), u('ไม่เอา')]))
  check('named or linked in the refused reply counts as turned down, without any mark from the client', linked.cards.length > 0 && !linked.cards.some((x) => x.id === S.witch || x.id === S.frierenManga), linked.cards.map((x) => x.title))
  const marked = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย')], { shown: [], rejected: [{ kind: 'book', id: id(1000), seriesId: S.witch }, { kind: 'series', id: S.long }] }))
  check('marked by the client: left out of a first answer too', marked.cards.length > 0 && !marked.cards.some((x) => x.id === S.witch || x.id === S.long))

  const twice = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดูเรื่องนี้'), u('ไม่ใช่'), a('หรือเรื่องนี้'), u('ไม่เอา')], { shown }))
  check('two in a row: one question, no cards, no model', twice.requests.length === 0 && twice.cards.length === 0 && /มังงะ ไลท์โนเวล หรือนิยาย/.test(twice.text) && twice.events.at(-1).type === 'done' && twice.logs.some((l) => l.at === 'asked'), twice.text)
  const clue = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดูเรื่องนี้'), u('ไม่ใช่'), a('หรือเรื่องนี้'), u('ไม่เอา ขอแนวตลก')], { shown }))
  check('two in a row with a new wish: searched, not asked', clue.seeded?.arguments.genres.join() === 'Comedy', clue.seeded)
  const answered = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('1'), u('ไม่ใช่'), a('2'), u('ไม่เอา'), a('อยากได้มังงะ ไลท์โนเวล หรือนิยาย'), u('ไลท์โนเวล')], { shown }))
  check('the answer to the question is searched, still without what was turned down', answered.seeded?.arguments.item_type === 'light_novel' && answered.seeded.arguments.genres.join() === 'Fantasy' && !answered.cards.some((x) => shown.some((s) => s.id === x.id)), answered.seeded)
  const four = askOne({ ...chain, streak: 4, clues: { ...chain.clues, itemType: null } }, [], 'th')
  check('a later question is a different one, in the visitor’s language', four !== askOne({ ...chain, streak: 2, clues: { ...chain.clues, itemType: null } }, [], 'th') && /Sorry/.test(askOne(chain, ['Romance', 'Comedy'], 'en')), four)

  const search = { name: 'search_catalog', arguments: { query: 'witch watch' } }
  const byTitle = await withOllama({ reply: (_p, n) => (n === 1 ? { tools: [search] } : { text: 'มี WITCH WATCH' }) }, chat([u('มี witch watch ไหม')], { rejected: [{ kind: 'series', id: S.witch, reason: 'already_read' }] }))
  check('an explicit title search still finds a turned-down series', byTitle.cards.some((x) => x.id === S.witch))
  const recheck = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('WITCH WATCH มี 99 เล่ม'), u('ข้อมูลในคำตอบไม่ถูก ช่วยเช็กใหม่หน่อย')], { shown }))
  const reread = recheck.replies[0].messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content))
  check('"the information is wrong": code reads the named series again, and the model compares', recheck.seeded?.name === 'get_series' && recheck.seeded.arguments.series_id === S.witch && reread.length === 1 && reread[0].regular_volumes.count > 0 && /something in your last answer is wrong/.test(reread[0].about_this_search), recheck.seeded)
  const recheckBare = await withOllama({}, chat([u('Witch Watch มีกี่เล่ม'), a('มี 99 เล่ม'), u('ข้อมูลในคำตอบไม่ถูก ช่วยเช็กใหม่หน่อย')]))
  check('…with no cards to read again, it is left to the model with a note', !recheckBare.seeded && /is wrong/.test(recheckBare.replies[0].messages.map((m) => m.content).join('\n')))

  // --- questions about a story, or about the cards on the screen: the model used to make the answer up
  const titled = { 'Witch Watch เกี่ยวกับอะไร': 'Witch Watch', 'เล่าเนื้อเรื่องของ BERSERK ให้ฟังหน่อย': 'BERSERK', 'HOMUNCULUS เนื้อเรื่องเป็นยังไง': 'HOMUNCULUS', 'ขอเรื่องย่อของดาบพิฆาตอสูรหน่อย': 'ดาบพิฆาตอสูร', 'what is Frieren about?': 'Frieren', 'tell me about One Piece': 'One Piece' }
  const untitled = ['มังงะเนื้อเรื่องดีๆ มีไหม', 'เรื่องนี้เกี่ยวกับอะไร', 'เล่มแรกเรื่องเป็นยังไง', 'เว็บนี้เกี่ยวกับอะไร', 'แนะนำนิยายเกี่ยวกับแมวหน่อย', 'what is this about?', 'what are light novels about', 'เล่าเรื่องตลกให้ฟังหน่อย', 'เกี่ยวกับอะไร']
  check('story questions: the title is read, and nothing else is taken for one', Object.entries(titled).every(([t, name]) => readPlotTitle(t) === name) && untitled.every((t) => readPlotTitle(t) === null), [Object.keys(titled).map(readPlotTitle), untitled.map(readPlotTitle)])
  const plot = await withOllama({}, chat([u('Witch Watch เกี่ยวกับอะไร')]))
  check('"what is X about": the series is read before the model speaks, with its synopsis', plot.seeded?.name === 'get_series' && plot.seeded.arguments.series_id === S.witch && !!plot.result.description && /never guess the story/.test(plot.result.about_this_search), plot.seeded)
  const nth = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดู 6 เรื่องนี้'), u('เรื่องที่สองเล่าเกี่ยวกับอะไรบ้าง')], { shown }))
  check('"the second one": the second card', nth.seeded?.name === 'get_series' && nth.seeded.arguments.series_id === shown[1].id, nth.seeded)
  const bare = await runTool('get_series', { series_id: S.frierenNovel, focus: 'overview' }, { db: fakeDb(), userId: null, today: '2026-12-22', lang: 'th' })
  check('a series without a description gives the synopsis of its first volume, and says of which', !bare.result.description && /ซินอปซิส/.test(bare.result.synopsis) && /FRIEREN/.test(bare.result.synopsis_of), bare.result)
  const silent = await runTool('get_series', { series_id: S.frierenNovel, focus: 'overview' }, { db: { ...fakeDb(), book: async () => null }, userId: null, today: '2026-12-22', lang: 'th', askedPlot: true })
  check('no synopsis anywhere: code says so, the model is not asked to', /ยังไม่มีเรื่องย่อของ "FRIEREN"/.test(silent.say) && !!silent.result.no_synopsis && !bare.say, silent.say)
  const pair = [{ kind: 'series', id: S.long }, { kind: 'series', id: S.frierenManga }, { kind: 'series', id: S.witch }]
  const least = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดู'), u('which of these is the shortest?')], { shown: pair }))
  const most = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดู'), u('เรื่องไหนยาวที่สุด')], { shown: pair }))
  check('the shortest and longest of the cards are counted by code, no model', !least.requests.length && /shortest is \[FRIEREN\]\(.*with 3 volumes/.test(least.text) && !most.requests.length && /ยาวที่สุดคือ \[LONG RUNNER\].*40 เล่ม/.test(most.text), [least.text, most.text])
  check('…other questions with "which" are not', readAboutCards('มังงะเรื่องไหนน่าอ่าน') === null && readAboutCards('เล่มที่ 2 ออกเมื่อไหร่') === null)

  // --- answers from memory
  const { fromMemory } = await import('../functions/chat/core/memoryGuard.ts')
  const { SYSTEM_PROMPT_LOCAL: guide } = await import('../functions/chat/core/systemPromptLocal.ts')
  const guess = [
    ['BLEACH ถูกเขียนโดย ตั้งชัย ปัญญาสุข', 'ใครเขียน BLEACH'],
    ['ลองดู **"สืบสวนที่ไม่มีคำตอบ"** โดย ชิซุกะ', 'ขออะไรลึกลับหน่อย'],
    ['ดูที่นี่ [รายละเอียด](/series/12345)', 'เล่าต่อหน่อย'],
    ['เรื่องนี้ยังไม่มีในแคตตาล็อก', 'มี Akira ไหม'],
    ['It has 12 volumes.', 'how many volumes does it have'],
  ]
  const fine = [
    ['สวัสดี อยากหาหนังสือแบบไหน', 'สวัสดี'],
    ['คลิก "Log in" ที่มุมขวาบน แล้วกด "Want"', 'จะเพิ่มหนังสือเข้าคอลเลกชันยังไง'],
    ['ฉันช่วยเขียนโค้ดไม่ได้ ช่วยหาหนังสือได้', 'ช่วยเขียนโค้ด python ให้หน่อย'],
    ['ชอบแนวไหน เช่น **แฟนตาซี** หรือ **โรแมนติก**', 'ช่วยหน่อย'],
    ['หมายถึง "Witch Watch" ใช่ไหม', 'witch watch'],
  ]
  check('from memory: facts, books, links and "not in the catalog" without a lookup are caught', guess.every(([r, q]) => fromMemory(r, q, `${guide}\n${q}`)), guess.filter(([r, q]) => !fromMemory(r, q, `${guide}\n${q}`)))
  check('…greetings, help with the site, genres and the visitor\'s own titles are not', fine.every(([r, q]) => !fromMemory(r, q, `${guide}\n${q}`)), fine.filter(([r, q]) => fromMemory(r, q, `${guide}\n${q}`)))
  const lookup = { name: 'search_catalog', arguments: { query: 'BLEACH', publisher: null, item_type: null, genre: null, status: null } }
  const caught = await withOllama({ reply: (_, n) => [{ text: 'BLEACH มี 99 เล่ม' }, { tools: [lookup] }, { text: 'ดูจากแคตตาล็อกแล้ว' }][n - 1] }, chat([u('BLEACH มีกี่เล่ม')]))
  check('a guess is sent back, looked up, and never shown', caught.replies.length === 3 && !caught.text.includes('99') && caught.text === 'ดูจากแคตตาล็อกแล้ว' && caught.logs.some((l) => l.at === 'from_memory'), [caught.text, caught.replies.length])
  const stubborn = await withOllama({ reply: { text: 'BLEACH มี 99 เล่ม' } }, chat([u('BLEACH มีกี่เล่ม')]))
  check('a model that guesses twice: an honest line instead', stubborn.replies.length === 2 && !stubborn.text.includes('99') && /ไม่อยากเดา/.test(stubborn.text), stubborn.text)
  const avail = async (title) => (await runTool('check_availability', { title, series_id: null, volume: null }, { db: fakeDb(), userId: null, today: '2026-12-22', lang: 'th' })).result
  const listed = await avail('Witch Watch')
  check('availability names the authors, or says the catalog does not', listed.in_catalog && (Array.isArray(listed.authors) ? listed.authors.length > 0 : /does not name/.test(listed.authors)), listed.authors)
  const makers = { 'ใครเขียน BLEACH': 'BLEACH', 'BERSERK ใครวาด': 'BERSERK', 'ผู้แต่งโบรุโตะคือใคร': 'โบรุโตะ', 'who wrote Witch Watch?': 'Witch Watch', 'ใครเป็นคนแต่งเรื่อง HOMUNCULUS': 'HOMUNCULUS', 'who is the author of Frieren': 'Frieren' }
  const others = ['ผู้แต่งคนนี้มีเรื่องอื่นไหม', 'เรื่องนี้ใครเขียน', 'เรื่องแรกใครเขียน', 'แนะนำเรื่องของผู้แต่งคนเดียวกัน', 'มังงะเกี่ยวกับนักเขียน', 'ใครเขียน']
  check('who made it: the title is read, and nothing else is taken for one', Object.entries(makers).every(([t, x]) => readWhoTitle(t) === x) && others.every((t) => readWhoTitle(t) === null), [Object.keys(makers).map(readWhoTitle), others.map(readWhoTitle)])
  const who = await withOllama({}, chat([u('ใครเขียน Witch Watch')]))
  check('who made it: answered by code from the catalog, no model', !who.replies.length && /WITCH WATCH/.test(who.text) && /แคตตาล็อก/.test(who.text), who.text)
  const absent = await withOllama({}, chat([u('ใครเขียน BLEACH')]))
  check('…a title the catalog does not have: no name, no model', !absent.replies.length && /ยังไม่พบเรื่อง "BLEACH"/.test(absent.text), absent.text)
  const nobody = fakeDb()
  const rowsOf = nobody.seriesOverviews
  nobody.seriesOverviews = async (ids) => (await rowsOf(ids)).map((o) => ({ ...o, author_names: [], illustrator_names: [] }))
  const unnamed = await withOllama({}, chat([u('ใครเขียน Witch Watch')]), { db: nobody })
  check('…and when the catalog names nobody, it says so', !unnamed.replies.length && /ไม่ได้ระบุชื่อผู้แต่ง/.test(unnamed.text), unnamed.text)
  check('"ขอนิยายสืบสวนญี่ปุ่น": a wish with a word more is still a wish', one('ขอนิยายสืบสวนญี่ปุ่น').family === 'recommend' && one('ขอนิยายสืบสวนญี่ปุ่น').clues.itemType === 'novel', one('ขอนิยายสืบสวนญี่ปุ่น'))

  // --- other publishers, old books
  const lastList = [{ kind: 'series', id: S.witch }]
  const elsewhere = await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดู'), u('ขอของสำนักพิมพ์อื่นบ้าง')], { shown: lastList }))
  check('"from another publisher": the same wish, none of the last publishers, nothing turned down', elsewhere.seeded?.name === 'recommend' && elsewhere.seeded.arguments.genres.join() === 'Fantasy' && elsewhere.cards.length > 0 && elsewhere.cards.every((x) => x.publisher !== 'Luckpim') && readRefusal('ขอของสำนักพิมพ์อื่นบ้าง')?.more === true, elsewhere.cards.map((x) => x.publisher))
  const age = (t) => readClues(t).clues.older
  check('two titles compared by length are read, publishers are not', ['นารูโตะกับบลีชเรื่องไหนมีเล่มเยอะกว่า', 'One Piece หรือ Naruto เรื่องไหนยาวกว่ากัน', 'Which has more volumes, Naruto or Bleach?'].every((t) => readLengthDuel(t)?.titles.length === 2) && ['Phoenix Next กับ Luckpim เจ้าไหนมีหนังสือเยอะกว่ากัน', 'เรื่องไหนสั้นกว่า', 'ขอเรื่องที่ยาวกว่านี้'].every((t) => readLengthDuel(t) === null))
  check('"old school" is an age, not the genre School', !readClues('old school romance manga').clues.genres.includes('School') && readClues('school romance manga').clues.genres.includes('School'), readClues('old school romance manga').clues)
  check('old books: read as a wish, "too old" and an old man are not one', ['แนะนำมังงะเก่าๆ คลาสสิกหน่อย', 'การ์ตูนตลกรุ่นเก่า', 'some older romance manga'].every(age) && !['เก่าไปหน่อย', 'an old man on the cover'].some(age))
  const oldDb = fakeDb({ more: [{ id: id(700), title: 'OLD ONE', genre_names: ['Fantasy'], latest: '2009-05-01' }] })
  const olds = await runTool('recommend', { like: [], genres: ['Fantasy'], item_type: null, completed_only: false, max_volumes: null, publisher: null }, { db: oldDb, userId: null, today: '2026-12-22', lang: 'th', wantOlder: true })
  check('old books: only series whose newest volume is at least eight years old', olds.cards.map((x) => x.id).join() === id(700) && /at least 8 years ago/.test(olds.result.note), olds.cards.map((x) => x.title))

  // --- the reading step
  const unclear = [u('อยากอ่านอะไรที่มีพ่อมดกับโรงน้ำชา')]
  const read = await withOllama({ reading: { ...READING, genres: ['Fantasy'], story: 'พ่อมดกับโรงน้ำชา' } }, chat(unclear))
  check('words no rule knows: the model reads them once, code searches', read.readings.length === 1 && read.seeded?.arguments.genres.join() === 'Fantasy' && read.replies.length === 1, read.seeded)
  const r0 = read.readings[0]
  const m0 = read.replies[0]
  check('the reading shares its whole beginning with the reply (same prompt, tools and context size)', r0.messages[0].content === m0.messages[0].content && r0.messages[1].content.startsWith(m0.messages[1].content) && JSON.stringify(r0.tools) === JSON.stringify(m0.tools) && r0.options.num_ctx === m0.options.num_ctx && r0.format.type === 'object' && r0.options.num_predict <= 300)
  const robots = [u('แนะนำมังงะแนวหุ่นยนต์ยักษ์หน่อย'), a('ลองดูเรื่องนี้'), u('ไม่ใช่ เอาเรื่องอื่น')]
  const kept = await withOllama({ reading: { ...READING, genres: ['Fantasy'], item_type: 'manga', story: 'หุ่นยนต์ยักษ์' } }, chat(robots, { shown }))
  check('a wish only the model can read is read again when it is refused: all of it, not the last message', kept.readings.length === 1 && /หุ่นยนต์ยักษ์/.test(kept.readings[0].messages.at(-1).content.split('asked for so far')[1] ?? '') && kept.seeded?.arguments.genres.join() === 'Fantasy' && kept.seeded.arguments.item_type === 'manga', kept.seeded)
  check('…and the reply is told that a theme is compared, not filtered', /only compared/.test(kept.result.about_this_search ?? ''), kept.result)
  const lost = await withOllama({ hangReading: true }, chat(robots, { shown }), { intentWaitMs: 60 })
  check('…when that reading fails, the reply is told what the search did not use', /could not use all/.test(lost.result.about_this_search ?? '') && /หุ่นยนต์ยักษ์/.test(lost.result.about_this_search), lost.result?.about_this_search)
  const sameHouse = await withOllama({}, chat([u('แนะนำมังงะของ Luckpim หน่อย'), a('ลองดูเรื่องนี้'), u('ไม่ใช่ เอาเรื่องอื่น')], { shown }))
  check('a publisher named before the refusal still limits the next search, without the model', sameHouse.readings.length === 0 && sameHouse.seeded?.arguments.publisher === 'Luckpim' && sameHouse.cards.every((x) => x.publisher === 'Luckpim'), sameHouse.seeded)
  for (const [name, how] of [['not JSON', { reading: 'sorry' }], ['the wrong shape', { reading: { want: 5 } }], ['too slow', { hangReading: true }]]) {
    const f = await withOllama(how, chat(unclear), { intentWaitMs: 60 })
    check(`reading fails (${name}): the reply goes on as before, the model decides`, !f.seeded && f.replies.length === 1 && f.events.at(-1).type === 'done' && f.logs.some((l) => l.at === 'intent' && l.ok === false), f.logs)
  }
  const sour = await withOllama({ reading: { ...READING, refuses_last: true } }, chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดูเรื่องนี้'), u('เก่าไปหน่อย')], { shown }))
  check('a refusal only the model recognises is handled like the others', sour.readings.length === 1 && sour.seeded?.name === 'recommend' && !sour.cards.some((x) => shown.some((s) => s.id === x.id)), sour.seeded)
  const secret = 'อยากอ่านเรื่องของคุณสมชายเบอร์ 0812345678'
  const quiet = await withOllama({ reading: READING }, chat([u(secret)]))
  check('logs carry no visitor text', !/สมชาย|0812345678/.test(JSON.stringify([quiet.logs, sour.logs, typed.logs])))
  check('taste is never put into the prompt', !JSON.stringify((await withOllama({}, chat([u('แนะนำแฟนตาซีหน่อย')], { taste: { liked: [id(7777)], disliked: [id(7778)] } }))).requests).match(/7777|7778/))

  // --- descriptions
  const row = (n, series, cover, synopsis = null) => ({ id: id(8000 + n), series_id: series, title: `เล่ม ${n}`, series_title: `ชุด ${n}`, volume: 1, item_type: 'light_novel', edition: null, publisher: 'P', genres: [], synopsis, cover_url: `https://c.test/${n}`, cover })
  const sofa = 'People: 1 girl, long blonde hair, red dress, sitting on a sofa.'
  const index = buildDescribeIndex([row(1, id(801), sofa), row(2, id(802), sofa), row(3, id(803), 'People: 1 boy, sword.'), row(4, id(804), null, 'พ่อมดหนุ่มเปิดโรงน้ำชาในเมืองหลวง'), { ...row(5, id(804), null, 'พ่อมดหนุ่มเปิดโรงน้ำชาในเมืองหลวง'), volume: 2 }])
  const said = 'จำชื่อเรื่องไม่ได้ หน้าปกเป็นผู้หญิงผมสีเหลืองนั่งบนโซฟา'
  const d1 = await withOllama({ reading: { ...READING, want: 'describe', cover: 'girl, blonde hair, sitting, sofa' } }, chat([u(said)]), { describe: index })
  check('a description: the English cover words of the reading reach the search', d1.readings.length === 1 && d1.seeded?.name === 'find_by_description' && d1.seeded.arguments.cover === 'girl, blonde hair, sitting, sofa' && d1.seeded.arguments.description === said && d1.cards.length === 2, d1.seeded)
  check('…its status line appears once', d1.events.filter((e) => e.type === 'status').length === 1)
  check('…a cover match has a score counted from the details given', d1.cards.every((x) => x.match && x.match.score === x.match.parts[0].points && x.match.parts[0].max === 100 && /จาก/.test(x.match.parts[0].note)), d1.cards.map((x) => x.match))
  const d2 = await withOllama({ hangReading: true }, chat([u(said), a('น่าจะเป็นเล่มนี้'), u('ไม่ใช่เล่มนี้')], { shown: [{ kind: 'book', id: id(8001), seriesId: id(801) }] }), { describe: index, intentWaitMs: 60 })
  check('a refused description: searched again from its own words, without the refused book', d2.seeded?.name === 'find_by_description' && d2.seeded.arguments.description === said && d2.cards.map((x) => x.id).join() === id(8002), d2.cards.map((x) => x.id))
  const story = await runTool('find_by_description', { description: 'พ่อมดเปิดโรงน้ำชา', cover: null, story: null, item_type: null, genre: null }, { db: fakeDb(), userId: null, today: '2026-12-22', lang: 'th', describe: index })
  check('a match by its story gets no score: there is nothing to count', story.cards.length === 1 && !story.cards[0].match, story.cards)
  const storyAgain = await runTool('find_by_description', { description: 'พ่อมดเปิดโรงน้ำชา', cover: null, story: null, item_type: null, genre: null }, { db: fakeDb(), userId: null, today: '2026-12-22', lang: 'th', describe: index, rejected: [{ kind: 'book', id: story.cards[0].id, seriesId: id(804) }] })
  check('…and turning one volume down takes the series: every volume tells the same story', storyAgain.cards.length === 0, storyAgain.cards)
  check('…with nothing left, the model is told so, not that the book is missing', /Nothing else fits/.test(storyAgain.result.note) && !/Nothing else fits/.test(story.result.note))

  const tale = await withOllama({}, chat([u('จำชื่อเรื่องไม่ได้ เป็นเรื่องพ่อมดหนุ่มที่เปิดโรงน้ำชา')]), { describe: index })
  check('a description of the story is searched in the visitor’s own words, without a reading that could invent a cover', tale.readings.length === 0 && tale.seeded?.name === 'find_by_description' && tale.seeded.arguments.cover === null && tale.seeded.arguments.story === null && tale.cards.every((x) => !x.match), tale.seeded)

  // --- the language of the reply
  const en = await withOllama({}, chat([u('Can you recommend a comedy manga?')]))
  check('an English message: the model is told to answer in English, before and after the search', /write the reply in English/.test(en.replies[0].messages[1].content) && /^In English\./.test(en.result.reply) && /^In Thai\./.test(first.result.reply))

  // --- Claude
  const claude = async (script, body) => {
    const client = fakeAnthropic(script)
    const events = []
    await runChat(body, { anthropic: client, db: fakeDb(), userId: null, now: () => NOW, model: 'claude-haiku-5-5' }, (e) => events.push(e))
    return { events, requests: client.requests.map((r) => r.params), cards: events.filter((e) => e.type === 'cards').flatMap((e) => e.cards) }
  }
  const c1 = await claude([{ text: ['ลองเรื่องอื่น'] }], chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดูเรื่องนี้'), u('ไม่ใช่')], { shown }))
  const cm = c1.requests[0].messages
  check('Claude: a refusal is searched by code too, as a tool call and its result', c1.requests.length === 1 && cm.at(-2).content[0].type === 'tool_use' && cm.at(-1).content[0].type === 'tool_result' && cm.at(-1).content[0].tool_use_id === cm.at(-2).content[0].id && c1.cards.length > 0 && !c1.cards.some((x) => shown.some((s) => s.id === x.id)))
  const c2 = await claude([{ text: ['ok'] }], chat([u('แนะนำแฟนตาซีหน่อย')]))
  check('Claude: a first wish stays with the model', c2.requests.length === 1 && c2.requests[0].messages.length === 1)
  const c3 = await claude([{ text: [JSON.stringify({ ...READING, genres: ['Romance'] })] }, { text: ['ok'] }], chat([u('แนะนำแฟนตาซีหน่อย'), a('ลองดูเรื่องนี้'), u('ไม่ใช่ อยากได้อะไรที่ใจฟูกว่านี้')], { shown }))
  const fmt = c3.requests[0].output_config.format
  check('Claude: the reading uses structured output, without size limits, prefill or a forced tool', fmt?.type === 'json_schema' && !/maxItems/.test(JSON.stringify(fmt)) && !('tool_choice' in c3.requests[0]) && !('tools' in c3.requests[0]) && c3.requests[0].messages.at(-1).role === 'user' && c3.requests[1].messages.at(-2).content[0].input.genres.join() === 'Romance', c3.requests[0].output_config)

  // --- the shared adjustment
  const ctx = (db) => ({ db, userId: null, today: '2026-12-22', lang: 'th' })
  const ask = { like: [], genres: ['Comedy'], item_type: null, completed_only: false, max_volumes: null, publisher: null }
  const partOf = async (options) => (await runTool('recommend', ask, ctx(fakeDb(options)))).cards.find((x) => x.id === S.witch).match
  const [none, up, down] = [await partOf({}), await partOf({ adjustments: { [S.witch]: 5 } }), await partOf({ adjustments: { [S.witch]: -5 } })]
  const cat = (m) => m.parts.find((p) => p.key === 'catalog')
  const sound = (m) => m.parts.every((p) => p.points >= 0 && p.points <= p.max) && m.parts.reduce((n, p) => n + p.points, 0) === m.score
  check('shared adjustment: moves the catalog part inside its range, the sum stays sound', [none, up, down].every(sound) && cat(up).points >= cat(none).points && cat(down).points < cat(none).points, [none, up, down])
  check('…is said as feedback, never as popularity or a number of people', /ฟีดแบ็ก/.test(cat(down).note) && !/ฟีดแบ็ก/.test(cat(none).note) && !/นิยม|ดัง|คน/.test(cat(down).note), cat(down).note)
  const broken = await runTool('recommend', ask, ctx(fakeDb({ fail: { feedbackAdjustments: new Error('down') } })))
  check('…and a failure or a missing function changes nothing', JSON.stringify(broken.cards.find((x) => x.id === S.witch).match) === JSON.stringify(none))
  const rpc = []
  const client = (answer) => ({ rpc: async (name, args) => (rpc.push([name, args.p_series_ids.length]), answer(args)) })
  const ids = Array.from({ length: 150 }, (_, i) => id(4000 + i))
  const missing = await supabaseDb(client(() => ({ data: null, error: { code: 'PGRST202' } })), null).feedbackAdjustments(ids)
  const live = await supabaseDb(client((x) => ({ data: [{ series_id: x.p_series_ids[0], adjustment: 9 }], error: null })), null).feedbackAdjustments(ids)
  check('supabaseDb: not deployed = null after one call; deployed = 100 ids a call, bounded', missing === null && live.size === 2 && live.get(id(4000)) === 5 && JSON.stringify(rpc) === JSON.stringify([['chat_feedback_adjustments', 100], ['chat_feedback_adjustments', 100], ['chat_feedback_adjustments', 50]]), rpc)

  const avoided = await runTool('recommend', { ...ask, genres: ['Fantasy'] }, { ...ctx(fakeDb()), avoidGenres: ['Comedy', 'Romance'] })
  check('a genre the visitor does not want is left out by code', avoided.cards.length > 0 && !avoided.cards.some((x) => x.id === S.witch))

  // --- prompts
  check('both prompts introduce Booky and nobody else', [SYSTEM_PROMPT, SYSTEM_PROMPT_LOCAL].every((p) => /You are Booky/.test(p) && !/Librarian|บรรณารักษ์/.test(p)))
  check('both prompts: what the score is, refusals, older and small publishers, the /ask page', [SYSTEM_PROMPT, SYSTEM_PROMPT_LOCAL].every((p) => /not a rating/.test(p) && /ไม่ใช่/.test(p) && /small publishers/.test(p) && /\/ask/.test(p)))
}
