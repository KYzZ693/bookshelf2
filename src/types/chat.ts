/**
 * Librarian chat: the wire contract between the browser and the `chat` Supabase Edge Function.
 *
 * Canonical copy. `supabase/functions/_shared/chat-contract.ts` is a byte-identical copy
 * (Edge Functions cannot import from src/); `npm run test:chat` fails if they drift.
 */

/** One visible turn. The client sends only text; cards and actions are not replayed. */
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

/** POST {VITE_SUPABASE_URL}/functions/v1/chat, JSON body. Response is text/event-stream. */
export interface ChatRequest {
  /** Oldest first, last entry is the new user turn. At most 20 turns; each user text at most 800 chars. */
  turns: ChatTurn[]
  page: ChatPageContext
  /** The visitor's UI language, from navigator.language. The reply follows the language the user wrote in. */
  locale?: string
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
