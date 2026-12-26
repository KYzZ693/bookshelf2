import { createStore } from './store'
import type { ChatCard, ChatItemRef, ChatRejection, ChatRejectReason, ChatTaste } from '@/types/chat'

/**
 * What the visitor said about Booky's answers: one list per account on this device, beside the history
 * (`librarian.votes.v1.<user id | guest>`). Rejections and taste are not stored apart, they are read off this list, so
 * changing or undoing a vote changes them too. Tolerates blocked, full or damaged storage: the list then lives in memory.
 */
export interface Vote {
  /** Also the id of the row saved on the server, so changing a vote updates that row. */
  id: string
  conv: string
  msg: string
  verdict: 'up' | 'down'
  /** Set when it is about one card; absent when it is about the whole reply. */
  item?: ChatItemRef
  /** The series and books of the reply (or just the one card) it is about. */
  items: ChatItemRef[]
  reason?: ChatRejectReason
  note?: string
  /** Typed as a message ("ไม่ใช่"), not pressed: it turns the cards down but is not shown or sent as feedback. */
  typed?: true
  at: number
}

const MAX_VOTES = 200
const MAX_REFS = 60
const MAX_TASTE = 40
const PREFIX = 'librarian.votes.v1.'
export const votesKey = (userId: string | null) => PREFIX + (userId || 'guest')

export const votes = createStore<Vote[]>([])
let user: string | null = null

const REASONS = new Set<unknown>(['already_read', 'wrong_genre', 'not_the_one', 'wrong_info', 'other'])
const isRef = (r: unknown): r is ChatItemRef => {
  const x = r as ChatItemRef | null
  return !!x && (x.kind === 'series' || x.kind === 'book') && typeof x.id === 'string'
}

function clean(raw: unknown): Vote | null {
  const v = raw as Vote | null
  if (!v || typeof v.id !== 'string' || typeof v.conv !== 'string' || typeof v.msg !== 'string') return null
  if (v.verdict !== 'up' && v.verdict !== 'down') return null
  if (v.item !== undefined && !isRef(v.item)) return null
  return {
    id: v.id,
    conv: v.conv,
    msg: v.msg,
    verdict: v.verdict,
    item: v.item,
    items: Array.isArray(v.items) ? v.items.filter(isRef) : [],
    reason: REASONS.has(v.reason) ? v.reason : undefined,
    note: typeof v.note === 'string' ? v.note.slice(0, 300) : undefined,
    typed: v.typed ? true : undefined,
    at: Number(v.at) || 0,
  }
}

/** Newest first. null when storage cannot be read (the caller keeps what it has). */
function read(): Vote[] | null {
  try {
    const list = JSON.parse(localStorage.getItem(votesKey(user)) ?? '[]') as unknown
    if (!Array.isArray(list)) return []
    return list
      .map(clean)
      .filter((v): v is Vote => !!v)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_VOTES)
  } catch {
    return null
  }
}

/** A failed write must not be undone by the next read, so once one fails the list in memory is the one that counts. */
let storable = true
function commit(fn: (list: Vote[]) => Vote[]) {
  const next = fn((storable && read()) || votes.get()).slice(0, MAX_VOTES)
  votes.set(next)
  try {
    if (next.length) localStorage.setItem(votesKey(user), JSON.stringify(next))
    else localStorage.removeItem(votesKey(user))
    storable = true
  } catch {
    storable = false
  }
}

export function bindVotesUser(userId: string | null) {
  user = userId
  storable = true
  votes.set(read() ?? [])
}

// Another tab voted.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== votesKey(user)) return
    const list = read()
    if (list) votes.set(list)
  })
}

const sameItem = (a: ChatItemRef | undefined, b: ChatItemRef | undefined) => a?.kind === b?.kind && a?.id === b?.id

/** The pressed vote on a reply, or on one of its cards. */
export const findVote = (list: Vote[], msg: string, item?: ChatItemRef) => list.find((v) => v.msg === msg && !v.typed && sameItem(v.item, item))

/** Adds a vote, or replaces the one about the same thing. */
export const putVote = (vote: Vote) => commit((l) => [vote, ...l.filter((v) => v.id !== vote.id && !(v.msg === vote.msg && !v.typed === !vote.typed && sameItem(v.item, vote.item)))])

export const dropVotes = (test: (v: Vote) => boolean) => commit((l) => l.filter((v) => !test(v)))

/** Not randomUUID: that one is missing when the site is opened over plain http on the local network. */
export function voteId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export function refOf(card: ChatCard): ChatItemRef | null {
  if (card.kind !== 'series' && card.kind !== 'book') return null
  return { kind: card.kind, id: card.id, ...(card.kind === 'book' && card.seriesId ? { seriesId: card.seriesId } : {}) }
}
export const refsOf = (cards: ChatCard[]) => cards.map(refOf).filter((r): r is ChatItemRef => !!r)

/** First one wins, at most 60. */
export function uniqueRefs<T extends ChatItemRef>(refs: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const r of refs) {
    const k = `${r.kind}:${r.id}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(r)
    if (out.length === MAX_REFS) break
  }
  return out
}

/**
 * What to leave out of this conversation's next answers, newest first: everything turned down in it, then the books the
 * visitor marked as already read in any other conversation (pressed, not typed: a typed one covers the whole reply, and
 * outside its conversation there is nothing on screen to take it back with). The other reasons belong to what was asked at the time
 * ("not the one I'm looking for"), so they do not follow the visitor into a new question. A whole reply marked "wrong
 * information" says nothing against its books.
 */
export function rejectedFor(list: Vote[], conv: string | null): ChatRejection[] {
  const cards: ChatRejection[] = []
  const replies: ChatRejection[] = []
  const elsewhere: ChatRejection[] = []
  for (const v of list) {
    if (v.verdict !== 'down') continue
    const same = v.conv === conv
    if (!same && (v.reason !== 'already_read' || v.typed)) continue
    if (!v.item && v.reason === 'wrong_info') continue
    for (const r of v.items) (!same ? elsewhere : v.item ? cards : replies).push(v.reason ? { ...r, reason: v.reason } : r)
  }
  // The first entry of an item wins: a card's own vote has the more exact reason than one on the reply around it.
  return uniqueRefs([...cards, ...replies, ...elsewhere])
}

/**
 * Taste, as series ids. "Fits" on a reply likes its series, except the cards turned down one by one. A dislike needs a
 * reason about the book itself: a card turned down plainly or for its genre, or a whole reply of the wrong genre.
 * Already read, not the one, and wrong information say nothing about taste.
 */
export function tasteFrom(list: Vote[]): ChatTaste {
  const liked: string[] = []
  const disliked: string[] = []
  const seen = new Set<string>()
  const add = (to: string[], refs: ChatItemRef[]) => {
    for (const r of refs) {
      const id = r.kind === 'series' ? r.id : r.seriesId
      if (!id || seen.has(id)) continue
      seen.add(id)
      if (to.length < MAX_TASTE) to.push(id)
    }
  }
  for (const v of list) {
    if (v.item && v.verdict === 'down' && !v.typed && (!v.reason || v.reason === 'wrong_genre' || v.reason === 'other')) add(disliked, v.items)
  }
  // A card turned down for another reason is not liked by a "fits" on the reply it came in.
  const turnedDown = new Set(list.filter((v) => v.item && v.verdict === 'down').map((v) => `${v.msg}:${v.item!.id}`))
  for (const v of list) {
    if (v.item || v.typed) continue
    if (v.verdict === 'up') add(liked, v.items.filter((r) => !turnedDown.has(`${v.msg}:${r.id}`)))
    else if (v.reason === 'wrong_genre') add(disliked, v.items)
  }
  return { liked, disliked }
}
