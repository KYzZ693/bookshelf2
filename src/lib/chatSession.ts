import { createStore } from './store'
import { mockOn, streamChat } from '@/api/chat'
import { deleteFeedback, saveFeedback } from '@/api/chatFeedback'
import type { ChatAction, ChatCard, ChatErrorCode, ChatFeedback, ChatPageContext, ChatRejectReason, ChatRequest, ChatTurn } from '@/types/chat'
// The server's own reading of "not this", so both sides turn down the same cards. Types only besides it.
import { readRefusal } from '../../supabase/functions/_shared/chat-refusal.ts'
import { followUp, thaiConversation } from './chatText'
import { bindVotesUser, dropVotes, findVote, putVote, refOf, refsOf, rejectedFor, tasteFrom, uniqueRefs, voteId, votes, type Vote } from './chatVotes'
import { readRecentSeries } from './recentViews'
import { historyKey, readConversations, readCurrent, titleOf, upsert, writeConversations, writeCurrent, type Conversation, type StoredMsg } from './chatHistory'

/**
 * The conversation with Booky: transcript, the reply that is streaming, the saved history and the votes on replies.
 * Loaded with the panel or the /ask page (lazy); both show this one conversation, so there is never a second stream.
 * The server gets the text turns, plus what was shown and turned down as ids; the cards themselves stay here.
 */
export interface ChatMsg {
  id: string
  role: 'user' | 'assistant'
  text: string
  cards: ChatCard[]
  actions: ChatAction[]
  error?: { code: ChatErrorCode; message: string }
  stopped?: boolean
}

export interface ChatState {
  msgs: ChatMsg[]
  streaming: boolean
  /** Label of the tool that is running ("กำลังค้นหา..."); cleared by the next delta. */
  status: string | null
  /** The last finished reply, for the screen-reader live region (set once per reply, not per token). */
  announce: string
  /** The open conversation's id in the history; null until the first message is sent. */
  convId: string | null
  /** This account's saved conversations, newest first (includes the open one). */
  convs: Conversation[]
}

export const MAX_TURNS = 20
export const MAX_CHARS = 800
const UNANSWERED = 'This question was not answered.'
const NETWORK_ERROR = "Couldn't reach Booky. Check your connection and try again."

export const chat = createStore<ChatState>({ msgs: [], streaming: false, status: null, announce: '', convId: null, convs: [] })

/** The unsent message. Here, not in a component, so it follows the visitor from the panel to the page. */
export const draft = createStore('')

// ---- history: the conversation in progress is saved from its first message (see chatHistory.ts) -----------------------
let user: string | null = null // the signed-in user id, or null for a guest
let bound = false
let lastSaved: ChatMsg[] | null = null

function toMsgs(c: Conversation): ChatMsg[] {
  const msgs: ChatMsg[] = c.msgs.map((m) => ({ ...m }))
  // A failed reply is not saved, only its question: say so again, with "Try again".
  if (msgs[msgs.length - 1]?.role === 'user') msgs.push({ ...newMsg('assistant'), error: { code: 'unavailable', message: UNANSWERED } })
  return msgs
}

/** What is worth keeping: finished text, cards or actions; failed and empty replies are not. */
const storable = (msgs: ChatMsg[]): StoredMsg[] =>
  msgs
    .filter((m) => !m.error && (m.text.trim() || m.cards.length || m.actions.length))
    .map<StoredMsg>((m) => ({ id: m.id, role: m.role, text: m.text, cards: m.cards, actions: m.actions, ...(m.stopped ? { stopped: true as const } : {}) }))
    .slice(-MAX_TURNS)

/** Read the list from storage, apply `fn`, write it back, and keep the result in memory (also when storage fails). */
function commit(fn: (list: Conversation[]) => Conversation[]) {
  const base = readConversations(user) ?? chat.get().convs
  const next = fn(base)
  writeConversations(user, next)
  chat.set((s) => ({ ...s, convs: next }))
}

function persist() {
  const { msgs, convId } = chat.get()
  lastSaved = msgs
  if (!convId) return
  const kept = storable(msgs)
  if (!kept.length) return commit((l) => l.filter((c) => c.id !== convId))
  const prev = chat.get().convs.find((c) => c.id === convId)
  const now = Date.now()
  const same = prev && JSON.stringify(prev.msgs) === JSON.stringify(kept)
  if (same) return
  commit((l) => upsert(l, { id: convId, title: prev?.title || titleOf(kept), created: prev?.created ?? now, updated: now, msgs: kept }))
}

chat.subscribe(() => {
  const { msgs, streaming } = chat.get()
  if (streaming || msgs === lastSaved || !bound) return
  persist()
})

/**
 * Called by the panel and the page once the account is known. History is per account: a different user gets their own list and a
 * fresh conversation; the same user's open conversation comes back after a reload.
 */
export function bindHistoryUser(userId: string | null) {
  if (bound && userId === user) return
  cancelSaves() // another account is signed in now: a vote of the last one must not go out under its name
  controller?.abort()
  controller = null
  user = userId
  bound = true
  bindVotesUser(user)
  const convs = readConversations(user) ?? []
  const cur = readCurrent()
  const open = cur && cur.user === (user || 'guest') ? convs.find((c) => c.id === cur.id) : undefined
  const msgs = open ? toMsgs(open) : []
  lastSaved = msgs
  chat.set({ msgs, streaming: false, status: null, announce: '', convId: open?.id ?? null, convs })
  try {
    sessionStorage.removeItem('bookshelf:librarian') // the old single-conversation copy
  } catch {
    /* unavailable */
  }
}

// Another tab changed this account's list.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!bound || e.key !== historyKey(user)) return
    const convs = readConversations(user)
    if (convs) chat.set((s) => ({ ...s, convs }))
  })
}

let shownId: string | null | undefined
chat.subscribe(() => {
  const { convId } = chat.get()
  if (convId === shownId) return
  shownId = convId
  writeCurrent(user, convId)
})

let uid = 0
const newMsg = (role: ChatMsg['role'], text = ''): ChatMsg => ({ id: `m${Date.now().toString(36)}${++uid}`, role, text, cards: [], actions: [] })

const patch = (id: string, fn: (m: ChatMsg) => ChatMsg) =>
  chat.set((s) => ({ ...s, msgs: s.msgs.map((m) => (m.id === id ? fn(m) : m)) }))

export interface SendEnv {
  /** Read when the request is built, so it is the page the visitor is on now. */
  page: () => ChatPageContext
  /** An `auto` navigate action arrived: open the page (and on phones collapse the sheet). */
  onAutoNavigate: (path: string) => void
}

let controller: AbortController | null = null
let env: SendEnv | null = null

/** The turns the server gets: text only, at most 20, starting with a visitor turn, errors and empty replies left out. */
function turnsBefore(replyId: string): ChatTurn[] {
  const all = chat.get().msgs
  const upto = all.slice(0, all.findIndex((m) => m.id === replyId))
  let turns = upto.filter((m) => m.text.trim() && !m.error).map<ChatTurn>((m) => ({ role: m.role, text: m.text })).slice(-MAX_TURNS)
  while (turns.length && turns[0].role !== 'user') turns = turns.slice(1)
  return turns
}

/** What the server cannot see in the text: the cards shown so far, the ones turned down, and what is known of their taste. */
function memoryBefore(replyId: string): Pick<ChatRequest, 'shown' | 'rejected' | 'taste'> {
  const { msgs, convId } = chat.get()
  const before = msgs.slice(0, msgs.findIndex((m) => m.id === replyId))
  const shown = uniqueRefs([...before].reverse().flatMap((m) => refsOf(m.cards)))
  const rejected = rejectedFor(votes.get(), convId)
  const taste = tasteFrom(votes.get())
  const viewed = readRecentSeries()
  return {
    ...(shown.length ? { shown } : {}),
    ...(rejected.length ? { rejected } : {}),
    ...(taste.liked.length || taste.disliked.length || viewed.length ? { taste: { ...taste, ...(viewed.length ? { viewed } : {}) } } : {}),
  }
}

async function run(replyId: string) {
  const ctrl = new AbortController()
  controller = ctrl
  let buffered = ''
  let frame = 0
  let sawEnd = false
  let autoDone = false

  const flush = () => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    if (!buffered) return
    const add = buffered
    buffered = ''
    patch(replyId, (m) => ({ ...m, text: m.text + add }))
  }

  try {
    const turns = turnsBefore(replyId)
    await streamChat(
      { turns, page: env!.page(), locale: navigator.language, ...memoryBefore(replyId) },
      {
        signal: ctrl.signal,
        onEvent(e) {
          if (ctrl.signal.aborted) return
          switch (e.type) {
            case 'status':
              flush()
              chat.set((s) => ({ ...s, status: e.label }))
              break
            case 'delta':
              buffered += e.text
              if (chat.get().status) chat.set((s) => ({ ...s, status: null }))
              if (!frame) frame = requestAnimationFrame(flush)
              break
            case 'cards':
              flush()
              patch(replyId, (m) => ({ ...m, cards: [...m.cards, ...e.cards] }))
              break
            case 'action':
              flush()
              patch(replyId, (m) => ({ ...m, actions: [...m.actions, e.action] }))
              if (e.action.auto && !autoDone) {
                autoDone = true
                env!.onAutoNavigate(e.action.path)
              }
              break
            case 'error':
              flush()
              sawEnd = true
              patch(replyId, (m) => ({ ...m, error: { code: e.code, message: e.message } }))
              break
            case 'done':
              flush()
              sawEnd = true
              break
          }
        },
      },
    )
    flush()
    if (!sawEnd && !ctrl.signal.aborted) {
      const m = chat.get().msgs.find((x) => x.id === replyId)
      if (m && !m.text && !m.cards.length && !m.actions.length) {
        patch(replyId, (x) => ({ ...x, error: { code: 'unavailable', message: NETWORK_ERROR } }))
      }
    }
  } catch {
    flush()
    if (!ctrl.signal.aborted) {
      patch(replyId, (m) => ({ ...m, error: { code: 'unavailable', message: NETWORK_ERROR } }))
    }
  } finally {
    if (frame) cancelAnimationFrame(frame)
    if (controller === ctrl) controller = null
    if (!ctrl.signal.aborted) {
      const done = chat.get().msgs.find((m) => m.id === replyId)
      chat.set((s) => ({ ...s, streaming: false, status: null, announce: done && !done.error ? done.text || 'Done' : s.announce }))
    }
  }
}

/** A typed "not this": every book and series of the reply just above is turned down, as if its cards had been. */
function noteTypedRefusal(text: string) {
  const { msgs, convId } = chat.get()
  const last = msgs[msgs.length - 1]
  if (!convId || last?.role !== 'assistant') return
  const items = refsOf(last.cards)
  const refusal = items.length ? readRefusal(text) : null
  // "Any others?" and "that is wrong, check again" turn nothing down.
  if (!refusal || refusal.more || refusal.recheck || findVote(votes.get(), last.id)?.verdict === 'down') return
  putVote({ id: voteId(), conv: convId, msg: last.id, verdict: 'down', items, reason: refusal.reason, typed: true, at: Date.now() })
}

/** `voted`: the visitor already pressed what this message says, so its words are not read as a refusal again. */
export function send(text: string, e: SendEnv, voted = false) {
  const t = text.trim().slice(0, MAX_CHARS)
  if (!t) return
  env = e
  if (chat.get().streaming) stop()
  if (!bound) bindHistoryUser(null)
  if (!voted) noteTypedRefusal(t)
  const turn = newMsg('user', t)
  const reply = newMsg('assistant')
  chat.set((s) => ({ ...s, convId: s.convId ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, msgs: [...s.msgs, turn, reply].slice(-MAX_TURNS * 2), streaming: true, status: null }))
  persist() // in history from its first message, before the reply arrives
  void run(reply.id)
}

/** "Try again": drop the failed reply and ask again with the same visitor turn. */
export function retry(e: SendEnv) {
  const { msgs, streaming } = chat.get()
  if (streaming) return
  const last = msgs[msgs.length - 1]
  if (!last || last.role !== 'assistant' || !last.error) return
  env = e
  const reply = newMsg('assistant')
  chat.set((s) => ({ ...s, msgs: [...s.msgs.slice(0, -1), reply], streaming: true, status: null }))
  void run(reply.id)
}

/** Aborts the request; what has streamed so far stays. */
export function stop() {
  const ctrl = controller
  if (!ctrl) return
  ctrl.abort()
  controller = null
  chat.set((s) => {
    const last = s.msgs[s.msgs.length - 1]
    let msgs = s.msgs
    if (last?.role === 'assistant') {
      msgs = !last.text && !last.cards.length && !last.actions.length ? s.msgs.slice(0, -1) : [...s.msgs.slice(0, -1), { ...last, stopped: true }]
    }
    return { ...s, msgs, streaming: false, status: null, announce: 'Stopped.' }
  })
}

function reset(convId: string | null, msgs: ChatMsg[]) {
  controller?.abort()
  controller = null
  lastSaved = msgs
  chat.set((s) => ({ ...s, msgs, streaming: false, status: null, announce: '', convId }))
}

/** "New conversation": the one in progress stays in the history; a fresh one starts. */
export function clearChat() {
  if (chat.get().streaming) stop()
  persist()
  reset(null, [])
}

export function openConversation(id: string) {
  const c = chat.get().convs.find((x) => x.id === id)
  if (!c) return
  if (c.id === chat.get().convId) return
  if (chat.get().streaming) stop()
  persist()
  reset(c.id, toMsgs(c))
}

/** Returns the removed conversation so the caller can offer Undo. */
export function deleteConversation(id: string): Conversation | undefined {
  const gone = chat.get().convs.find((c) => c.id === id)
  if (!gone) return
  if (id === chat.get().convId) reset(null, [])
  commit((l) => l.filter((c) => c.id !== id))
  return gone
}

export function restoreConversation(conv: Conversation) {
  commit((l) => upsert(l, conv))
}

/** Everything on this device for this account: the conversations and what was learned from the votes on them. */
export function clearHistory() {
  reset(null, [])
  commit(() => [])
  dropVotes(() => true)
}

// ---- votes: "fits" / "doesn't fit" on a reply, "not this one" on a card ------------------------------------------------
/**
 * A vote counts at once on this device. It goes to the server a few seconds later, so a tap that is undone, or a reason
 * picked right after it, does not cost a request each. Leaving the page sends what is waiting.
 */
const SAVE_DELAY_MS = 6000
const saves = new Map<string, { timer: number; feedback: ChatFeedback }>()
/** Votes made here that never went out: undoing one of these has nothing to take back from the server. */
const unsent = new Set<string>()

/** Takes a waiting save off the list, so its timer sends nothing. */
function takeSave(id: string): ChatFeedback | undefined {
  const s = saves.get(id)
  window.clearTimeout(s?.timer)
  saves.delete(id)
  return s?.feedback
}
function sendSave(id: string) {
  const feedback = takeSave(id)
  if (!feedback) return
  unsent.delete(id)
  if (mockOn()) console.info('[chat mock] feedback not sent', feedback)
  else void saveFeedback(feedback)
}
const cancelSaves = () => [...saves.keys()].forEach(takeSave)
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => [...saves.keys()].forEach(sendSave))

function queueSave(v: Vote) {
  const { msgs } = chat.get()
  const at = msgs.findIndex((m) => m.id === v.msg)
  if (at < 0) return
  const question = msgs.slice(0, at).reverse().find((m) => m.role === 'user')?.text ?? ''
  const feedback: ChatFeedback = {
    id: v.id,
    conversationId: v.conv,
    verdict: v.verdict,
    item: v.item,
    reason: v.reason,
    note: v.note?.trim() || undefined,
    question: question.slice(0, 800),
    reply: msgs[at].text.slice(0, 2000),
    cards: msgs[at].cards.flatMap((c) => {
      const ref = refOf(c)
      return ref ? [{ ...ref, ...(c.match ? { score: c.match.score } : {}) }] : []
    }),
  }
  takeSave(v.id)
  saves.set(v.id, { feedback, timer: window.setTimeout(() => sendSave(v.id), SAVE_DELAY_MS) })
}

function store(v: Vote) {
  putVote(v)
  queueSave(v)
}

/** Votes on a reply, or on one of its cards. Voting again the other way changes the same vote. */
export function vote(m: ChatMsg, verdict: Vote['verdict'], card?: ChatCard) {
  const conv = chat.get().convId
  const item = (card && refOf(card)) || undefined
  if (!conv || (card && !item)) return
  const prev = findVote(votes.get(), m.id, item)
  // "Fits" also takes back a "not these" typed under this reply.
  if (verdict === 'up') dropVotes((v) => v.msg === m.id && !!v.typed)
  const id = prev?.id ?? voteId()
  if (!prev) unsent.add(id)
  store({ id, conv, msg: m.id, verdict, item, items: item ? [item] : refsOf(m.cards), at: Date.now() })
}

/** The optional part: a reason, the visitor's words, or taking either back. */
export function explain(v: Vote, change: { reason?: ChatRejectReason; note?: string }) {
  store({ ...v, ...change, at: Date.now() })
}

export function undoVote(v: Vote) {
  takeSave(v.id)
  dropVotes((x) => x.id === v.id)
  if (!unsent.delete(v.id) && !mockOn()) void deleteFeedback(v.id)
}

/** "Find others": asks again right away, in words the visitor can see in the conversation. */
export function findAgain(v: Vote, e: SendEnv) {
  if (chat.get().streaming) return
  send(followUp(thaiConversation(chat.get().msgs), v.reason, v.note), e, true)
}
