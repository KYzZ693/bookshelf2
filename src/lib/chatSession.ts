import { createStore } from './store'
import { streamChat } from '@/api/chat'
import type { ChatAction, ChatCard, ChatErrorCode, ChatPageContext, ChatTurn } from '@/types/chat'
import { historyKey, readConversations, readCurrent, titleOf, upsert, writeConversations, writeCurrent, type Conversation, type StoredMsg } from './chatHistory'

/**
 * The Librarian conversation: transcript, the reply that is streaming, and the saved history. Loaded with the panel
 * (lazy). Only text turns are sent to the server; cards and actions are kept in memory and in the history for rendering.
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
export const NETWORK_ERROR = "Couldn't reach the Librarian. Check your connection and try again."

export const chat = createStore<ChatState>({ msgs: [], streaming: false, status: null, announce: '', convId: null, convs: [] })

// ---- history: the conversation in progress is saved from its first message (see chatHistory.ts) -----------------------
let user: string | null = null // the signed-in user id, or null for a guest
let bound = false
let lastSaved: ChatMsg[] | null = null

const toMsgs = (c: Conversation): ChatMsg[] =>
  c.msgs.map((m, i) => ({ id: `h${c.id}-${i}`, role: m.role, text: m.text, cards: m.cards, actions: m.actions }))

/** What is worth keeping: finished text, cards or actions; failed and empty replies are not. */
const storable = (msgs: ChatMsg[]): StoredMsg[] =>
  msgs
    .filter((m) => !m.error && (m.text.trim() || m.cards.length || m.actions.length))
    .map<StoredMsg>((m) => ({ role: m.role, text: m.text, cards: m.cards, actions: m.actions }))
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
 * Called by the panel once the account is known. History is per account: a different user gets their own list and a
 * fresh conversation; the same user's open conversation comes back after a reload.
 */
export function bindHistoryUser(userId: string | null) {
  if (bound && userId === user) return
  controller?.abort()
  controller = null
  user = userId
  bound = true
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
      { turns, page: env!.page(), locale: navigator.language },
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
  } catch (err) {
    flush()
    if (!ctrl.signal.aborted) {
      void err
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

export function send(text: string, e: SendEnv) {
  const t = text.trim().slice(0, MAX_CHARS)
  if (!t) return
  env = e
  if (chat.get().streaming) stop()
  if (!bound) bindHistoryUser(null)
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
    return { ...s, msgs, streaming: false, status: null }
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

export function clearHistory() {
  reset(null, [])
  commit(() => [])
}
