// Booky's tools: definitions the model sees, and read-only handlers over the Db interface.
// Every handler returns a small JSON result (lists capped at 8, prose at 300 characters, no HTML) and the
// cards the reply may show. Cards are built here from catalog rows, never from model output.
import type { ChatCard, ChatMatch } from '../../_shared/chat-contract.ts'
import type {
  BetaTool,
  BookRow,
  CollectionEntryRow,
  NewBooksRow,
  SearchFilters,
  SearchRow,
  SeriesHitRow,
  SeriesOverviewRow,
  ShelfStatus,
  ToolContext,
  ToolOutcome,
} from './types.ts'
import { isTimeout } from './types.ts'
import type { DescribeHit } from './describe.ts'
import { coverReason, coverTokens, describesCover, thaiCoverText } from './describe.ts'
import type { ToolSpec } from './provider.ts'
import { isSideBook, mainSeries, recommend } from './recommend.ts'
import { BOOK_FORMATS, ITEM_TYPES, STATUSES, validateAppPath } from './routes.ts'
import { fail, GOOD_MATCH, hasEveryWord, onlyACreator, resolveGenres, resolvePublisher, seriesCard, soft, strength } from './toolkit.ts'
import type { Lang } from './util.ts'
import { addDays, clip, compact, fold, isoDay, isUuid, mondayOf, num, parseIsoDate, prose, ranges } from './util.ts'

// Defined in types.ts so that recommend.ts can use them without importing this file.
export type { ToolContext, ToolOutcome } from './types.ts'

export const MAX_ITEMS = 8

// ---------------------------------------------------------------------------
// Input schemas (strict tool use: every property required, nullable where optional)
// ---------------------------------------------------------------------------
interface Schema {
  type?: string | string[]
  description?: string
  enum?: unknown[]
  anyOf?: Schema[]
  items?: Schema
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: false
}

const str = (description: string): Schema => ({ type: 'string', description })
const optStr = (description: string): Schema => ({ type: ['string', 'null'], description })
const optNum = (description: string): Schema => ({ type: ['number', 'null'], description })
const bool = (description: string): Schema => ({ type: 'boolean', description })
const optEnum = (values: string[], description: string): Schema => ({ anyOf: [{ type: 'string', enum: values }, { type: 'null' }], description })
const strList = (description: string): Schema => ({ type: 'array', items: { type: 'string' }, description })
const obj = (properties: Record<string, Schema>): Schema => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})

/**
 * Checks a parsed tool input against its schema. Strict tool use already constrains the model, but tool
 * inputs stream eagerly (the API does not re-validate them), so the server checks before running anything.
 */
export function checkInput(schema: Schema, value: unknown, path = 'input'): string | null {
  if (schema.anyOf) {
    return schema.anyOf.some((s) => checkInput(s, value, path) === null) ? null : `${path} has a value that is not allowed`
  }
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type]
  const actual =
    value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' && !Number.isFinite(value) ? 'invalid' : typeof value
  if (types.length && !types.includes(actual)) return `${path} must be ${types.join(' or ')}`
  if (schema.enum && !schema.enum.includes(value)) return `${path} must be one of ${schema.enum.join(', ')}`
  if (actual === 'array' && schema.items) {
    for (const [i, item] of (value as unknown[]).entries()) {
      const e = checkInput(schema.items, item, `${path}[${i}]`)
      if (e) return e
    }
  }
  if (actual === 'object' && schema.properties) {
    const o = value as Record<string, unknown>
    for (const key of schema.required ?? []) if (!(key in o)) return `${path}.${key} is missing`
    for (const [key, v] of Object.entries(o)) {
      const s = schema.properties[key]
      if (!s) {
        if (schema.additionalProperties === false) return `${path}.${key} is not a known field`
        continue
      }
      const e = checkInput(s, v, `${path}.${key}`)
      if (e) return e
    }
  }
  return null
}

const ITEM_TYPE_NOTE = 'One of: light_novel, manga, novel, artbook, special_edition, merchandise, other. null for any.'

const SCHEMAS = {
  search_catalog: obj({
    query: str(
      'What the visitor is looking for, as they wrote it: a title in Thai, English or romaji, optionally ending in a volume number ("witch watch 3"), a creator name, a publisher, or an ISBN. Empty string to browse by filters only.',
    ),
    publisher: optStr('Publisher name to filter by (for example "Phoenix Next"), or null.'),
    item_type: optEnum(ITEM_TYPES, ITEM_TYPE_NOTE),
    genre: optStr('Genre name to filter by, in English as the catalog writes it (for example "Fantasy", "Romance", "Isekai"), or null.'),
    status: optEnum(STATUSES, 'Completion status to filter by, or null. Most series in the catalog have no status other than "ongoing" recorded.'),
  }),
  get_series: obj({
    series_id: str('The series id (uuid) from a tool result or from the page context.'),
    focus: {
      type: 'string',
      enum: ['overview', 'latest_volumes', 'special_editions'],
      description:
        'Which cards to show with the reply: "overview" (the series), "latest_volumes" (its newest volumes), "special_editions" (its special and limited editions). The result always contains all three parts.',
    },
  }),
  get_book: obj({ book_id: str('The book id (uuid) from a tool result or from the page context.') }),
  check_availability: obj({
    title: optStr('The series or book title as the visitor wrote it, without the volume number. null when series_id is given.'),
    series_id: optStr('The series id (uuid) when it is already known (a tool result, or the page the visitor is on). Otherwise null.'),
    volume: optNum('The volume number asked about, or null when the question is about the series as a whole or its latest volume.'),
  }),
  recommend: obj({
    like: strList('Titles the visitor said they like ("something like Frieren"), at most 3. Empty when none were named.'),
    genres: strList('Genre names in English as the catalog writes them (for example "Fantasy", "Slice of Life"). Empty when none.'),
    item_type: optEnum(BOOK_FORMATS, 'One of: light_novel, manga, novel, artbook, other. null for any.'),
    completed_only: bool('true when the visitor wants finished series only.'),
    max_volumes: optNum('Largest number of regular volumes the visitor wants, or null.'),
    publisher: optStr('Publisher name to stay within, or null.'),
  }),
  new_releases: obj({
    week: optStr('Any date (yyyy-mm-dd) inside the week wanted; weeks run Monday to Sunday in Asia/Bangkok. null for this week.'),
    publisher: optStr('Publisher name to list, or null for all publishers.'),
  }),
  list_publishers: obj({ name: optStr('Part of a publisher name to look for, or null to list publishers.') }),
  my_shelf: obj({
    list: optEnum(['owned', 'wishlist'], '"owned" or "wishlist" to see more of one list; null for the counts and a few recent items of each.'),
  }),
  open_page: obj({
    path: str(
      'App-relative path. One of: "/", "/ask", "/search" (params: q, and comma-separated ids in publishers, genres, authors, illustrators, translators; types; status; collection=owned|want), "/new" (params: week=yyyy-mm-dd, publisher=<id>), "/series/<id>", "/book/<id>", "/merch/<id>", "/merchandise" (params: q, series=<id>), "/collection" (param: tab=owned|want), "/profile". Ids come from tool results.',
    ),
    label: str('Button text in the language of the reply, for example "เปิดหน้า WITCH WATCH" or "Open New this week".'),
    auto: bool('true only when the visitor asked to be taken to the page ("พาไป…", "open…", "go to…"). false to offer the page as a button.'),
  }),
  find_by_description: obj({
    description: optStr('What the visitor said about the book they are looking for, in their own words.'),
    cover: optStr(
      'English keywords for what the visitor said is on the cover: people, hair colour, clothing, pose, objects, place, colours. Example: "girl, blonde hair, sitting, sofa". null when they did not describe the cover.',
    ),
    story: optStr("Keywords for the story or the characters, in the visitor's language. null when they did not describe the story."),
    item_type: optEnum(BOOK_FORMATS, 'One of: light_novel, manga, novel, artbook, other. null for any. "novel" also finds light novels.'),
    genre: optStr('Genre in English as the catalog writes it (for example "Romance", "Fantasy"), or null.'),
  }),
} satisfies Record<string, Schema>

export type ToolName = keyof typeof SCHEMAS

const DESCRIPTIONS: Record<ToolName, string> = {
  search_catalog:
    'Search the Book Shelf catalog: series, single volumes and editions, merchandise, creators (authors, illustrators, translators) and publishers. Use it before stating anything about what the catalog holds, and to get the ids other tools and open_page need. It tolerates typos, mixed Thai and Latin titles and a trailing volume number. The result says whether the match is "good" or only "closest"; when it is only closest, say so, and consider one more search with another spelling or the title in another language. Do not use it for "is volume N out / do I own it" (check_availability does that in one call), for recommendations (recommend) or for this week\'s new books (new_releases).',
  get_series:
    'Read one series by id: titles, creators, publisher, status, genres, how many regular volumes and special editions it has, its latest volumes with release dates, its special editions, and the signed-in visitor\'s owned and wishlist volumes. Use it when the visitor asks about a series in detail ("summarise every special edition of…", "who translates…") or is on a series page. Needs a series_id: search first when you only have a title.',
  get_book:
    'Read one book (a volume or an edition) by id: title, volume, edition and what it includes, release date, price as the catalog records it, ISBN, pages, creators, a short synopsis, the visitor\'s own status, and its sibling editions (the special editions of a regular volume, or the regular volume of a special edition). Use it when the visitor is on a book page or asks about one specific volume or edition whose id you already have.',
  check_availability:
    'Answer "do you have X", "is volume N out in Thai yet", "what is the latest volume", "do I already own it": finds the best matching series, says whether volume N is in the catalog with its release date and editions, gives the highest volume in the catalog and its date, and the signed-in visitor\'s status. It says plainly when nothing in the catalog matches. Prefer this over search_catalog for any yes/no question about a title or volume. When other_matches lists another series with the same name (for example the manga and the light novel), the answer may differ between them.',
  recommend:
    'Recommend series from a description: titles the visitor likes, genres, item type, finished series only, a largest volume count, a publisher. Series the signed-in visitor already owns, and series they turned down in this conversation, are left out by the tool itself: when they say "not these", call it again with the same wishes plus whatever they added. Returns up to 6 series, from several publishers when enough fit, with the reason each was picked and "match", a score from 0 to 100. The score says how well the series fits this request and this visitor. It is not a rating of the book: never present it as quality, reviews or popularity. There is no score when nothing was asked for. When a "like" title is not in the catalog the result says so: then call again with the genres you know that title belongs to. The catalog has no ratings or sales figures: give the reason the result gives, and never call a pick popular or best-selling.',
  new_releases:
    'What is new in one calendar week (Monday to Sunday, Asia/Bangkok), by publisher: this week by default, or the week containing a given date, optionally one publisher. Use it for "what came out this week", "what did Phoenix Next release last week". Each item says whether its date is the day it was released or the day it was added to the catalog.',
  list_publishers:
    'List the publishers in the catalog with how many series each has, optionally filtered by part of a name. Use it for "which publishers do you have", to check a publisher\'s exact name, or to get a publisher id for a /search link.',
  my_shelf:
    'The signed-in visitor\'s own shelf: how many items they own and have on their wishlist, how many series, and their most recently added items. When the visitor is signed out it returns signed_in: false; then invite them to sign in and do not guess. Use it for "what do I have", "how many books do I own", "what is on my wishlist". For one specific title use check_availability instead.',
  open_page:
    'Offer the visitor a page of the site as a button under the reply, or open it for them. Use it whenever a page answers the question better than text (a series page, a search with filters applied, New this week, their collection). Set auto to true only when the visitor asked to be taken somewhere. Only the listed app paths are accepted; an error result means the path was refused: correct it or leave the button out, and never mention the refusal to the visitor.',
  find_by_description:
    'Find a book the visitor cannot name ("I can\'t remember the title", "จำชื่อเรื่องไม่ได้") from what they remember of it: what is on the cover ("the one with a blonde girl sitting on a sofa", "ปกเป็นผู้ชายถือดาบ") or what the story is about. Searches cover descriptions and synopses and returns up to 6 possible volumes, shown to the visitor as cards with their covers. The matches are guesses: present them as possible matches and ask the visitor to confirm by the cover. Use it whenever the visitor describes a book instead of naming it. Do not use it when they give a title (search_catalog, check_availability).',
}

/** Tools that exist only when the entry provides what they need. */
export interface ToolFeatures {
  /** A description index is loaded: offer find_by_description. */
  describe?: boolean
}
const OPTIONAL_TOOLS: Partial<Record<ToolName, keyof ToolFeatures>> = { find_by_description: 'describe' }

/** The tools in a provider-neutral shape: name, description and the JSON Schema of the input. */
export function toolSpecs(features: ToolFeatures = {}): ToolSpec[] {
  const offered = (Object.keys(SCHEMAS) as ToolName[]).filter((name) => {
    const needs = OPTIONAL_TOOLS[name]
    return !needs || features[needs] === true
  })
  return offered.map((name) => ({ name, description: DESCRIPTIONS[name], schema: SCHEMAS[name] as Record<string, unknown> }))
}

/** The same tools as the Anthropic Messages API takes them (strict, inputs streamed eagerly). */
export function toolDefinitions(eagerInput = true, features: ToolFeatures = {}): BetaTool[] {
  return toolSpecs(features).map((spec) => ({
    name: spec.name,
    description: spec.description,
    strict: true,
    ...(eagerInput ? { eager_input_streaming: true } : {}),
    input_schema: spec.schema as BetaTool['input_schema'],
  }))
}

const typesOf = (schema: Schema): string[] => {
  if (schema.anyOf) return schema.anyOf.flatMap(typesOf)
  return schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type]
}
const enumOf = (schema: Schema): unknown[] | null => schema.enum ?? schema.anyOf?.map((s) => s.enum).find(Boolean) ?? null
const BLANK = new Set(['', 'null', 'none', 'undefined', 'n/a', 'any'])

/**
 * Small local models leave out fields they consider empty, write numbers as text and "null" as a word.
 * This puts such an input back into the shape the schema asks for where the meaning is not in doubt;
 * anything else is left alone, so checkInput still refuses it. Used only by providers that ask for it.
 */
export function repairInput(schema: Schema, value: unknown): unknown {
  const types = typesOf(schema)
  const nullable = types.includes('null')
  if (value === undefined) return nullable ? null : types.includes('array') ? [] : types.includes('boolean') ? false : undefined
  if (typeof value === 'string') {
    const word = value.trim().toLowerCase()
    if (nullable && BLANK.has(word)) return null
    const options = enumOf(schema)
    if (options) {
      const wanted = word.replace(/[\s-]+/g, '_')
      const hit = options.find((o) => typeof o === 'string' && o.toLowerCase() === wanted)
      if (hit !== undefined) return hit
    }
    if (!types.includes('string')) {
      if (types.includes('number') && word !== '' && Number.isFinite(Number(word))) return Number(word)
      if (types.includes('boolean') && (word === 'true' || word === 'false')) return word === 'true'
      if (types.includes('array') || types.includes('object')) {
        try {
          return repairInput(schema, JSON.parse(value))
        } catch {
          return types.includes('array') ? (value.trim() ? [value] : []) : value
        }
      }
    }
    return value
  }
  if (value === null) return nullable ? null : types.includes('array') ? [] : value
  if (typeof value === 'number' && !types.includes('number') && types.includes('string')) return String(value)
  if (Array.isArray(value)) return schema.items ? value.map((v) => repairInput(schema.items as Schema, v)) : value
  if (typeof value === 'object' && schema.properties) {
    const out: Record<string, unknown> = {}
    for (const [key, s] of Object.entries(schema.properties)) {
      const v = repairInput(s, (value as Record<string, unknown>)[key])
      if (v !== undefined) out[key] = v
    }
    return out
  }
  return value
}

// ---------------------------------------------------------------------------
// Cards and item shapes
// ---------------------------------------------------------------------------
const shelfOf = (ctx: ToolContext, status: ShelfStatus | null | undefined): { shelf?: 'owned' | 'wishlist' | null } =>
  ctx.userId ? { shelf: status === 'owned' ? 'owned' : status === 'want' ? 'wishlist' : null } : {}

const editionOf = (edition: string | null | undefined) => (edition && edition !== 'regular' ? edition : null)

const PERSON_PARAM: Record<string, string> = { author: 'authors', illustrator: 'illustrators', translator: 'translators' }

function bookCard(
  ctx: ToolContext,
  b: {
    id: string
    title: string
    /** Goes on the card: turning down a volume must be able to keep its whole series out of the next picks. */
    series_id?: string | null
    series_title?: string | null
    volume_number?: number | null
    edition_type?: string | null
    publisher_name?: string | null
    item_type?: string | null
    publication_date?: string | null
    cover_url?: string | null
  },
  status: ShelfStatus | null | undefined,
): ChatCard {
  return {
    kind: 'book',
    id: b.id,
    title: b.title,
    subtitle: b.series_title && b.series_title !== b.title ? b.series_title : null,
    volume: num(b.volume_number),
    edition: editionOf(b.edition_type),
    publisher: b.publisher_name ?? null,
    itemType: b.item_type ?? null,
    releaseDate: isoDay(b.publication_date),
    coverUrl: b.cover_url ?? null,
    path: `/book/${b.id}`,
    ...(b.series_id ? { seriesId: b.series_id } : {}),
    ...shelfOf(ctx, status),
  }
}

/** released: true / false from the catalog's date; null when the catalog has no date for the book. */
const released = (ctx: ToolContext, date: string | null) => (date ? date <= ctx.today : null)

function bookItem(ctx: ToolContext, b: BookRow, statuses: Record<string, ShelfStatus>) {
  const date = isoDay(b.publication_date)
  return compact({
    id: b.id,
    title: clip(b.title, 140),
    volume: num(b.volume_number),
    edition: editionOf(b.edition_type),
    edition_notes: clip(b.edition_notes, 140),
    release_date: date,
    released: released(ctx, date),
    my_status: ctx.userId ? (statuses[b.id] === 'want' ? 'wishlist' : (statuses[b.id] ?? 'none')) : null,
    path: `/book/${b.id}`,
  })
}

// ---------------------------------------------------------------------------
// search_catalog
// ---------------------------------------------------------------------------
interface SearchInput {
  query: string
  publisher: string | null
  item_type: string | null
  genre: string | null
  status: string | null
}

/** Stand-in for search_series when it times out: the best matching volumes, collapsed to their series. */
function groupBooks(rows: SearchRow[]): SeriesHitRow[] {
  const seen = new Map<string, SeriesHitRow>()
  for (const r of rows) {
    if (r.kind !== 'book' || !r.series_id) continue
    const hit = seen.get(r.series_id)
    if (hit) hit.match_count++
    else {
      seen.set(r.series_id, {
        series_id: r.series_id,
        title: r.series_title ?? r.title,
        original_title: null,
        series_type: r.item_type,
        completion_status: r.completion_status,
        publisher_name: r.publisher_name,
        cover_url: r.image_url,
        best_book_id: r.id,
        best_volume: num(r.volume_number),
        best_edition_type: r.edition_type,
        best_is_volume_hit: false,
        match_count: 1,
        score: Number(r.score),
      })
    }
  }
  return [...seen.values()]
}

function seriesItem(h: SeriesHitRow, o: SeriesOverviewRow | undefined) {
  return compact({
    id: h.series_id,
    title: clip(h.title, 140),
    original_title: clip(h.original_title ?? o?.original_title, 140),
    type: h.series_type,
    status: h.completion_status,
    publisher: h.publisher_name,
    regular_volumes: o ? o.regular_volume_count : null,
    special_editions: o && o.special_volume_count > 0 ? o.special_volume_count : null,
    genres: o?.genre_names.slice(0, 5),
    authors: o?.author_names.slice(0, 3),
    latest_release: isoDay(o?.latest_publication_date),
    matched_volume: h.best_is_volume_hit && h.best_book_id ? { volume: num(h.best_volume), book_id: h.best_book_id, path: `/book/${h.best_book_id}` } : null,
    path: `/series/${h.series_id}`,
  })
}

/** What the model is told when the tool searched for a corrected spelling by itself. */
const correctedNote = (asked: string, used: string) =>
  `Nothing matched "${clip(asked, 60)}" as written, so the closest catalog title was searched instead: "${clip(used, 100)}". Tell the visitor which title you looked up, in case they meant another.`

/** search_catalog, and once more with the closest catalog title when the spelling found nothing. */
async function searchCatalog(input: SearchInput, ctx: ToolContext): Promise<ToolOutcome> {
  const first = await searchCatalogOnce(input, ctx)
  const match = (first.result as { match?: string } | null)?.match
  if (!ctx.titles || first.isError || match === 'browse') return first
  const m = /^(.*?)(\s+\d{1,3})?$/.exec(clip(input.query, 100) ?? '')
  const series = (first.result as { series?: { title?: string; original_title?: string }[] }).series ?? []
  const named = (s: { title?: string; original_title?: string }) => [s.title, s.original_title].some((t) => t && fold(t).startsWith(fold(m?.[1] ?? '')))
  // A good match on a word inside other titles still gives way to the title that is meant (see check_availability).
  const suggestion = !m || m[1].length < 3 ? null : match !== 'good' ? ctx.titles.suggest(m[1]) : series.some(named) ? null : ctx.titles.heard(m[1])
  if (!suggestion) return first
  const second = await searchCatalogOnce({ ...input, query: suggestion.search + (m?.[2] ?? '') }, ctx)
  if ((second.result as { match?: string } | null)?.match !== 'good') return first
  return { ...second, result: { searched_instead: correctedNote(m?.[1] ?? input.query, suggestion.title), ...(second.result as Record<string, unknown>) } }
}

async function searchCatalogOnce(input: SearchInput, ctx: ToolContext): Promise<ToolOutcome> {
  const q = clip(input.query, 100) ?? ''
  const pub = await resolvePublisher(ctx, input.publisher)
  if (pub.error) return pub.error
  const gen = await resolveGenres(ctx, input.genre ? [input.genre] : [])
  if (gen.error) return gen.error
  const filters: SearchFilters = {}
  if (pub.row) filters.publisherIds = [pub.row.id]
  if (gen.rows.length) filters.genreIds = gen.rows.map((g) => g.id)
  if (input.item_type) filters.itemTypes = [input.item_type]
  if (input.status) filters.statuses = [input.status]
  const hasFilters = Object.keys(filters).length > 0
  if (q.length < 2 && !hasFilters) return fail('The query needs at least two characters, or at least one filter.')

  const [s, b] = await Promise.allSettled([ctx.db.searchSeries(q, filters, MAX_ITEMS), ctx.db.searchBooks(q, filters, 24)])
  for (const r of [s, b]) if (r.status === 'rejected' && !isTimeout(r.reason)) throw r.reason
  if (s.status === 'rejected' && b.status === 'rejected') throw s.reason
  const rows = b.status === 'fulfilled' ? b.value : []
  const hits = (s.status === 'fulfilled' ? s.value : groupBooks(rows)).slice(0, MAX_ITEMS)

  const overviews = hits.length ? await soft(ctx.db.seriesOverviews(hits.map((h) => h.series_id)), []) : []
  const byId = new Map(overviews.map((o) => [o.id, o]))

  const bookRows = rows.filter((r) => r.kind === 'book')
  const merchRows = rows.filter((r) => r.kind === 'merchandise').slice(0, 3)
  const peopleRows = rows
    .filter((r) => r.kind in PERSON_PARAM)
    .sort((x, y) => Number(y.score) - Number(x.score))
    .slice(0, 3)
  const publisherRows = rows.filter((r) => r.kind === 'publisher').slice(0, 3)

  const browsing = q.length < 2
  const top = hits[0]
  const match = !top ? 'none' : browsing ? 'browse' : strength(top) >= GOOD_MATCH ? 'good' : 'closest'

  const cards: ChatCard[] = []
  if (top?.best_is_volume_hit && top.best_book_id) {
    const row = bookRows.find((r) => r.id === top.best_book_id)
    cards.push(
      bookCard(
        ctx,
        {
          id: top.best_book_id,
          title: row?.title ?? top.title,
          series_id: top.series_id,
          series_title: top.title,
          volume_number: top.best_volume,
          edition_type: top.best_edition_type,
          publisher_name: top.publisher_name,
          item_type: top.series_type,
          cover_url: row?.image_url ?? top.cover_url,
        },
        row?.my_status,
      ),
    )
  }
  const creator = match === 'good' ? onlyACreator(hits.flatMap((h) => [h.title, h.original_title]), peopleRows.map((p) => p.title), q) : null
  const shown = match === 'good' ? hits.filter((h) => strength(h) >= GOOD_MATCH).slice(0, 6) : match === 'closest' ? hits.slice(0, 3) : hits.slice(0, 6)
  for (const h of shown) {
    cards.push(seriesCard({ ...h, id: h.series_id, volumes: byId.get(h.series_id)?.regular_volume_count ?? null }))
  }
  if (!hits.length) {
    for (const p of peopleRows) {
      cards.push({ kind: 'person', id: p.id, title: p.title, subtitle: p.kind, path: `/search?${PERSON_PARAM[p.kind]}=${p.id}` })
    }
    for (const p of publisherRows.slice(0, 2)) cards.push({ kind: 'publisher', id: p.id, title: p.title, path: `/search?publishers=${p.id}` })
    for (const m of merchRows) {
      cards.push({ kind: 'merch', id: m.id, title: m.title, subtitle: m.series_title, coverUrl: m.image_url, path: `/merch/${m.id}`, ...shelfOf(ctx, m.my_status) })
    }
  }

  const result = compact({
    match,
    title_found: creator ? false : null,
    note:
      creator
        ? `No title in the catalog is called "${clip(q, 60)}": these are books by a creator of that name (${clip(creator, 60)}). If a title was asked for, say first that it is not in the catalog.`
        : match === 'closest'
        ? 'Nothing matched well. These are only the closest titles; they may not be what was asked for.'
        : match === 'none'
          ? 'Nothing in the catalog matched.'
          : s.status === 'rejected'
            ? 'The series search timed out; these series are grouped from the best matching volumes and may be incomplete.'
            : null,
    filters: compact({ publisher: pub.row?.name, genre: gen.rows[0]?.name, item_type: input.item_type, status: input.status }),
    total_series: num(s.status === 'fulfilled' ? s.value[0]?.total_series : null),
    series: hits.map((h) => seriesItem(h, byId.get(h.series_id))),
    volumes_note: bookRows.length ? 'Only the first few matches: not how many volumes there are, nor which is the latest. For those use regular_volumes or check_availability.' : null,
    volumes: bookRows.slice(0, 4).map((r) =>
      compact({
        id: r.id,
        title: clip(r.title, 140),
        series: clip(r.series_title, 100),
        series_id: r.series_id,
        volume: num(r.volume_number),
        edition: editionOf(r.edition_type),
        publisher: r.publisher_name,
        my_status: ctx.userId ? (r.my_status === 'want' ? 'wishlist' : (r.my_status ?? 'none')) : null,
        path: `/book/${r.id}`,
      }),
    ),
    merchandise: merchRows.map((m) => compact({ id: m.id, title: clip(m.title, 140), series: clip(m.series_title, 100), path: `/merch/${m.id}` })),
    creators: peopleRows.map((p) => compact({ id: p.id, name: clip(p.title, 100), role: p.kind, books: num(p.subtitle), path: `/search?${PERSON_PARAM[p.kind]}=${p.id}` })),
    publishers: publisherRows.map((p) => compact({ id: p.id, name: p.title, series: num(p.subtitle), path: `/search?publishers=${p.id}` })),
  })
  return { result, cards }
}

// ---------------------------------------------------------------------------
// get_series
// ---------------------------------------------------------------------------
function shelfSummary(ctx: ToolContext, books: BookRow[], statuses: Record<string, ShelfStatus>) {
  if (!ctx.userId) return { signed_in: false }
  const pick = (status: ShelfStatus) => books.filter((b) => statuses[b.id] === status)
  const describe = (list: BookRow[]) => {
    const regular = list.filter((b) => b.edition_type === 'regular' && b.volume_number !== null).map((b) => Number(b.volume_number))
    const other = list.length - regular.length
    return compact({ count: list.length, regular_volumes: regular.length ? ranges(regular) : null, other_editions: other || null })
  }
  return { signed_in: true, owned: describe(pick('owned')), wishlist: describe(pick('want')) }
}

async function getSeries(input: { series_id: string; focus: string }, ctx: ToolContext): Promise<ToolOutcome> {
  if (!isUuid(input.series_id)) return fail('series_id must be an id (uuid) from a tool result or the page context. Search by title first.')
  const [overviews, books] = await Promise.all([ctx.db.seriesOverviews([input.series_id]), ctx.db.seriesBooks(input.series_id)])
  const o = overviews[0]
  if (!o) return { result: { found: false, note: 'No series with this id is in the catalog.' } }
  const statuses = ctx.userId ? await soft(ctx.db.shelfStatuses(books.map((b) => b.id)), {}) : {}

  const regular = books.filter((b) => b.edition_type === 'regular')
  const numbered = regular.filter((b) => b.volume_number !== null)
  const specials = books.filter((b) => b.edition_type !== 'regular')
  const latest = [...numbered].sort((x, y) => Number(y.volume_number) - Number(x.volume_number)).slice(0, MAX_ITEMS)
  const latestShown = latest.length ? latest : regular.slice(-MAX_ITEMS).reverse()
  const specialsShown = [...specials].sort((x, y) => Number(y.volume_number ?? -1) - Number(x.volume_number ?? -1)).slice(0, MAX_ITEMS)

  const card = (b: BookRow) => bookCard(ctx, { ...b, series_title: o.title, publisher_name: o.publisher_name }, statuses[b.id])
  const cards: ChatCard[] =
    input.focus === 'special_editions' && specialsShown.length
      ? specialsShown.map(card)
      : input.focus === 'latest_volumes' && latestShown.length
        ? latestShown.slice(0, 4).map(card)
        : [seriesCard({ ...o, volumes: o.regular_volume_count })]

  // Most series have no description of their own: the first volumes' synopsis tells what it is about.
  const description = prose(o.description)
  const firsts = description ? [] : await Promise.all((regular.length ? regular : books).slice(0, 3).map((b) => soft(ctx.db.book(b.id), null)))
  const told = firsts.find((b) => prose(b?.synopsis ?? null))

  const result = compact({
    found: true,
    id: o.id,
    title: clip(o.title, 140),
    original_title: clip(o.original_title, 140),
    type: o.series_type,
    status: o.completion_status,
    publisher: o.publisher_name,
    publisher_id: o.publisher_id,
    genres: o.genre_names.slice(0, MAX_ITEMS),
    authors: o.author_names.slice(0, 4),
    illustrators: o.illustrator_names.slice(0, 4),
    translators: o.translator_names.slice(0, 4),
    description,
    synopsis: told ? prose(told.synopsis) : null,
    synopsis_of: told ? clip(told.title, 140) : null,
    no_synopsis: !description && !told ? 'The catalog has no synopsis for this series: never tell its story.' : null,
    regular_volumes: compact({
      count: regular.length,
      numbers: numbered.length ? ranges(numbered.map((b) => Number(b.volume_number))) : null,
      latest: latestShown.map((b) => bookItem(ctx, b, statuses)),
    }),
    special_editions: compact({
      count: specials.length,
      shown: specialsShown.map((b) => bookItem(ctx, b, statuses)),
      note: specials.length > specialsShown.length ? `Only ${specialsShown.length} of ${specials.length} are listed here; the series page shows all.` : null,
    }),
    merchandise_items: o.merchandise_count || null,
    my_shelf: shelfSummary(ctx, books, statuses),
    path: `/series/${o.id}`,
  })
  const genres = o.genre_names.slice(0, 3).join(', ')
  const by = o.author_names.slice(0, 2).join(', ')
  const none = !ctx.askedPlot || description || told
    ? undefined
    : ctx.lang === 'th'
      ? `แคตตาล็อกยังไม่มีเรื่องย่อของ "${o.title}" เลยเล่าเนื้อเรื่องให้ไม่ได้${genres ? ` บอกได้แค่ว่าเป็นแนว ${genres}` : ''}${by ? ` ผู้แต่งคือ ${by}` : ''}${o.publisher_name ? ` สำนักพิมพ์ ${o.publisher_name}` : ''}`
      : `The catalog has no synopsis for "${o.title}", so I cannot tell you its story.${genres ? ` Its genres: ${genres}.` : ''}${by ? ` By ${by}.` : ''}${o.publisher_name ? ` Published by ${o.publisher_name}.` : ''}`
  const said = ctx.askedWho ? whoMade(o, ctx.lang) : none
  return { result, cards, ...(said ? { say: said } : {}) }
}

/** The names the catalog has, as it has them. A small model adds a nationality, or a name where there is none. */
function whoMade(o: SeriesOverviewRow, lang: Lang): string {
  const by = o.author_names.slice(0, 4).join(', ')
  const art = o.illustrator_names.filter((n) => !o.author_names.includes(n)).slice(0, 3).join(', ')
  if (lang === 'th') {
    if (!by && !art) return `แคตตาล็อกไม่ได้ระบุชื่อผู้แต่งของ "${o.title}" เลยไม่อยากเดา${o.publisher_name ? ` ฉบับไทยเป็นของสำนักพิมพ์ ${o.publisher_name}` : ''}`
    return `"${o.title}"${by ? ` แคตตาล็อกระบุผู้แต่งว่า ${by}` : ''}${art ? ` ผู้วาดว่า ${art}` : ''}${o.publisher_name ? ` ฉบับไทยเป็นของสำนักพิมพ์ ${o.publisher_name}` : ''}`
  }
  if (!by && !art) return `The catalog does not name the author of "${o.title}", and I would rather not guess.${o.publisher_name ? ` The Thai edition is published by ${o.publisher_name}.` : ''}`
  return `For "${o.title}" the catalog lists ${[by && `${by} as author`, art && `${art} as illustrator`].filter(Boolean).join(' and ')}.${o.publisher_name ? ` The Thai edition is published by ${o.publisher_name}.` : ''}`
}

// ---------------------------------------------------------------------------
// get_book
// ---------------------------------------------------------------------------
async function getBook(input: { book_id: string }, ctx: ToolContext): Promise<ToolOutcome> {
  if (!isUuid(input.book_id)) return fail('book_id must be an id (uuid) from a tool result or the page context. Search by title first.')
  const book = await ctx.db.book(input.book_id)
  if (!book) return { result: { found: false, note: 'No book with this id is in the catalog.' } }

  // Siblings: the special editions of a regular volume, or the regular volume (and its other editions) of a special one.
  let siblings: BookRow[] = []
  if (book.edition_type === 'regular') siblings = await soft(ctx.db.editionsOf(book.id), [])
  else if (book.regular_book_id) {
    const [regularBook, others] = await Promise.all([soft(ctx.db.book(book.regular_book_id), null), soft(ctx.db.editionsOf(book.regular_book_id), [])])
    siblings = [...(regularBook ? [regularBook] : []), ...others.filter((e) => e.id !== book.id)]
  }
  const total = siblings.length
  siblings = siblings.slice(0, MAX_ITEMS)
  const statuses = ctx.userId ? await soft(ctx.db.shelfStatuses([book.id, ...siblings.map((e) => e.id)]), {}) : {}
  const date = isoDay(book.publication_date)

  const result = compact({
    found: true,
    id: book.id,
    title: clip(book.title, 160),
    series: clip(book.series_title, 140),
    series_id: book.series_id,
    volume: num(book.volume_number),
    type: book.item_type,
    edition: book.edition_type,
    edition_notes: clip(book.edition_notes, 200),
    included_items: (book.bonus_items ?? []).slice(0, MAX_ITEMS).map((x) => clip(x, 100)),
    publisher: book.publisher_name,
    release_date: date,
    released: released(ctx, date),
    price: book.price !== null && book.price !== undefined ? `${num(book.price)} ${book.currency ?? ''}`.trim() : null,
    isbn: book.isbn,
    pages: num(book.page_count),
    authors: book.authors.slice(0, 4),
    illustrators: book.illustrators.slice(0, 4),
    translators: book.translators.slice(0, 4),
    synopsis: prose(book.synopsis),
    my_status: ctx.userId ? (statuses[book.id] === 'want' ? 'wishlist' : (statuses[book.id] ?? 'none')) : null,
    other_editions: siblings.map((e) => bookItem(ctx, e, statuses)),
    other_editions_note: total > siblings.length ? `${total} in all; the book page shows the rest.` : null,
    path: `/book/${book.id}`,
  })
  const withSeries = (b: BookRow) => bookCard(ctx, { ...b, series_title: book.series_title, publisher_name: book.publisher_name }, statuses[b.id])
  return { result, cards: [withSeries(book), ...siblings.slice(0, 3).map(withSeries)] }
}

// ---------------------------------------------------------------------------
// check_availability
// ---------------------------------------------------------------------------
async function checkAvailability(input: { title: string | null; series_id: string | null; volume: number | null }, ctx: ToolContext): Promise<ToolOutcome> {
  let seriesId: string | null = null
  let others: SeriesHitRow[] = []
  let corrected: string | null = null
  let side = false
  let lookedUp: string | null = null
  const title = clip(input.title, 100)

  if (input.series_id) {
    if (!isUuid(input.series_id)) return fail('series_id must be an id (uuid). Pass the title instead when the id is not known.')
    seriesId = input.series_id
  } else {
    if (!title || title.length < 2) return fail('Give the title (at least two characters) or a series_id.')
    let hits: SeriesHitRow[]
    try {
      hits = await ctx.db.searchSeries(title, {}, 5)
    } catch (e) {
      if (!isTimeout(e)) throw e
      hits = groupBooks(await ctx.db.searchBooks(title, {}, 24))
    }
    let good = hits.filter((h) => strength(h) >= GOOD_MATCH || hasEveryWord(h.title, title))
    if (good.length && onlyACreator(good.flatMap((h) => [h.title, h.original_title]), [title], title)) {
      // No title has the words: is it an alias the search knows, or the name of whoever made these?
      const people = (await soft(ctx.db.searchBooks(title, {}, 24), [])).filter((r) => r.kind in PERSON_PARAM).map((r) => r.title)
      const creator = onlyACreator([], people, title)
      if (creator) {
        return {
          result: {
            in_catalog: false,
            note: `No title in the catalog is called "${clip(title, 60)}". The name only matches a creator, ${clip(creator, 60)}, whose books are other works. Say the title is not in the catalog; mention the creator only as someone with the same name.`,
          },
          cards: [],
        }
      }
    }
    // "นารูโตะ" is a word of "เรนเงะกับนารูโตะ", but NARUTO is what it names.
    const starts = good.some((h) => [h.title, h.original_title].some((t) => t && fold(t).startsWith(fold(title))))
    const byEar = good.length && !starts ? (ctx.titles?.heard(title) ?? null) : null
    if ((!good.length || byEar) && ctx.titles) {
      // A misspelt title ("freiren"): look for the closest catalog title before giving up.
      const suggestion = byEar ?? ctx.titles.suggest(title)
      if (suggestion) {
        const again = await soft(ctx.db.searchSeries(suggestion.search, {}, 5), [])
        const better = again.filter((h) => strength(h) >= GOOD_MATCH)
        if (better.length) {
          good = better
          corrected = better.find((h) => h.series_id === suggestion.id)?.title ?? better[0].title
          lookedUp = suggestion.search
        }
      }
    }
    if (!good.length) {
      const closest = hits.slice(0, 3)
      return {
        result: compact({
          in_catalog: false,
          note: closest.length
            ? 'No title in the catalog matches well. The closest titles are listed; they may be different works. Another spelling or the title in another language may still find it.'
            : 'Nothing in the catalog matches this title. Another spelling or the title in another language may still find it.',
          closest: closest.map((h) => compact({ id: h.series_id, title: clip(h.title, 140), type: h.series_type, publisher: h.publisher_name, path: `/series/${h.series_id}` })),
        }),
        cards: closest.map((h) => seriesCard({ ...h, id: h.series_id })),
      }
    }
    // Fan books and preludes carry the name of the series and rank beside it: the series itself is what was asked for.
    const rows = new Map((await soft(ctx.db.seriesOverviews(good.map((h) => h.series_id)), [])).map((o) => [o.id, o]))
    // By the words searched for, not the title they were found through: that one may be an art book or a prelude.
    const main = mainSeries(good, rows, lookedUp ?? title)
    side = isSideBook(main, rows.get(main.series_id), lookedUp ?? title)
    if (corrected) corrected = main.title
    seriesId = main.series_id
    others = good.filter((h) => h !== main).slice(0, 3)
  }

  const [overviews, books] = await Promise.all([ctx.db.seriesOverviews([seriesId]), ctx.db.seriesBooks(seriesId)])
  const o = overviews[0]
  if (!o) return { result: { in_catalog: false, note: 'No series with this id is in the catalog.' } }
  const statuses = ctx.userId ? await soft(ctx.db.shelfStatuses(books.map((b) => b.id)), {}) : {}

  const regular = books.filter((b) => b.edition_type === 'regular' && b.volume_number !== null)
  const latest = regular.length ? regular.reduce((x, y) => (Number(y.volume_number) > Number(x.volume_number) ? y : x)) : null
  const card = (b: BookRow) => bookCard(ctx, { ...b, series_title: o.title, publisher_name: o.publisher_name }, statuses[b.id])
  const cards: ChatCard[] = []

  let asked: Record<string, unknown> | null = null
  if (input.volume !== null && input.volume !== undefined) {
    const same = books.filter((b) => b.volume_number !== null && Number(b.volume_number) === input.volume)
    const regularBook = same.find((b) => b.edition_type === 'regular') ?? null
    const specials = books.filter((b) => b.edition_type !== 'regular' && (same.includes(b) || (regularBook !== null && b.regular_book_id === regularBook.id)))
    const shownSpecials = specials.slice(0, 4)
    asked = compact({
      volume: input.volume,
      in_catalog: same.length > 0 || specials.length > 0,
      regular_edition: regularBook ? bookItem(ctx, regularBook, statuses) : null,
      special_editions: shownSpecials.map((b) => bookItem(ctx, b, statuses)),
      note:
        same.length === 0 && specials.length === 0
          ? `Volume ${input.volume} is not in the catalog. That means Book Shelf has no record of a Thai release yet; it is not proof that none exists.`
          : null,
    })
    if (regularBook) cards.push(card(regularBook))
    for (const b of shownSpecials.slice(0, regularBook ? 2 : 3)) cards.push(card(b))
  }
  if (!cards.length) {
    cards.push(seriesCard({ ...o, volumes: o.regular_volume_count }))
    if (latest) cards.push(card(latest))
  }

  const result = compact({
    in_catalog: true,
    side_book: side ? `This is a side book of ${title} (a prelude, guide or special), not the main series, which the catalog does not have under this name. Say so first; its volumes are not the volumes of the main series.` : null,
    searched_instead: corrected && title ? correctedNote(title, corrected) : null,
    series: compact({ id: o.id, title: clip(o.title, 140), original_title: clip(o.original_title, 140), type: o.series_type, publisher: o.publisher_name, status: o.completion_status, path: `/series/${o.id}` }),
    // Named or said to be missing: with neither, a small model fills the author in from memory.
    authors: o.author_names.length ? o.author_names.slice(0, 5) : 'The catalog does not name the author. Say that if asked; never give a name.',
    regular_volumes_in_catalog: books.filter((b) => b.edition_type === 'regular').length,
    special_editions_in_catalog: books.filter((b) => b.edition_type !== 'regular').length || null,
    latest_volume: latest ? bookItem(ctx, latest, statuses) : null,
    asked_volume: asked,
    my_shelf: shelfSummary(ctx, books, statuses),
    other_matches: others.map((h) => compact({ id: h.series_id, title: clip(h.title, 140), type: h.series_type, publisher: h.publisher_name, path: `/series/${h.series_id}` })),
  })
  return { result, cards }
}

// ---------------------------------------------------------------------------
// new_releases
// ---------------------------------------------------------------------------
async function newReleases(input: { week: string | null; publisher: string | null }, ctx: ToolContext): Promise<ToolOutcome> {
  if (input.week !== null && !parseIsoDate(input.week)) return fail('week must be a date written yyyy-mm-dd, or null for this week.')
  const pub = await resolvePublisher(ctx, input.publisher)
  if (pub.error) return pub.error
  const thisWeek = mondayOf(ctx.today)
  let week = mondayOf(input.week ?? ctx.today)
  const future = week > thisWeek
  if (future) week = thisWeek

  const all = await ctx.db.newBooks(week, pub.row ? 60 : 6)
  if (all === null) return fail('The "New this week" list is not available on this site yet.')
  const rows = pub.row ? all.filter((r) => r.publisher_id === pub.row!.id) : all

  // Publisher totals come with every row; keep one per publisher, biggest first.
  const totals = new Map<string, { name: string; books: number; series: number }>()
  for (const r of rows) {
    const key = r.publisher_id ?? ''
    if (!totals.has(key)) totals.set(key, { name: r.publisher_name ?? 'Other publishers', books: Number(r.publisher_book_count), series: Number(r.publisher_series_count) })
  }
  const publishers = [...totals.values()].sort((x, y) => y.books - x.books)

  // One publisher: its first rows. All publishers: take turns, so one big publisher does not fill the list.
  let picked: NewBooksRow[] = []
  if (pub.row) picked = rows.slice(0, MAX_ITEMS)
  else {
    const queues = new Map<string, NewBooksRow[]>()
    for (const r of rows) {
      const key = r.publisher_id ?? ''
      queues.set(key, [...(queues.get(key) ?? []), r])
    }
    while (picked.length < MAX_ITEMS && [...queues.values()].some((q) => q.length)) {
      for (const q of queues.values()) {
        const next = q.shift()
        if (next && picked.length < MAX_ITEMS) picked.push(next)
      }
    }
  }

  const single = (r: NewBooksRow) => Number(r.book_count) === 1
  const pathOf = (r: NewBooksRow) => (single(r) ? `/book/${r.first_book_id}` : `/series/${r.series_id}`)
  const isRelease = (r: NewBooksRow) => (r.date_kind ?? '').startsWith('released')
  const cards = picked.map((r): ChatCard => {
    if (!single(r)) return seriesCard({ id: r.series_id, title: r.series_title, publisher_name: r.publisher_name, series_type: r.series_type, cover_url: r.cover_url })
    return {
      kind: 'book',
      id: r.first_book_id,
      title: r.series_title,
      volume: Number(r.regular_count) === 1 && r.volumes.length === 1 ? Number(r.volumes[0]) : null,
      edition: Number(r.special_count) === 1 ? 'special' : null,
      publisher: r.publisher_name,
      itemType: r.series_type,
      releaseDate: isRelease(r) ? isoDay(r.latest_on) : null,
      coverUrl: r.cover_url,
      path: pathOf(r),
      seriesId: r.series_id,
    }
  })

  const totalBooks = publishers.reduce((n, p) => n + p.books, 0)
  const totalSeries = publishers.reduce((n, p) => n + p.series, 0)
  const page = `/new?week=${week}${pub.row ? `&publisher=${pub.row.id}` : ''}`
  const result = compact({
    week: `${week} to ${addDays(week, 6)}`,
    is_current_week: week === thisWeek,
    note: future
      ? 'The week asked for has not started; this is the current week. The catalog lists nothing ahead of time.'
      : !rows.length
        ? pub.row
          ? `Nothing new from ${pub.row.name} is recorded for this week.`
          : 'Nothing new is recorded for this week yet.'
        : null,
    books: totalBooks || null,
    series: totalSeries || null,
    publishers: publishers.slice(0, 12).map((p) => `${p.name}: ${p.books} book${p.books === 1 ? '' : 's'}`),
    more_publishers: publishers.length > 12 ? publishers.length - 12 : null,
    items: picked.map((r) =>
      compact({
        title: clip(r.series_title, 140),
        series_id: r.series_id,
        type: r.series_type,
        publisher: r.publisher_name,
        volumes: r.volumes.length ? ranges(r.volumes.map(Number)) : null,
        books: Number(r.book_count),
        special_editions: Number(r.special_count) || null,
        [isRelease(r) ? 'released_on' : 'added_to_catalog_on']: isoDay(r.latest_on),
        date_is_month_only: r.date_kind === 'released_month' ? true : null,
        new_series: r.is_new_series ? true : null,
        path: pathOf(r),
      }),
    ),
    not_listed_here: totalSeries > picked.length ? `${totalSeries - picked.length} more series; the page shows all of them.` : null,
    page,
  })
  return { result: { ...result, items: result.items ?? [] }, cards }
}

// ---------------------------------------------------------------------------
// list_publishers, my_shelf, open_page
// ---------------------------------------------------------------------------
async function listPublishers(input: { name: string | null }, ctx: ToolContext): Promise<ToolOutcome> {
  const all = (await ctx.db.publishers()).filter((p) => p.series_count > 0)
  const w = input.name ? fold(input.name) : ''
  const matched = w ? all.filter((p) => fold(p.name).includes(w) || w.includes(fold(p.name))) : all
  const sorted = [...matched].sort((x, y) => (w ? x.name.length - y.name.length : y.series_count - x.series_count))
  const shown = sorted.slice(0, MAX_ITEMS)
  const rest = sorted.slice(MAX_ITEMS)
  const result = compact({
    total_publishers: all.length,
    matched: w ? matched.length : null,
    note: w && !matched.length ? `No publisher name contains "${clip(input.name, 60)}".` : !w ? 'Listed by number of series, largest first.' : null,
    publishers: shown.map((p) => ({ id: p.id, name: p.name, series: p.series_count, path: `/search?publishers=${p.id}` })),
    other_names: (w && !matched.length ? all : rest).map((p) => p.name).slice(0, 80),
  })
  return { result, cards: w ? shown.map((p): ChatCard => ({ kind: 'publisher', id: p.id, title: p.name, volumeCount: null, path: `/search?publishers=${p.id}` })) : [] }
}

function collectionCard(ctx: ToolContext, e: CollectionEntryRow): ChatCard {
  if (e.item_kind === 'merchandise') {
    return { kind: 'merch', id: e.item_id, title: e.title, subtitle: e.series_title, publisher: e.publisher_name, coverUrl: e.image_url, path: `/merch/${e.item_id}`, ...shelfOf(ctx, e.status) }
  }
  return bookCard(ctx, { id: e.item_id, title: e.title, series_id: e.series_id, series_title: e.series_title, volume_number: e.volume_number, edition_type: e.edition_type, publisher_name: e.publisher_name, cover_url: e.image_url }, e.status)
}

async function myShelf(input: { list: string | null }, ctx: ToolContext): Promise<ToolOutcome> {
  if (!ctx.userId) {
    return { result: { signed_in: false, note: 'The visitor is signed out, so there is no shelf to read. Invite them to log in ("Log in" at the top right); /collection opens the sign-in prompt.' } }
  }
  const wantOwned = input.list !== 'wishlist'
  const wantWish = input.list !== 'owned'
  const each = input.list ? MAX_ITEMS : 4
  const [stats, owned, wishlist] = await Promise.all([
    ctx.db.collectionStats(),
    wantOwned ? ctx.db.myCollection('owned', each) : Promise.resolve([]),
    wantWish ? ctx.db.myCollection('want', each) : Promise.resolve([]),
  ])
  const item = (e: CollectionEntryRow) =>
    compact({
      title: clip(e.title, 140),
      series: clip(e.series_title, 100),
      series_id: e.series_id,
      volume: num(e.volume_number),
      edition: editionOf(e.edition_type),
      kind: e.item_kind === 'merchandise' ? 'merchandise' : null,
      added_on: isoDay(e.created_at),
      path: e.item_kind === 'merchandise' ? `/merch/${e.item_id}` : `/book/${e.item_id}`,
    })
  const result = compact({
    signed_in: true,
    owned_count: Number(stats.owned_count),
    wishlist_count: Number(stats.want_count),
    series_collected: Number(stats.series_collected),
    series_completed: Number(stats.series_completed),
    recently_owned: owned.map(item),
    recently_wishlisted: wishlist.map(item),
    note: 'Only the most recently added items are listed. The full shelf is on /collection (tab=want for the wishlist).',
  })
  return { result, cards: [...owned, ...wishlist].slice(0, MAX_ITEMS).map((e) => collectionCard(ctx, e)) }
}

function openPage(input: { path: string; label: string; auto: boolean }): ToolOutcome {
  const check = validateAppPath(input.path)
  if (!check.ok) return fail(`Page not opened: ${check.reason}.`)
  const label = clip(input.label, 80)
  if (!label) return fail('label is empty: give the button a short text in the language of the reply.')
  return {
    result: { ok: true, path: check.path, shown_as: input.auto ? 'opened for the visitor, and kept as a button' : 'a button under the reply' },
    action: { type: 'navigate', path: check.path, label, auto: input.auto === true },
  }
}

// ---------------------------------------------------------------------------
// find_by_description
// ---------------------------------------------------------------------------
/** How many candidates the model is told about by name; the rest are cards only, so the reply cannot list them all. */
const NAMED_CANDIDATES = 2

interface DescribeInput {
  description: string | null
  cover: string | null
  story: string | null
  item_type: string | null
  genre: string | null
}

/** Why a candidate matched, in the visitor's language: shown on its card and given to the model. */
function matchReason(hit: DescribeHit, lang: Lang): string {
  const parts: string[] = []
  if (hit.coverScore > 0) {
    if (hit.coverTerms.length) parts.push(coverReason(hit.coverTerms, lang))
    else {
      const people = /^People:\s*(.+)$/im.exec(hit.row.cover ?? '')?.[1]
      parts.push(`${lang === 'th' ? 'ปก' : 'Cover'}: ${clip(people ?? hit.row.cover, 60) ?? ''}`)
    }
  }
  if (hit.storyScore > 0 && hit.snippet) parts.push(`${lang === 'th' ? 'เรื่องย่อ' : 'Synopsis'}: ${clip(hit.snippet, parts.length ? 44 : 80)}`)
  return clip(parts.join(' · '), 110) ?? (lang === 'th' ? 'ใกล้เคียงกับที่บรรยาย' : 'Close to the description')
}

/**
 * What a description search must not give back. A turned-down book is that book only, unless the refusal is about
 * its series; when the story is what is searched for, every volume tells the same one.
 */
function leftOut(ctx: ToolContext, aboutStory: boolean): string[] {
  return (ctx.rejected ?? []).flatMap((r) => [r.id, ...(r.seriesId && (aboutStory || r.reason === 'already_read' || r.reason === 'wrong_genre') ? [r.seriesId] : [])])
}

/**
 * The score of a description match, where one can be given honestly: the share of the things said about the cover
 * that this cover's description has. It is counted, not guessed. A match found by its story, or by closeness of
 * meaning alone, has nothing to count and gets none.
 */
function coverMatch(hit: DescribeHit, asked: Set<string>, lang: Lang): { match?: ChatMatch } {
  const found = hit.coverScore > 0 ? new Set(hit.coverTerms.filter((t) => asked.has(t))).size : 0
  if (asked.size < 3 || !found) return {}
  const points = Math.round((100 * found) / asked.size)
  const note = lang === 'th' ? `มี ${found} จาก ${asked.size} อย่างที่บอกเกี่ยวกับปก` : `${found} of the ${asked.size} things you said about the cover`
  return { match: { score: points, parts: [{ key: 'request', points, max: 100, note }] } }
}

async function findByDescription(input: DescribeInput, ctx: ToolContext): Promise<ToolOutcome> {
  const index = ctx.describe
  if (!index) return fail('Finding a book from a description is not available here. Ask the visitor for part of the title, an author or the publisher, and use search_catalog.')
  const description = clip(input.description, 400) ?? ''
  const cover = clip(input.cover, 200) ?? ''
  const story = clip(input.story, 200) ?? ''
  if (description.length + cover.length + story.length < 4) return fail("Give the visitor's description of the book (the cover, the story, or both).")

  const aboutStory = !cover && !describesCover(description)
  const refused = leftOut(ctx, aboutStory)
  const found = await index.search({ description, cover, story, itemType: input.item_type, genre: clip(input.genre, 40), excluded: refused })
  const statuses = ctx.userId && found.hits.length ? await soft(ctx.db.shelfStatuses(found.hits.map((h) => h.row.id)), {}) : {}

  const { info } = index
  const types = Object.keys(info.types)
  const coverage: string[] = []
  if (!info.described) coverage.push('No cover has been described yet, so this search looked at synopses and titles only: a description of a cover cannot be matched.')
  else if (info.described < info.books) {
    coverage.push(`Only ${info.described} of ${info.books} indexed books have a cover description so far (of a manga series only the first volume is described), so the right cover may be missing from this search.`)
  }
  if (!types.includes('manga')) coverage.push(`The index holds ${types.map((t) => t.replace('_', ' ')).join(' and ')} books only: manga cannot be found this way yet.`)

  const asked = new Set(aboutStory ? [] : coverTokens(cover + ', ' + thaiCoverText(description)).filter((t) => t !== 'eye' && !t.startsWith('eye:')))
  const cards = found.hits.map((h) => ({
    ...bookCard(ctx, { id: h.row.id, title: h.row.title, series_id: h.row.series_id, volume_number: h.row.volume, edition_type: h.row.edition, publisher_name: h.row.publisher, item_type: h.row.item_type, cover_url: h.row.cover_url }, statuses[h.row.id]),
    subtitle: matchReason(h, ctx.lang),
    ...coverMatch(h, asked, ctx.lang),
  }))
  // The cards say how much of the description each one has; the reply must not say more.
  const whole = cards.filter((c) => c.match?.score === 100).length
  const partly = cards.some((c) => c.match) && whole < cards.length ? ` ${whole ? `Only ${whole} of these ${cards.length} covers` : 'None of these covers'} ${whole === 1 || !whole ? 'has' : 'have'} every detail the visitor gave, so never say that all of them do.` : ''
  const [top, second] = found.hits
  const clear = !!top && (!second || top.score >= second.score * 1.35)
  const named = found.hits.slice(0, clear ? 1 : NAMED_CANDIDATES)
  const unnamed = found.hits.length - named.length
  const said = !found.hits.length && refused.length
    ? 'Nothing else fits this description besides the books the visitor already turned down. Say that you found no others that fit, not that the book is missing from the catalog, and ask one short question that would help (novel or manga, roughly when it came out, one more detail of the cover or the story). Do not suggest a title from memory.'
    : !found.hits.length
    ? 'Nothing in the index fits this description. Say so plainly, and ask one short question that would help (is it a novel or a manga, roughly when it came out, one more detail of the cover or the story). Do not suggest a title from memory.'
    : clear
      ? `A possible match, not a certain one. It fits clearly better than anything else: say it is probably this one and why, then ask the visitor to check its cover. The visitor sees it as a card with its cover${unnamed > 0 ? `, followed by ${unnamed} weaker candidates: do not list those` : ''}.`
      : `Possible matches, not certain ones. The visitor sees ${found.hits.length} cards with covers under your reply; the best ${named.length} are listed here. Do not list or link the cards. In one or two sentences say you found ${found.hits.length} that fit and what they share with the description, and ask the visitor which cover is the one.`

  const note = said + partly
  const result = compact({
    match: !found.hits.length ? 'none' : clear ? 'one_likely' : 'several_possible',
    note,
    coverage: coverage.join(' ') || null,
    cards_shown: found.hits.length || null,
    also_shown_as_cards_only: unnamed > 0 ? unnamed : null,
    candidates: named.map((h) =>
      compact({
        id: h.row.id,
        title: clip(h.row.title, 140),
        series: h.row.series_title && !h.row.title.includes(h.row.series_title) ? clip(h.row.series_title, 100) : null,
        series_id: h.row.series_id,
        volume: h.row.volume,
        type: h.row.item_type,
        edition: h.row.edition,
        publisher: h.row.publisher,
        matched: matchReason(h, ctx.lang),
        synopsis_note: h.storyScore > 0 && h.row.synopsis_from === 'volume' ? 'the synopsis is of another volume of this series' : null,
        cover_shows: h.coverScore > 0 ? clip((h.row.cover ?? '').split('\n').slice(0, 2).join(' '), 170) : null,
        path: `/book/${h.row.id}`,
      }),
    ),
  })
  // Told to say how far they match, a small model still wrote "all of them show ..." next to "none has every detail".
  const best = cards.filter((c) => c.match).sort((x, y) => y.match!.score - x.match!.score)[0]
  const th = ctx.lang === 'th'
  const say = !partly || !best
    ? undefined
    : th
      ? `เจอ ${cards.length} เล่มที่ปกใกล้เคียงกับที่บอก ${whole ? `มี ${whole} เล่มที่ตรงครบทุกอย่าง เช่น` : 'แต่ไม่มีเล่มไหนตรงครบทุกอย่าง ใกล้ที่สุดคือ'} "${best.title}"${whole ? '' : ` (${best.match!.parts[0].note})`} ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้`
      : `I found ${cards.length} books with a cover close to that. ${whole ? `${whole} of them ${whole === 1 ? 'has' : 'have'} everything you described, such as` : 'None has everything you described; the closest is'} "${best.title}"${whole ? '' : ` (${best.match!.parts[0].note})`}. Check the covers on the cards. If it is none of them, tell me one more detail.`
  return { result: { ...result, candidates: result.candidates ?? [] }, cards, ...(say ? { say } : {}) }
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------
// deno-lint-ignore no-explicit-any
const HANDLERS: Record<ToolName, (input: any, ctx: ToolContext) => Promise<ToolOutcome> | ToolOutcome> = {
  search_catalog: searchCatalog,
  get_series: getSeries,
  get_book: getBook,
  check_availability: checkAvailability,
  recommend,
  new_releases: newReleases,
  list_publishers: listPublishers,
  my_shelf: myShelf,
  open_page: openPage,
  find_by_description: findByDescription,
}

export const isToolName = (name: string): name is ToolName => Object.prototype.hasOwnProperty.call(HANDLERS, name)

/**
 * Validates the input and runs one tool. A malformed input and a catalog timeout come back as error
 * results the model can act on; any other database failure is thrown and ends the reply as "unavailable".
 */
export async function runTool(name: string, rawInput: unknown, ctx: ToolContext, options: { lenient?: boolean } = {}): Promise<ToolOutcome> {
  if (!isToolName(name)) {
    return fail(`Unknown tool "${clip(name, 40)}".`, options.lenient ? { available_tools: Object.keys(HANDLERS) } : {})
  }
  const input = options.lenient ? repairInput(SCHEMAS[name], rawInput) : rawInput
  const problem = checkInput(SCHEMAS[name], input)
  if (problem !== null) {
    if (options.lenient) return fail(`The arguments for ${name} are not valid: ${problem}. Call ${name} again with corrected arguments.`)
    // The shape the API docs give for a tool input that did not arrive as valid JSON for its schema.
    return { result: { INVALID_JSON: JSON.stringify(input ?? null).slice(0, 500) }, isError: true }
  }
  try {
    const outcome = await HANDLERS[name](input, ctx)
    return { ...outcome, cards: outcome.cards?.slice(0, MAX_ITEMS) }
  } catch (e) {
    if (isTimeout(e)) return fail('The catalog took too long to answer this. Try once more, or with a narrower request (a title, one publisher).')
    throw e
  }
}

const quote = (v: unknown, max = 40) => {
  const s = typeof v === 'string' ? clip(v, max) : null
  return s ? ` “${s}”` : ''
}

/** The short line shown while a tool runs, in the visitor's language. */
export function statusLabel(name: string, input: unknown, lang: Lang): string {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const th = lang === 'th'
  switch (name) {
    case 'search_catalog':
      return th ? `กำลังค้นหา${quote(i.query)}…` : `Searching the catalog${quote(i.query) ? ' for' + quote(i.query) : ''}…`
    case 'get_series':
      return th ? 'กำลังเปิดข้อมูลซีรีส์…' : 'Reading the series…'
    case 'get_book':
      return th ? 'กำลังเปิดข้อมูลหนังสือ…' : 'Reading the book…'
    case 'check_availability':
      return th ? `กำลังตรวจสอบ${quote(i.title)}…` : `Checking${quote(i.title) || ' the catalog'}…`
    case 'recommend':
      return th ? 'กำลังเลือกหนังสือแนะนำ…' : 'Picking recommendations…'
    case 'new_releases':
      return th ? 'กำลังดูหนังสือออกใหม่…' : 'Looking at new releases…'
    case 'list_publishers':
      return th ? 'กำลังดูรายชื่อสำนักพิมพ์…' : 'Looking up publishers…'
    case 'my_shelf':
      return th ? 'กำลังดูชั้นหนังสือของคุณ…' : 'Looking at your shelf…'
    case 'open_page':
      return th ? 'กำลังเตรียมหน้า…' : 'Getting the page ready…'
    case 'find_by_description':
      return th ? 'กำลังหาจากคำบรรยาย…' : 'Looking for books that fit the description…'
    default:
      return th ? 'กำลังค้นข้อมูล…' : 'Working…'
  }
}
