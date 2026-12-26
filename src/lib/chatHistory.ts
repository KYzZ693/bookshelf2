import type { ChatAction, ChatCard } from '@/types/chat'
import { isThai } from './chatText'

/**
 * Booky's chat history: past conversations kept in localStorage on this device, one list per account
 * (`librarian.history.v1.<user id | guest>`). Storage only: no UI state, no network. Every function tolerates
 * localStorage being full, blocked or holding something unexpected; the chat then works, just unsaved.
 * Part of the lazy panel chunk.
 */
export interface StoredMsg {
  /** Kept so a vote on a reply still finds it after a reload. */
  id: string
  role: 'user' | 'assistant'
  text: string
  cards: ChatCard[]
  actions: ChatAction[]
  /** The visitor stopped this reply: it stays marked, and without vote buttons. */
  stopped?: true
}

export interface Conversation {
  id: string
  title: string
  created: number
  updated: number
  msgs: StoredMsg[]
}

export const MAX_CONVERSATIONS = 30
export const TITLE_CHARS = 60

const PREFIX = 'librarian.history.v1.'
const CURRENT_KEY = 'librarian.current.v1'

export const historyKey = (userId: string | null) => PREFIX + (userId || 'guest')

export function titleOf(msgs: Pick<StoredMsg, 'role' | 'text'>[]): string {
  const first = msgs.find((m) => m.role === 'user' && m.text.trim())
  const t = (first?.text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > TITLE_CHARS ? `${t.slice(0, TITLE_CHARS - 1).trimEnd()}…` : t
}

const isCard = (c: unknown): c is ChatCard => {
  const x = c as ChatCard
  return !!x && typeof x.id === 'string' && typeof x.title === 'string' && typeof x.path === 'string' && x.path.startsWith('/') && !x.path.startsWith('//')
}
const isAction = (a: unknown): a is ChatAction => {
  const x = a as ChatAction
  return !!x && typeof x.path === 'string' && x.path.startsWith('/') && !x.path.startsWith('//') && typeof x.label === 'string'
}

function clean(raw: unknown): Conversation | null {
  const c = raw as Conversation
  if (!c || typeof c.id !== 'string' || !Array.isArray(c.msgs)) return null
  const msgs = c.msgs
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
    .map<StoredMsg>((m, i) => ({
      id: typeof m.id === 'string' && m.id ? m.id : `h${c.id}-${i}`, // saved before replies had ids
      role: m.role,
      text: m.text,
      cards: Array.isArray(m.cards) ? m.cards.filter(isCard) : [],
      actions: Array.isArray(m.actions) ? m.actions.filter(isAction) : [],
      ...(m.stopped ? { stopped: true as const } : {}),
    }))
  if (!msgs.length) return null
  const updated = Number(c.updated) || Date.now()
  return { id: c.id, title: typeof c.title === 'string' && c.title ? c.title : titleOf(msgs), created: Number(c.created) || updated, updated, msgs }
}

/** Newest first. null when storage is unavailable (the caller keeps its in-memory list). */
export function readConversations(userId: string | null): Conversation[] | null {
  try {
    const raw = localStorage.getItem(historyKey(userId))
    if (raw == null) return []
    const list = JSON.parse(raw) as unknown
    if (!Array.isArray(list)) return []
    return list
      .map(clean)
      .filter((c): c is Conversation => !!c)
      .sort((a, b) => b.updated - a.updated)
      .slice(0, MAX_CONVERSATIONS)
  } catch {
    return null
  }
}

/** Writes the list; if the quota is hit it drops the oldest conversations until it fits. Returns false when nothing fits. */
export function writeConversations(userId: string | null, list: Conversation[]): boolean {
  let rest = list.slice(0, MAX_CONVERSATIONS)
  try {
    while (true) {
      try {
        if (rest.length) localStorage.setItem(historyKey(userId), JSON.stringify(rest))
        else localStorage.removeItem(historyKey(userId))
        return true
      } catch {
        if (rest.length <= 1) return false
        rest = rest.slice(0, -1)
      }
    }
  } catch {
    return false
  }
}

/** Inserts or replaces one conversation, newest first, capped at 30. */
export function upsert(list: Conversation[], conv: Conversation): Conversation[] {
  return [conv, ...list.filter((c) => c.id !== conv.id)].sort((a, b) => b.updated - a.updated).slice(0, MAX_CONVERSATIONS)
}

// ---- which conversation is open: per tab (survives a reload, not a new tab) -----------------------------------------
export function readCurrent(): { user: string; id: string } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(CURRENT_KEY) ?? 'null') as { user?: unknown; id?: unknown } | null
    return v && typeof v.user === 'string' && typeof v.id === 'string' ? { user: v.user, id: v.id } : null
  } catch {
    return null
  }
}

export function writeCurrent(userId: string | null, id: string | null) {
  try {
    if (id) sessionStorage.setItem(CURRENT_KEY, JSON.stringify({ user: userId || 'guest', id }))
    else sessionStorage.removeItem(CURRENT_KEY)
  } catch {
    /* unavailable */
  }
}

// ---- display ---------------------------------------------------------------------------------------------------------
/** "2 ชม.ที่แล้ว" / "2h ago": Thai when the conversation was in Thai. */
export function relativeTime(then: number, now: number, text: string): string {
  const th = isThai(text)
  const s = Math.max(0, Math.round((now - then) / 1000))
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  const d = Math.floor(h / 24)
  if (s < 60) return th ? 'เมื่อสักครู่' : 'Just now'
  if (m < 60) return th ? `${m} นาทีที่แล้ว` : `${m}m ago`
  if (h < 24) return th ? `${h} ชม.ที่แล้ว` : `${h}h ago`
  if (d < 7) return th ? `${d} วันที่แล้ว` : `${d}d ago`
  return new Date(then).toLocaleDateString(th ? 'th-TH' : 'en-GB', { day: 'numeric', month: 'short', year: d > 300 ? 'numeric' : undefined })
}
