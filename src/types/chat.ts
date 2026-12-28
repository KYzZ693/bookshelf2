/**
 * Librarian chat: the wire contract between the browser and the `chat` Supabase Edge Function.
 *
 * Canonical copy. `supabase/functions/_shared/chat-contract.ts` is a byte-identical copy
 * (Edge Functions cannot import from src/); `npm run test:chat` fails if they drift.
 */

/** One visible turn. The client sends only text here; what was shown as cards travels in ChatRequest.shown. */
export interface ChatTurn {
  role: 'user' | 'assistant'
  /** Plain text. Assistant turns are sent back exactly as they were streamed. */
  text: string
}

/** Where the visitor is, so "this one" / "เล่มนี้" can be resolved. */
export interface ChatPageContext {
  /** App-relative path without the deploy base, e.g. "/series/9b1c…" or "/search?q=witch". */
  path: string
  /** Set on /series/:id, /book/:id and /merch/:id. */
  seriesId?: string
  bookId?: string
  merchId?: string
  /** document.title or the page's visible heading, trimmed to 120 chars. */
  title?: string
}

/** An item the Librarian already showed as a card, by id only. */
export interface ChatItemRef {
  kind: 'series' | 'book'
  id: string
  /** The series a book belongs to, when the card carried it. */
  seriesId?: string
}

/** Quick reasons for "not this". Optional: a visitor may give none. */
export type ChatRejectReason =
  | 'already_read' // knows it: do not show it again, but it says nothing bad about their taste
  | 'wrong_genre' // not the kind of thing they want
  | 'not_the_one' // looking for one specific book, and this is not it
  | 'wrong_info' // the reply or card states something false
  | 'other'

export interface ChatRejection extends ChatItemRef {
  reason?: ChatRejectReason
}

/**
 * What this visitor told the Librarian before, and the series pages they opened, kept on their device (series ids
 * only, newest first, at most 40 each). It moves the taste part of the score; it is never put into the prompt.
 * What they own or want is not sent: the server reads the shelf of a signed-in visitor itself.
 */
export interface ChatTaste {
  liked: string[]
  disliked: string[]
  /** Opened lately: the weakest sign of the three. */
  viewed?: string[]
}

/** POST {VITE_SUPABASE_URL}/functions/v1/chat, JSON body. Response is text/event-stream. */
export interface ChatRequest {
  /** Oldest first, last entry is the new user turn. At most 20 turns; each user text at most 800 chars. */
  turns: ChatTurn[]
  page: ChatPageContext
  /** The visitor's UI language, from navigator.language. The reply follows the language the user wrote in. */
  locale?: string
  /** Cards shown so far in this conversation, newest first, at most 60. */
  shown?: ChatItemRef[]
  /**
   * Items the visitor turned down ("not this one"), newest first, at most 60. The server removes them (and, for a
   * book, only that book unless the reason is about the series) from every recommendation and description search in
   * code; the model is not asked to remember them. An explicit search for a title still finds them.
   */
  rejected?: ChatRejection[]
  taste?: ChatTaste
}

export type ChatMatchKey = 'request' | 'taste' | 'catalog' | 'fresh'

export interface ChatMatchPart {
  key: ChatMatchKey
  /** Whole points given, 0..max. */
  points: number
  /** Whole points available. The max of all parts present adds up to 100: a part with no data is left out. */
  max: number
  /** One short factual phrase in the reply's language, e.g. "แนว Fantasy, Adventure". */
  note?: string
}

/** How well an item fits what was asked. Not a rating of the book. score = the sum of the parts' points. */
export interface ChatMatch {
  score: number
  parts: ChatMatchPart[]
}

/** A catalog item the assistant shows as a card. Every card comes from a tool result, never invented. */
export interface ChatCard {
  kind: 'series' | 'book' | 'merch' | 'publisher' | 'person'
  id: string
  title: string
  /** Original / romaji / English title, or a creator's role. */
  subtitle?: string | null
  /** Volume number for a book. Shown large: volume is a first-class fact. */
  volume?: number | null
  /** 'regular' | 'special' | 'limited' | … as stored in books.edition_type. Omitted for regular. */
  edition?: string | null
  publisher?: string | null
  /** 'manga' | 'light_novel' | 'novel' | 'artbook' | … as stored. */
  itemType?: string | null
  /** Volumes in the catalog, for series cards. */
  volumeCount?: number | null
  /** Release date, ISO yyyy-mm-dd. */
  releaseDate?: string | null
  /** Full cover URL as stored (the client turns it into a thumbnail). */
  coverUrl?: string | null
  /** App-relative path the card opens, e.g. "/book/…". */
  path: string
  /** Signed-in visitor's own status for this item; null = not on their shelf; absent = signed out. */
  shelf?: 'owned' | 'wishlist' | null
  /** The series a book card belongs to. */
  seriesId?: string | null
  /** Set on recommendations and description matches that had something to match against; absent otherwise. */
  match?: ChatMatch
}

/** A page the assistant offers (or, when `auto`, opens) for the visitor. */
export interface ChatAction {
  type: 'navigate'
  /** App-relative, validated by the server against the route list. Never an external URL. */
  path: string
  /** Button text, in the reply's language, e.g. "เปิดหน้า Witch Watch". */
  label: string
  /** true only when the visitor explicitly asked to be taken there ("พาไป…", "open…"). */
  auto: boolean
}

/** Server-sent events. Each SSE message has `event: <type>` and `data: <JSON of the payload>`. */
export type ChatEvent =
  | { type: 'status'; label: string } // a tool is running: "กำลังค้นหา Witch Watch…"; cleared by the next delta
  | { type: 'delta'; text: string } // assistant text, appended in order
  | { type: 'cards'; cards: ChatCard[] } // shown under the text of the current reply, in arrival order
  | { type: 'action'; action: ChatAction }
  | { type: 'done' }
  | { type: 'error'; code: ChatErrorCode; message: string } // message is user-facing, in the reply language

export type ChatErrorCode =
  | 'rate_limited' // too many messages; message says when to try again
  | 'too_long' // user text over 800 chars or more than 20 turns
  | 'unavailable' // model or database unreachable
  | 'refused' // the model declined
  | 'bad_request'

/**
 * One piece of feedback, saved by the browser (src/api/chatFeedback.ts), not sent through the chat stream.
 * verdict 'up' = "ตรง", 'down' = "ไม่ตรง". `item` is set when it is about one card, absent for the whole reply.
 */
export interface ChatFeedback {
  /** Made by the client, so sending it twice, or changing it, updates one row. */
  id: string
  conversationId: string
  verdict: 'up' | 'down'
  item?: ChatItemRef
  reason?: ChatRejectReason
  /** The visitor's own words, optional, at most 300 characters. */
  note?: string
  /** The question and the reply it is about, clipped to 800 and 2000 characters. The form says they are included. */
  question: string
  reply: string
  /** The cards of that reply, with the score each one showed. */
  cards: (ChatItemRef & { score?: number })[]
}
