/** One letter matches nearly everything, so the database waits for a second one. */
export const MIN_QUERY_LENGTH = 2

/** How two queries are compared: NFKC, trimmed, whitespace collapsed, case-insensitive. */
export function normalizeQuery(q: string): string {
  return q.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

const MACRONS: Record<string, string> = { ā: 'a', â: 'a', ī: 'i', î: 'i', ū: 'u', û: 'u', ē: 'e', ê: 'e', ō: 'o', ô: 'o' }

/** Punctuation and whitespace, read as one space. The same character class as public.search_norm(). */
const SEPARATORS = /[\s!-/:-@[-`{-~‐-―‘’‚“”„‥…・･、。「」『』〜]+/g

/**
 * The browser's copy of public.search_norm() (migration 20261210000100): NFKC, lower case, romaji macrons and
 * circumflexes folded ("Yūsha" = "Yûsha" = "yusha"), punctuation read as spaces ("tenshi-sama" = "tenshi sama",
 * "Re:Zero" = "re zero"). Thai and Japanese characters stay as they are.
 */
export function searchNorm(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[āâīîūûēêōô]/g, (c) => MACRONS[c])
    .replace(SEPARATORS, ' ')
    .trim()
}

const PARTICLES = new Set(['no', 'ni', 'wa', 'ga', 'wo', 'to', 'de', 'ka', 'mo'])

/**
 * The words of a normalised query that the word-by-word name match uses: 2+ characters, no romaji particles,
 * at most 8. Fewer than two words gives none (one word is the plain "contains" match). Same as search_series().
 */
export function queryWords(normalisedQuery: string): string[] {
  const words = normalisedQuery
    .split(' ')
    .filter((w) => [...w].length >= 2 && !PARTICLES.has(w))
    .slice(0, 8)
  return words.length >= 2 ? words : []
}

/** public.search_words_match(): every word equals or starts some word of the normalised name, in any order. */
export function wordsMatch(normalisedName: string, words: string[]): boolean {
  if (!words.length) return false
  const nameWords = normalisedName.split(' ')
  return words.every((w) => nameWords.some((n) => n.startsWith(w)))
}

/** How a hidden name matches a query without a typo: it contains the query, or matches it word by word. */
export function nameMatches(name: string, normalisedQuery: string): boolean {
  const n = searchNorm(name)
  return normalisedQuery.length >= MIN_QUERY_LENGTH && (n.includes(normalisedQuery) || wordsMatch(n, queryWords(normalisedQuery)))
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
