// Reads the catalog rows the description index is built from: books of the chosen item types with
// their series, publisher and genres, and the title of every series. Reads only, through the
// publishable key, in small keyset pages so no request comes near the 3 s statement timeout.
import { stripHtml } from '../../../supabase/functions/chat/core/util.ts'
import { sleep } from './common.mjs'

const BOOK_COLUMNS =
  'id, title, volume_number, item_type, edition_type, cover_url, synopsis, publisher:publishers(name), series:series(id, title, description, publisher:publishers(name), series_genres(genre:genres(name)))'
const SYNOPSIS_MAX = 1500

const clean = (text) => {
  const s = stripHtml(text)
  return s ? (s.length > SYNOPSIS_MAX ? s.slice(0, SYNOPSIS_MAX) : s) : null
}

/** One catalog row of the index, from a `books` row with its joins. */
export function toCatalogRow(b) {
  const series = b.series ?? null
  const own = clean(b.synopsis)
  const synopsis = own ?? clean(series?.description)
  const volume = b.volume_number === null || b.volume_number === undefined ? null : Number(b.volume_number)
  return {
    id: b.id,
    series_id: series?.id ?? null,
    title: String(b.title ?? '').trim(),
    series_title: series?.title ?? null,
    volume: Number.isFinite(volume) ? volume : null,
    item_type: b.item_type ?? null,
    edition: b.edition_type && b.edition_type !== 'regular' ? b.edition_type : null,
    publisher: b.publisher?.name ?? series?.publisher?.name ?? null,
    genres: (series?.series_genres ?? []).map((g) => g.genre?.name).filter(Boolean),
    // A volume without a synopsis of its own is found through its series': the series' own text here,
    // another volume's when the index is loaded (borrowSynopses in load.mjs). Both are marked.
    synopsis,
    synopsis_from: synopsis && !own ? 'series' : null,
    cover_url: b.cover_url || null,
  }
}

async function page(run, label, attempt = 0) {
  const { data, error } = await run()
  if (!error) return data ?? []
  // Mostly 57014, the statement timeout: wait and ask again.
  if (attempt < 3) {
    await sleep(1500 * (attempt + 1))
    return page(run, label, attempt + 1)
  }
  throw new Error(`${label}: ${error.code ?? ''} ${error.message ?? error}`)
}

/** Every book of one item type, id ascending. onProgress(count) after each page. */
export async function fetchBooks(client, itemType, { pageSize = 300, pauseMs = 120, onProgress } = {}) {
  const rows = []
  let after = null
  for (;;) {
    const data = await page(() => {
      let q = client.from('books').select(BOOK_COLUMNS).eq('item_type', itemType).order('id').limit(pageSize)
      if (after) q = q.gt('id', after)
      return q
    }, `books ${itemType}`)
    for (const b of data) if (b.series?.id) rows.push(toCatalogRow(b))
    onProgress?.(rows.length)
    if (data.length < pageSize) break
    after = data[data.length - 1].id
    await sleep(pauseMs)
  }
  return rows
}

/** id, title and original title of every series: for correcting a misspelt title. */
export async function fetchSeries(client, { pageSize = 1000, pauseMs = 120 } = {}) {
  const rows = []
  let after = null
  for (;;) {
    const data = await page(() => {
      let q = client.from('series').select('id, title, original_title, series_type').order('id').limit(pageSize)
      if (after) q = q.gt('id', after)
      return q
    }, 'series')
    rows.push(...data)
    if (data.length < pageSize) break
    after = data[data.length - 1].id
    await sleep(pauseMs)
  }
  return rows
}
