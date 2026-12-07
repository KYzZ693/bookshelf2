// What a card already knows about a page it links to, so that page can paint its title, cover and a few facts
// in the first frame while its own query is still running.
//
// A seed is only a head start: it holds public catalog fields copied from a card that was on screen (a shelf, a
// search result, a series page), never anything personal. The detail pages show the seeded fields, leave a
// placeholder where the rest will go, and replace everything when their query answers. Seeds are never written
// to the query cache, so stale or partial data is never mistaken for a full row.
import type { BookFormat, ItemCategory } from '@/types/db'

export interface SeriesSeed {
  id: string
  title: string
  /** Only the series' own cover. Left out (undefined) when the card shows a volume's cover: the page then shows a cover placeholder. */
  cover_url?: string | null
  series_type: BookFormat
  original_title?: string | null
  regular_volume_count?: number
  special_volume_count?: number
  publisher_name?: string | null
  author_names?: string[]
}

export interface BookSeed {
  id: string
  title: string
  cover_url: string | null
  category: ItemCategory
  volume_number?: number | null
  series_id?: string | null
  series_title?: string | null
  publisher_name?: string | null
}

const MAX = 150

function bounded<T extends { id: string }>() {
  const map = new Map<string, T>()
  return {
    remember(seed: T) {
      map.delete(seed.id) // re-insert: the newest stay at the end
      map.set(seed.id, seed)
      if (map.size > MAX) map.delete(map.keys().next().value as string)
    },
    get: (id: string | undefined) => (id ? map.get(id) : undefined),
  }
}

const series = bounded<SeriesSeed>()
const books = bounded<BookSeed>()

export const rememberSeries = series.remember
export const seriesSeed = series.get
export const rememberBook = books.remember
export const bookSeed = books.get
