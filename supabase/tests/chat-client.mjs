// The browser's side of the chat without a browser: src/lib/chatSession.ts and chatVotes.ts, bundled as Vite would,
// against a scripted server. What is turned down by typing and by pressing, what follows the visitor into another
// conversation, undo, and what comes back after a reload. Run by npm run test:chat.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let pass = 0
const failures = []
const check = (name, ok, evidence) => {
  if (ok) pass++
  else failures.push(name)
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok || evidence === undefined ? '' : ` :: ${JSON.stringify(evidence)?.slice(0, 300)}`}`)
}

// --- a browser, as far as these files look at it
const storage = () => {
  const m = new Map()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k) }
}
const timers = new Map()
let timer = 0
globalThis.window = { addEventListener() {}, setTimeout: (fn) => (timers.set(++timer, fn), timer), clearTimeout: (n) => timers.delete(n), matchMedia: () => ({ matches: false }) }
globalThis.localStorage = storage()
globalThis.window.localStorage = globalThis.localStorage
globalThis.sessionStorage = storage()
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
globalThis.cancelAnimationFrame = clearTimeout
/** The save that waits for a change of mind. */
const letSavesGo = () => [...timers].forEach(([n, fn]) => (timers.delete(n), fn()))

// --- the two ends of the wire
const requests = []
const feedback = []
let answer = () => []
globalThis.__api = {
  async streamChat(body, { onEvent }) {
    requests.push(JSON.parse(JSON.stringify(body)))
    for (const e of answer(body)) onEvent(e)
  },
  saveFeedback: async (f) => void feedback.push(['save', f.id]),
  deleteFeedback: async (x) => void feedback.push(['delete', x]),
}
const { output } = await build({
  configFile: false,
  logLevel: 'error',
  resolve: { alias: { '@': path.join(ROOT, 'src') } },
  plugins: [
    {
      name: 'wire',
      enforce: 'pre',
      // The alias has already turned "@/api/chat" into a path here.
      resolveId: (i) => /[\\/]api[\\/](chat|chatFeedback)$/.exec(i)?.[1].replace(/^/, '\0') ?? null,
      load: (i) => (i === '\0chat' ? 'export const mockOn = () => false; export const streamChat = (b, o) => globalThis.__api.streamChat(b, o)' : i === '\0chatFeedback' ? 'export const saveFeedback = (f) => globalThis.__api.saveFeedback(f); export const deleteFeedback = (x) => globalThis.__api.deleteFeedback(x)' : null),
    },
    { name: 'entry', resolveId: (i) => (i === 'entry' ? '\0entry' : null), load: (i) => (i === '\0entry' ? "export * from '@/lib/chatSession'; export * from '@/lib/chatVotes'" : null) },
  ],
  build: { write: false, minify: false, rolldownOptions: { input: 'entry', preserveEntrySignatures: 'strict', output: { format: 'esm' } } },
})
const code = output.find((o) => o.isEntry).code
let copies = 0
/** A page load: fresh modules over the same storage. */
const load = async () => {
  const m = await import(`data:text/javascript;base64,${Buffer.from(`${code}\n// ${++copies}`).toString('base64')}`)
  m.bindHistoryUser(null)
  return m
}

const env = { page: () => ({ path: '/' }), onAutoNavigate() {} }
const card = (n) => ({ kind: 'series', id: id(n), title: `S${n}`, path: `/series/${id(n)}` })
const reply = (...cards) => () => [{ type: 'cards', cards }, { type: 'delta', text: 'ok' }, { type: 'done' }]
const settle = () => new Promise((r) => setTimeout(r, 20))
let s = await load()
const say = async (text, next = reply(card(1), card(2), card(3))) => {
  answer = next
  s.send(text, env)
  await settle()
  return requests.at(-1)
}
const ids = (refs) => (refs ?? []).map((r) => Number(r.id.slice(-4)))
const lastReply = () => s.chat.get().msgs.at(-1)

console.log('== C1. Typed')
await say('แนะนำมังงะแฟนตาซีหน่อย')
for (const text of ['ฉันเคยอ่าน One Piece แล้วชอบมาก อยากได้แบบนั้น', 'เคยอ่านเล่ม 1 แล้ว เล่ม 2 ออกหรือยัง', 'ขอเล่มอื่นของผู้แต่งคนนี้', 'มีเรื่องอื่นอีกไหม', 'ข้อมูลในคำตอบไม่ถูก ช่วยเช็กใหม่หน่อย', 'ไม่เอาสปอยล์นะ เรื่องแรกเกี่ยวกับอะไร']) {
  const r = await say(text)
  check(`turns nothing down: ${text}`, !r.rejected, r.rejected)
}
let r = await say('เคยอ่านแล้ว ขอเรื่องอื่น', reply(card(4), card(5)))
check('a refusal turns the last cards down, with its reason', ids(r.rejected).join() === '1,2,3' && r.rejected.every((x) => x.reason === 'already_read'), r.rejected)
s.clearChat()
r = await say('แนะนำมังงะแฟนตาซีหน่อย')
check('…in that conversation only: it covers the whole reply and cannot be undone elsewhere', !r.rejected, r.rejected)

localStorage.setItem('bookshelf:recent-series:v1', JSON.stringify([id(8), 'junk', id(9)]))
r = await say('แนะนำอะไรก็ได้')
check('series opened on this device go with the question', r.taste?.viewed?.join() === [id(8), id(9)].join() && r.taste.liked.length === 0, r.taste)
localStorage.removeItem('bookshelf:recent-series:v1')
r = await say('แนะนำอะไรก็ได้')
check('…and are gone once the list is cleared', !r.taste, r.taste)
s.clearChat()
r = await say('แนะนำมังงะแฟนตาซีหน่อย')

console.log('== C2. Pressed')
s.vote(lastReply(), 'down', card(1))
s.explain(s.votes.get()[0], { reason: 'already_read' })
s.vote(lastReply(), 'down')
r = await say('อะไรก็ได้', reply(card(6)))
check('a card keeps its own reason when the whole reply is voted down later', ids(r.rejected).join() === '1,2,3' && r.rejected[0].reason === 'already_read' && !r.rejected[1].reason, r.rejected)
s.clearChat()
r = await say('แนะนำมังงะแฟนตาซีหน่อย')
check('a pressed "already read" follows into a new conversation, the rest does not', ids(r.rejected).join() === '1', r.rejected)

console.log('== C3. Undo and the server')
letSavesGo()
feedback.length = 0
s.vote(lastReply(), 'up')
let v = s.findVote(s.votes.get(), lastReply().id)
s.undoVote(v)
letSavesGo()
check('undone before it was sent: nothing goes out', feedback.length === 0 && !s.findVote(s.votes.get(), lastReply().id), feedback)
s.vote(lastReply(), 'down')
v = s.findVote(s.votes.get(), lastReply().id)
letSavesGo()
s.explain(v, { reason: 'wrong_genre' })
s.undoVote(v)
letSavesGo()
check('undone after it was sent, with a change still waiting: taken back, and the change is not sent', JSON.stringify(feedback) === JSON.stringify([['save', v.id], ['delete', v.id]]), feedback)
s.vote(lastReply(), 'down')
v = s.findVote(s.votes.get(), lastReply().id)
letSavesGo()
feedback.length = 0
s = await load()
s.undoVote(s.votes.get().find((x) => x.id === v.id))
check('undone after a reload: taken back too', JSON.stringify(feedback) === JSON.stringify([['delete', v.id]]), feedback)

console.log('== C4. A reload')
s.clearChat()
await say('error', () => [{ type: 'error', code: 'unavailable', message: 'x' }])
s = await load()
check('a question that failed comes back with an error to try again from', s.chat.get().msgs.length === 2 && !!lastReply().error, s.chat.get().msgs)
answer = reply(card(7))
s.retry(env)
await settle()
check('…and trying again answers it', lastReply().cards.length === 1 && !lastReply().error && requests.at(-1).turns.length === 1, lastReply())
globalThis.__api.streamChat = async (_b, { onEvent }) => (onEvent({ type: 'delta', text: 'half' }), new Promise(() => {}))
s.send('slow', env)
await settle()
s.stop()
check('stopping is announced', s.chat.get().announce === 'Stopped.')
s = await load()
check('a stopped reply is still marked as stopped', lastReply().text === 'half' && lastReply().stopped === true, lastReply())

console.log(`\n== chat-client: ${pass} passed, ${failures.length} failed`)
if (failures.length) console.log('Failures:\n  ' + failures.join('\n  '))
process.exit(failures.length ? 1 : 0)
