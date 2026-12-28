// Test doubles for the Librarian core (supabase/functions/chat/core): a scripted Anthropic client and
// an in-memory Db with a small catalog. Used by chat.mjs. Nothing here talks to a network.

/** Ports fetch refuses to connect to (the Fetch standard's list, above 1023). Windows here hands ports out from 1024 up. */
const BLOCKED = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
/** Listens on a free local port that fetch can reach; gives back its URL. */
export async function listen(server) {
  for (;;) {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    if (!BLOCKED.has(port)) return `http://127.0.0.1:${port}`
    await new Promise((resolve) => server.close(resolve))
  }
}

export const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

export const P = { luckpim: id(1), phoenix: id(2), empty: id(3), siam: id(4) }
export const G = { fantasy: id(11), romance: id(12), comedy: id(13) }
export const S = { witch: id(101), frierenManga: id(102), frierenNovel: id(103), long: id(104) }
export const USER = id(900)

const LONG_HTML = '<p>ซินอปซิส <b>ยาว</b> &amp; มี <script>alert(1)</script>HTML</p>' + ' คำบรรยายยาวมาก'.repeat(60)

function makeCatalog(more = []) {
  const publishers = [
    { id: P.luckpim, name: 'Luckpim', series_count: 12 },
    { id: P.phoenix, name: 'Phoenix Next', series_count: 30 },
    { id: P.empty, name: 'Empty House', series_count: 0 },
    { id: P.siam, name: 'Siam Inter Comics', series_count: 20 },
  ]
  const genres = [
    { id: G.fantasy, name: 'Fantasy', slug: 'fantasy' },
    { id: G.romance, name: 'Romance', slug: 'romance' },
    { id: G.comedy, name: 'Comedy', slug: 'comedy' },
  ]
  const series = [
    { id: S.witch, title: 'WITCH WATCH', original_title: 'ウィッチウォッチ', series_type: 'manga', completion_status: 'ongoing', publisher_id: P.luckpim, genre_names: ['Fantasy', 'Comedy'], author_names: ['Kenta Shinohara'], description: LONG_HTML },
    { id: S.frierenManga, title: 'FRIEREN', original_title: null, series_type: 'manga', completion_status: 'ongoing', publisher_id: P.siam, genre_names: ['Fantasy'], author_names: ['Kanehito Yamada'], description: null },
    { id: S.frierenNovel, title: 'FRIEREN', original_title: null, series_type: 'light_novel', completion_status: 'ongoing', publisher_id: P.phoenix, genre_names: ['Fantasy'], author_names: ['Kanehito Yamada'], description: null },
    { id: S.long, title: 'LONG RUNNER', original_title: null, series_type: 'manga', completion_status: 'completed', publisher_id: P.siam, genre_names: ['Fantasy', 'Romance'], author_names: ['A. Author'], description: null },
  ]
  // Twelve more fantasy series, so every list has more than eight candidates.
  for (let i = 0; i < 12; i++) {
    series.push({
      id: id(200 + i),
      title: `Fantasy Filler ${i + 1}`,
      original_title: null,
      series_type: i % 3 === 0 ? 'light_novel' : 'manga',
      completion_status: 'ongoing',
      publisher_id: i % 2 ? P.phoenix : P.luckpim,
      genre_names: i % 4 === 0 ? ['Fantasy', 'Romance'] : ['Fantasy'],
      author_names: i === 5 ? ['Kanehito Yamada'] : [`Author ${i}`],
      description: LONG_HTML,
    })
  }

  const books = []
  let n = 1000
  const add = (seriesId, volume, extra = {}) => {
    const s = series.find((x) => x.id === seriesId)
    const b = {
      id: id(n++),
      series_id: seriesId,
      title: `${s.title} เล่ม ${volume ?? ''}`.trim(),
      volume_number: volume,
      item_type: s.series_type,
      edition_type: 'regular',
      edition_notes: null,
      cover_url: `https://covers.test/${n}.webp`,
      synopsis: LONG_HTML,
      price: 90,
      currency: 'THB',
      publication_date: volume ? `2026-${String(Math.min(12, volume)).padStart(2, '0')}-10` : null,
      isbn: null,
      page_count: 192,
      regular_book_id: null,
      bonus_items: [],
      ...extra,
    }
    books.push(b)
    return b
  }
  const witch = []
  for (let v = 1; v <= 12; v++) witch.push(add(S.witch, v))
  // Volume 12 is dated after "today" in the tests (2026-12-22): a pre-order.
  witch[11].publication_date = '2027-01-15'
  for (let k = 0; k < 10; k++) {
    add(S.witch, 3, { edition_type: k % 2 ? 'limited' : 'special', title: `WITCH WATCH เล่ม 3 ชุดพิเศษ ${k + 1}`, regular_book_id: witch[2].id, edition_notes: 'พร้อมอะคริลิก ' + 'x'.repeat(300), bonus_items: Array.from({ length: 12 }, (_, j) => `ของแถม ${j + 1}`) })
  }
  for (let v = 1; v <= 3; v++) add(S.frierenManga, v)
  add(S.frierenNovel, 1)
  for (let v = 1; v <= 40; v++) add(S.long, v)
  for (let i = 0; i < 12; i++) for (let v = 1; v <= (i === 2 ? 30 : 4); v++) add(id(200 + i), v)
  // options.more: extra series for the scoring tests, each with its own volumes, special editions and newest date.
  for (const m of more) {
    series.push({ original_title: null, series_type: 'manga', completion_status: 'ongoing', publisher_id: P.luckpim, genre_names: [], author_names: [], description: null, ...m })
    for (let v = 1; v <= (m.volumes ?? 1); v++) add(m.id, v, { publication_date: v === (m.volumes ?? 1) ? (m.latest ?? '2020-01-10') : '2019-01-10' })
    for (let k = 0; k < (m.specials ?? 0); k++) add(m.id, 1, { edition_type: 'special', publication_date: '2019-01-10' })
  }

  return { publishers, genres, series, books }
}

const fold = (s) => s.toLowerCase().trim()

/**
 * An in-memory Db. `calls` records every call (name + arguments) so tests can check what was asked.
 * options.collection: { [bookId]: 'owned' | 'want' } for the signed-in visitor.
 * options.fail: { [method]: Error } makes that method reject.
 * options.more: extra series, see makeCatalog. options.merch: { [seriesId]: items }.
 * options.adjustments: { [seriesId]: -5..5 } = chat_feedback_adjustments is deployed; left out = it is not (null).
 * options.readers: { [seriesId]: count } = series_popularity is deployed; left out = it is not (null).
 */
export function fakeDb(options = {}) {
  const cat = makeCatalog(options.more)
  const collection = options.collection ?? {}
  const calls = []
  const pubName = (pid) => cat.publishers.find((p) => p.id === pid)?.name ?? null
  const overview = (s) => {
    const mine = cat.books.filter((b) => b.series_id === s.id)
    return {
      id: s.id,
      title: s.title,
      original_title: s.original_title,
      description: s.description,
      cover_url: `https://covers.test/series-${s.id}.webp`,
      series_type: s.series_type,
      completion_status: s.completion_status,
      publisher_id: s.publisher_id,
      publisher_name: pubName(s.publisher_id),
      genre_names: s.genre_names,
      regular_volume_count: mine.filter((b) => b.edition_type === 'regular').length,
      special_volume_count: mine.filter((b) => b.edition_type !== 'regular').length,
      merchandise_count: options.merch?.[s.id] ?? 0,
      latest_publication_date: mine.map((b) => b.publication_date).filter(Boolean).sort().pop() ?? null,
      author_names: s.author_names,
      illustrator_names: [],
      translator_names: ['T. Translator'],
    }
  }
  const matchSeries = (query, filters) => {
    const q = fold(query)
    const m = /^(.*?)\s*(?:เล่ม\s*)?(\d{1,3})$/.exec(q)
    const core = m && m[1].trim().length >= 2 ? m[1].trim() : q
    const volume = m && m[1].trim().length >= 2 ? Number(m[2]) : null
    return cat.series
      .filter((s) => (core ? fold(s.title).includes(core) || s.author_names.some((a) => fold(a) === core) : true))
      .filter((s) => !filters.publisherIds || filters.publisherIds.includes(s.publisher_id))
      .filter((s) => !filters.itemTypes || filters.itemTypes.includes(s.series_type))
      .filter((s) => !filters.statuses || filters.statuses.includes(s.completion_status))
      .filter((s) => !filters.genreIds || s.genre_names.some((g) => filters.genreIds.includes(cat.genres.find((x) => x.name === g)?.id)))
      .map((s) => ({ s, volume }))
  }

  const impl = {
    async searchSeries(query, filters, limit) {
      if (fold(query).includes('closest')) {
        const s = cat.series[0]
        return [{ series_id: s.id, title: s.title, original_title: null, series_type: s.series_type, completion_status: s.completion_status, publisher_name: pubName(s.publisher_id), cover_url: null, best_book_id: null, best_volume: null, best_edition_type: 'regular', best_is_volume_hit: false, match_count: 1, score: 0.35, total_series: 1, total_books: 1 }]
      }
      const found = matchSeries(query, filters)
      return found.slice(0, limit).map(({ s, volume }) => {
        const book = volume !== null ? cat.books.find((b) => b.series_id === s.id && b.edition_type === 'regular' && b.volume_number === volume) : null
        return {
          series_id: s.id,
          title: s.title,
          original_title: s.original_title,
          series_type: s.series_type,
          completion_status: s.completion_status,
          publisher_name: pubName(s.publisher_id),
          cover_url: `https://covers.test/series-${s.id}.webp`,
          best_book_id: book?.id ?? cat.books.find((b) => b.series_id === s.id)?.id ?? null,
          best_volume: book?.volume_number ?? 1,
          best_edition_type: 'regular',
          best_is_volume_hit: !!book,
          match_count: cat.books.filter((b) => b.series_id === s.id).length,
          score: book ? 1.2 : 0.9,
          total_series: found.length,
          total_books: 99,
        }
      })
    },
    async searchBooks(query, filters, limit) {
      const rows = []
      for (const { s, volume } of matchSeries(query, filters)) {
        const mine = cat.books.filter((b) => b.series_id === s.id)
        const ordered = volume !== null ? [...mine.filter((b) => b.volume_number === volume), ...mine.filter((b) => b.volume_number !== volume)] : mine
        for (const b of ordered) {
          rows.push({ kind: 'book', id: b.id, title: b.title, subtitle: s.title, image_url: b.cover_url, series_id: s.id, series_title: s.title, item_type: b.item_type, edition_type: b.edition_type, volume_number: b.volume_number, publisher_name: pubName(s.publisher_id), completion_status: s.completion_status, my_status: collection[b.id] ?? null, score: 0.9, kind_total: mine.length })
        }
      }
      const q = fold(query)
      if (q.includes('shinohara')) rows.push({ kind: 'author', id: id(700), title: 'Kenta Shinohara', subtitle: '16', image_url: null, series_id: null, series_title: null, item_type: null, edition_type: null, volume_number: null, publisher_name: null, completion_status: null, my_status: null, score: 1, kind_total: 1 })
      if (q.includes('phoenix')) rows.push({ kind: 'publisher', id: P.phoenix, title: 'Phoenix Next', subtitle: '30', image_url: null, series_id: null, series_title: null, item_type: null, edition_type: null, volume_number: null, publisher_name: null, completion_status: null, my_status: null, score: 1, kind_total: 1 })
      return rows.slice(0, limit)
    },
    async publishers() {
      return cat.publishers
    },
    async genres() {
      return cat.genres
    },
    async seriesOverviews(ids) {
      return ids.map((i) => cat.series.find((s) => s.id === i)).filter(Boolean).map(overview)
    },
    async seriesBooks(seriesId) {
      return cat.books.filter((b) => b.series_id === seriesId).sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9))
    },
    async book(bookId) {
      const b = cat.books.find((x) => x.id === bookId)
      if (!b) return null
      const s = cat.series.find((x) => x.id === b.series_id)
      return { ...b, series_title: s.title, publisher_name: pubName(s.publisher_id), authors: s.author_names, illustrators: [], translators: ['T. Translator'] }
    },
    async editionsOf(regularBookId) {
      return cat.books.filter((b) => b.regular_book_id === regularBookId)
    },
    async shelfStatuses(bookIds) {
      const out = {}
      for (const b of bookIds) if (collection[b]) out[b] = collection[b]
      return out
    },
    async browseSeries(o) {
      const wanted = o.genreIds.map((g) => cat.genres.find((x) => x.id === g)?.name)
      return cat.series
        .filter((s) => !o.itemType || s.series_type === o.itemType)
        .filter((s) => !o.publisherId || s.publisher_id === o.publisherId)
        .map((s) => ({ id: s.id, title: s.title, original_title: s.original_title, series_type: s.series_type, completion_status: s.completion_status, cover_url: null, publisher_id: s.publisher_id, publisher_name: pubName(s.publisher_id), genre_hits: s.genre_names.filter((g) => wanted.includes(g)).length }))
        .filter((r) => !wanted.length || r.genre_hits > 0)
        .sort((a, b) => b.genre_hits - a.genre_hits)
        .slice(0, o.limit)
    },
    async recommendations() {
      return options.recommendations ?? null
    },
    async newBooks(weekStart, perPublisher) {
      if (options.newBooks === null) return null
      const rows = []
      for (const p of [P.luckpim, P.phoenix, P.siam]) {
        const mine = cat.series.filter((s) => s.publisher_id === p)
        mine.slice(0, perPublisher).forEach((s, i) => {
          const first = cat.books.find((b) => b.series_id === s.id)
          rows.push({ week_start: weekStart, publisher_id: p, publisher_name: pubName(p), publisher_book_count: mine.length * 2, publisher_series_count: mine.length, series_id: s.id, series_title: s.title, series_type: s.series_type, cover_url: null, first_book_id: first.id, book_count: i === 0 ? 1 : 2, regular_count: i === 0 ? 1 : 2, special_count: 0, volumes: i === 0 ? [4] : [4, 5], latest_on: weekStart, date_kind: i % 2 ? 'released' : 'added', is_new_series: i === 1 })
        })
      }
      return rows
    },
    async collectionStats() {
      const v = Object.values(collection)
      return { owned_count: v.filter((x) => x === 'owned').length, want_count: v.filter((x) => x === 'want').length, series_collected: 1, series_completed: 0 }
    },
    async myCollection(status, limit) {
      return Object.entries(collection)
        .filter(([, st]) => st === status)
        .map(([bookId]) => {
          const b = cat.books.find((x) => x.id === bookId)
          const s = cat.series.find((x) => x.id === b.series_id)
          return { status, created_at: '2026-12-01T10:00:00+00:00', item_kind: 'book', item_id: b.id, title: b.title, series_id: s.id, series_title: s.title, edition_type: b.edition_type, volume_number: b.volume_number, image_url: b.cover_url, publisher_name: pubName(s.publisher_id) }
        })
        .slice(0, limit)
    },
    async shelfSeriesIds() {
      const of = (status) => [...new Set(Object.entries(collection).filter(([, st]) => st === status).map(([bookId]) => cat.books.find((x) => x.id === bookId).series_id))]
      return { owned: of('owned'), want: of('want') }
    },
    async seriesSignals(ids) {
      return ids.map((i) => cat.series.find((s) => s.id === i)).filter(Boolean).map(overview)
    },
    async notableSeries() {
      const out = new Map()
      for (const s of cat.series) {
        const o = overview(s)
        if (o.special_volume_count || o.merchandise_count) out.set(s.id, { specials: o.special_volume_count, merch: o.merchandise_count })
      }
      return out
    },
    async feedbackAdjustments(ids) {
      if (!options.adjustments) return null
      return new Map(ids.filter((i) => options.adjustments[i]).map((i) => [i, options.adjustments[i]]))
    },
    async authorReach(names) {
      return new Map(names.map((n) => [n, cat.series.filter((s) => s.author_names.includes(n)).length]))
    },
    async seriesPopularity(ids) {
      if (!options.readers) return null
      // Like the database function: a count under 5 comes back as 0.
      return new Map(ids.map((i) => [i, (options.readers[i] ?? 0) >= 5 ? options.readers[i] : 0]))
    },
  }

  const db = { calls, catalog: cat }
  for (const [name, fn] of Object.entries(impl)) {
    db[name] = async (...args) => {
      calls.push({ name, args })
      if (options.fail?.[name]) throw options.fail[name]
      return fn(...args)
    }
  }
  return db
}

let toolId = 0

/**
 * A scripted Anthropic client. Each step answers one client.beta.messages.stream() call:
 *   { text: ['chunk', ...] }                     a text answer (stop_reason end_turn)
 *   { tools: [{ name, input }], text?: [...] }   tool calls (stop_reason tool_use)
 *   { stop: 'refusal' | 'max_tokens', ... }      overrides the stop reason
 *   { throws: Error }                            finalMessage() rejects
 * When the script runs out, the last step repeats. `requests` holds a snapshot of every call's params.
 */
export function fakeAnthropic(script) {
  const requests = []
  let step = 0
  const client = {
    requests,
    beta: {
      messages: {
        stream(params, options) {
          requests.push({ params: JSON.parse(JSON.stringify(params)), hasSignal: !!options?.signal })
          const s = script[Math.min(step++, script.length - 1)]
          const listeners = []
          return {
            on(event, fn) {
              if (event === 'text') listeners.push(fn)
              return this
            },
            async finalMessage() {
              await Promise.resolve()
              if (s.throws) throw s.throws
              for (const chunk of s.text ?? []) for (const fn of listeners) fn(chunk)
              const content = []
              if (s.thinking !== false) content.push({ type: 'thinking', thinking: '', signature: 'sig' })
              if (s.text?.length) content.push({ type: 'text', text: s.text.join('') })
              for (const t of s.tools ?? []) content.push({ type: 'tool_use', id: `toolu_${++toolId}`, name: t.name, input: t.input })
              return {
                id: `msg_${step}`,
                type: 'message',
                role: 'assistant',
                model: params.model,
                content,
                stop_reason: s.stop ?? (s.tools?.length ? 'tool_use' : 'end_turn'),
                stop_details: s.stop === 'refusal' ? { type: 'refusal', category: 'cyber', explanation: null } : null,
                usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
              }
            },
          }
        },
      },
    },
  }
  return client
}

/** A fixed clock: 2026-12-22 10:20 in Bangkok (03:20 UTC), a Tuesday. */
export const NOW = new Date('2026-12-22T03:20:00Z')
