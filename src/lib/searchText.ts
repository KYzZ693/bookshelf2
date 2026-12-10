/** One letter matches nearly everything, so the database waits for a second one. */
export const MIN_QUERY_LENGTH = 2

/** How two queries are compared: NFKC, trimmed, whitespace collapsed, case-insensitive. */
export function normalizeQuery(q: string): string {
  return q.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

const MACRONS: Record<string, string> = { ā: 'a', â: 'a', ī: 'i', î: 'i', ū: 'u', û: 'u', ē: 'e', ê: 'e', ō: 'o', ô: 'o' }

/**
 * The browser's copy of public.search_norm() (migration 20261210000100): NFKC, lower case, romaji macrons and
 * circumflexes folded ("Yūsha" = "Yûsha" = "yusha"). Thai and Japanese characters stay as they are.
 */
export function searchNorm(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[āâīîūûēêōô]/g, (c) => MACRONS[c])
}

const VOLUME_AT_END = /^(.*?)\s*(?:(?:เล่มที่|เล่ม|volume|vol\.?|v\.?|no\.?|#)\s*)?(\d{1,3}(?:\.\d)?)\s*$/

/** A query split the way search_books splits it: "witch watch 3" -> { core: "witch watch", volume: 3 }. */
export function splitVolumeQuery(q: string): { core: string; volume: number | null } {
  const v = q.trim().toLowerCase().slice(0, 100)
  if (!v || /^[0-9x-]{10,17}$/.test(v)) return { core: v, volume: null } // an ISBN is not a volume number
  const m = VOLUME_AT_END.exec(v)
  if (!m || m[1].trim().length < 2) return { core: v, volume: null }
  return { core: m[1].trim(), volume: Number(m[2]) }
}
