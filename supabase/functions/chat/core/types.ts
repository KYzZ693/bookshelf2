// Dependencies of the chat core (Booky). The Deno entry (../index.ts) and the tests build these;
// the core itself touches no network, clock or environment directly.
import type Anthropic from '@anthropic-ai/sdk'
import type { ChatAction, ChatCard, ChatEvent, ChatItemRef, ChatRejection, ChatTaste } from '../../_shared/chat-contract.ts'
import type { DescribeIndex, TitleSuggester } from './describe.ts'
import type { ModelProvider } from './provider.ts'
import type { Lang } from './util.ts'

export type BetaMessage = Anthropic.Beta.Messages.BetaMessage
export type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam
export type BetaTool = Anthropic.Beta.Messages.BetaTool
export type BetaStreamParams = Parameters<Anthropic['beta']['messages']['stream']>[0]

/** The part of the Anthropic SDK's streaming helper the loop uses (client.beta.messages.stream). */
export interface LlmStream {
  on(event: 'text', listener: (delta: string) => void): unknown
  finalMessage(): Promise<BetaMessage>
}
export interface LlmClient {
  beta: { messages: { stream(params: BetaStreamParams, options?: { signal?: AbortSignal }): LlmStream } }
}

export type ShelfStatus = 'owned' | 'want'

export interface SearchFilters {
  publisherIds?: string[]
  /** light_novel | manga | novel | artbook | other | special_edition | merchandise */
  itemTypes?: string[]
  genreIds?: string[]
  statuses?: string[]
}

/** One row of public.search_series. */
export interface SeriesHitRow {
  series_id: string
  title: string
  original_title: string | null
  series_type: string | null
  completion_status: string | null
  publisher_name: string | null
  cover_url: string | null
  best_book_id: string | null
  best_volume: number | null
  best_edition_type: string | null
  best_is_volume_hit: boolean
  match_count: number
  score: number
  total_series?: number
  total_books?: number
}

/** One row of public.search_books: kind is book | merchandise | author | illustrator | translator | publisher. */
export interface SearchRow {
  kind: string
  id: string
  title: string
  subtitle: string | null
  image_url: string | null
  series_id: string | null
  series_title: string | null
  item_type: string | null
  edition_type: string | null
  volume_number: number | null
  publisher_name: string | null
  completion_status: string | null
  my_status: ShelfStatus | null
  score: number
  kind_total: number
}

export interface PublisherRow {
  id: string
  name: string
  series_count: number
}
export interface GenreRow {
  id: string
  name: string
  slug: string
  /** How many series carry it: a rarer genre says more about a wish. Without it all genres weigh the same. */
  series_count?: number
}

/** public.series_overview, the columns the tools read. */
export interface SeriesOverviewRow {
  id: string
  title: string
  original_title: string | null
  description: string | null
  cover_url: string | null
  series_type: string | null
  completion_status: string | null
  publisher_id: string | null
  publisher_name: string | null
  genre_names: string[]
  regular_volume_count: number
  special_volume_count: number
  merchandise_count: number
  latest_publication_date: string | null
  author_names: string[]
  illustrator_names: string[]
  translator_names: string[]
}

/** The columns of public.series_overview that scoring a recommendation needs: read for many series at once. */
export type SeriesSignalRow = Pick<
  SeriesOverviewRow,
  | 'id'
  | 'title'
  | 'series_type'
  | 'completion_status'
  | 'publisher_id'
  | 'genre_names'
  | 'author_names'
  | 'regular_volume_count'
  | 'special_volume_count'
  | 'merchandise_count'
  | 'latest_publication_date'
>

/** How many special editions and merchandise items a series has (Db.notableSeries). */
export interface NotableSeries {
  specials: number
  merch: number
}

export interface BookRow {
  id: string
  series_id: string
  title: string
  volume_number: number | null
  item_type: string | null
  edition_type: string
  edition_notes: string | null
  cover_url: string | null
  synopsis: string | null
  price: number | null
  currency: string | null
  publication_date: string | null
  isbn: string | null
  page_count: number | null
  regular_book_id: string | null
  bonus_items: string[]
}
export interface BookDetailRow extends BookRow {
  series_title: string | null
  publisher_name: string | null
  authors: string[]
  illustrators: string[]
  translators: string[]
}

/** A series found by browsing (genre / type / publisher), before its overview is read. */
export interface BrowseSeriesRow {
  id: string
  title: string
  original_title: string | null
  series_type: string | null
  completion_status: string | null
  cover_url: string | null
  publisher_id: string | null
  publisher_name: string | null
  /** How many of the asked genres the series carries. */
  genre_hits: number
}

/** One card of public.get_recommendations. */
export interface RecommendationRow {
  series_id: string
  title: string
  original_title: string | null
  series_type: string | null
  publisher_name: string | null
  cover_url: string | null
  regular_count: number
  reason: string
  reason_label: string | null
  reason_series_id: string | null
  reason_series_title: string | null
  score: number
}

/** One (publisher, series) row of public.get_new_books. */
export interface NewBooksRow {
  week_start: string
  publisher_id: string | null
  publisher_name: string | null
  publisher_book_count: number
  publisher_series_count: number
  series_id: string
  series_title: string
  series_type: string | null
  cover_url: string | null
  first_book_id: string
  book_count: number
  regular_count: number
  special_count: number
  volumes: number[]
  latest_on: string | null
  date_kind: string | null
  is_new_series: boolean
}

export interface CollectionStatsRow {
  owned_count: number
  want_count: number
  series_collected: number
  series_completed: number
}

/** One row of public.my_collection. */
export interface CollectionEntryRow {
  status: ShelfStatus
  created_at: string
  item_kind: 'book' | 'merchandise'
  item_id: string
  title: string
  series_id: string
  series_title: string
  edition_type: string | null
  volume_number: number | null
  image_url: string | null
  publisher_name: string | null
}

export interface BrowseOptions {
  /** Only series whose newest volume came out before this day. Read when no genre is asked for. */
  before?: string
  genreIds: string[]
  itemType: string | null
  publisherId: string | null
  limit: number
}

/**
 * The few catalog reads the tools need. The production implementation (supabaseDb.ts) runs them through
 * the visitor's own Supabase client, so row level security decides what "my shelf" shows.
 * A statement timeout is thrown as an error with code '57014'; tools turn that into a retryable tool error.
 */
export interface Db {
  searchSeries(query: string, filters: SearchFilters, limit: number): Promise<SeriesHitRow[]>
  searchBooks(query: string, filters: SearchFilters, limit: number): Promise<SearchRow[]>
  publishers(): Promise<PublisherRow[]>
  genres(): Promise<GenreRow[]>
  seriesOverviews(ids: string[]): Promise<SeriesOverviewRow[]>
  /** Every book of a series, volume ascending. */
  seriesBooks(seriesId: string): Promise<BookRow[]>
  book(id: string): Promise<BookDetailRow | null>
  /** Special editions that package this regular volume. */
  editionsOf(regularBookId: string): Promise<BookRow[]>
  /** The signed-in visitor's status for these books; {} when signed out. */
  shelfStatuses(bookIds: string[]): Promise<Record<string, ShelfStatus>>
  browseSeries(options: BrowseOptions): Promise<BrowseSeriesRow[]>
  /** null = get_recommendations is not deployed. */
  recommendations(seedSeriesIds: string[], limit: number): Promise<RecommendationRow[] | null>
  /** null = get_new_books is not deployed. */
  newBooks(weekStart: string, seriesPerPublisher: number): Promise<NewBooksRow[] | null>
  collectionStats(): Promise<CollectionStatsRow>
  myCollection(status: ShelfStatus, limit: number): Promise<CollectionEntryRow[]>
  /** Series the signed-in visitor has a volume of, and those they only want one of, newest first. */
  shelfSeriesIds(): Promise<{ owned: string[]; want: string[] }>
  /** The scoring columns of many series at once (a few hundred ids). Order is not kept. */
  seriesSignals(ids: string[]): Promise<SeriesSignalRow[]>
  /** Every series in the catalog that has a special edition or merchandise, with the counts. */
  notableSeries(): Promise<Map<string, NotableSeries>>
  /**
   * Readers with each series on their shelf (public.series_popularity; 0 below its privacy threshold).
   * null = the function is not deployed.
   */
  seriesPopularity(ids: string[]): Promise<Map<string, number> | null>
  /**
   * What readers' feedback adds to a series' score: -5..5 points, missing = 0 (public.chat_feedback_adjustments).
   * null = the function is not deployed.
   */
  feedbackAdjustments(ids: string[]): Promise<Map<string, number> | null>
  /** For each author name, on how many different series it is credited (counted over its first 80 books). */
  authorReach(names: string[]): Promise<Map<string, number>>
}

export interface ToolContext {
  db: Db
  userId: string | null
  /** Today's date in Asia/Bangkok, yyyy-mm-dd. */
  today: string
  lang: Lang
  /** The local description index (describe.ts). Without it find_by_description is not offered. */
  describe?: DescribeIndex | null
  /** Catalog titles for correcting a misspelt title when a search finds nothing (local server only). */
  titles?: TitleSuggester | null
  /** ChatRequest.shown. An array, even an empty one, turns the "fresh" part of the match score on. */
  shown?: ChatItemRef[]
  /** ChatRequest.rejected. recommend never returns these series, nor the series of a rejected book. */
  rejected?: ChatRejection[]
  /** ChatRequest.taste. Moves the taste part of the score; never sent to the model. */
  taste?: ChatTaste | null
  /** How close the stories of series are, from the local description index. */
  storySimilarity?: StorySimilarity | null
  /** Which of the visitor's own series each candidate's story is closest to, from the same index. */
  nearestStory?: NearestStory | null
  /** Genres the visitor said they do not want: recommend leaves series that carry one out. */
  avoidGenres?: string[]
  /** The visitor asked what a series is about: without a synopsis, code says so instead of the model. */
  askedPlot?: boolean
  /** The visitor asked who made a series: code answers from the catalog's names, or says it has none. */
  askedWho?: boolean
  /** The visitor wants old books: recommend keeps to series whose newest volume is years old. */
  wantOlder?: boolean
  /** "From another publisher": series whose publishers are to be left out. */
  otherHousesThan?: string[]
  /** What the visitor said the story should be about, for storySimilarity. null or absent when they did not. */
  storyWords?: string | null
}

export interface StoryQuery {
  /** The liked series, when the ask is "like X". */
  seedSeriesIds: string[]
  /** The visitor's own words about the story, or null. */
  words: string | null
}

/**
 * Compares the stories (synopsis, cover description) of many series with the query, for every id it has data on:
 * 0 = nothing in common, 0.5 = cannot tell, 1 = as close as stories get. Raw cosines must be stretched to that
 * scale first. A series without data is left out of the map. It is asked for every candidate at once (up to a
 * few thousand ids) and is not waited for longer than 1.5 s; failing or being late only means "no data".
 */
export type StorySimilarity = (query: StoryQuery, seriesIds: string[]) => Promise<Map<string, number>>

/** For each candidate: the seed (never itself) with the closest story, and how close, 0..1 with 0.5 = cannot tell. */
export type NearestStory = (seedSeriesIds: string[], seriesIds: string[]) => Map<string, { seed: string; value: number }>

export interface ToolOutcome {
  /** Sent to the model as the tool result (JSON). */
  result: unknown
  /** The whole reply, when code can word it exactly: used instead of the model when code ran the search. */
  say?: string
  cards?: ChatCard[]
  action?: ChatAction
  isError?: boolean
  /** recommend only: how each pick was scored. For tests and measurement; never sent to the model or the visitor. */
  scores?: { id: string; relevance: number; quality: number; catalog: number; taste: number | null }[]
}

export interface RateLimiter {
  /** true = this message may run; false = the subject used up its hour. Throws when the counter is unreachable. */
  take(subject: string, limit: number): Promise<boolean>
}

export interface ChatDeps {
  /**
   * The model behind the reply. Leave it out to answer with Claude through `anthropic` + `model`
   * (the Edge Function does); the local server passes its Ollama provider here.
   */
  provider?: ModelProvider
  anthropic?: LlmClient
  db: Db
  /**
   * The description index (describe.ts), when the entry has one: find_by_description is offered and the
   * prompt gains its rules. The Edge Function has none; the local server loads it from .describe/.
   */
  describe?: DescribeIndex | null
  /** Catalog titles for correcting a misspelt title inside the search tools (local server). */
  titles?: TitleSuggester | null
  /** The signed-in visitor's id, already verified by the entry; null = signed out. */
  userId: string | null
  now: () => Date
  model?: string
  limiter?: RateLimiter
  /** Rate-limit subject: "user:<uid>" or "ip:<hash>". */
  subject?: string
  rateLimit?: number
  /** Server-side log line. Never receives visitor text. */
  log?: (entry: Record<string, unknown>) => void
  /** True for the SDK's typed API errors (Anthropic.APIError): those are never retried here. */
  isApiError?: (err: unknown) => boolean
  /** Set false to drop eager_input_streaming from the tool definitions (see README, troubleshooting). */
  eagerToolInput?: boolean
  signal?: AbortSignal
  /** How long the model may take to read a message (intent.ts) before the reply goes on without it. */
  intentWaitMs?: number
  /**
   * Awaited after validation and the rate limit, before the model is asked: the entry's turn-taking.
   * It may send status lines while the visitor waits, and may throw ChatStop (loop.ts) to end the reply.
   */
  acquire?: (info: { lang: Lang; status: (label: string) => void }) => Promise<void>
}

export type Emit = (event: ChatEvent) => void

export const TIMEOUT_CODE = '57014'
export const isTimeout = (e: unknown) => (e as { code?: unknown } | null)?.code === TIMEOUT_CODE
