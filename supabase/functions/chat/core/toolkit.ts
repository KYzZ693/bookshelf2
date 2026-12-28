// What the catalog tools share: error results, the series card, search strength, and turning the names a
// model writes into catalog rows. Used by tools.ts and recommend.ts.
import type { ChatCard } from '../../_shared/chat-contract.ts'
import type { GenreRow, PublisherRow, SeriesHitRow, ToolContext, ToolOutcome } from './types.ts'
import { isTimeout } from './types.ts'
import { clip, fold } from './util.ts'

export const fail = (message: string, extra: Record<string, unknown> = {}): ToolOutcome => ({ result: { error: message, ...extra }, isError: true })

/** A search hit at or above this strength is the thing asked for; below it the results are "closest matches". */
export const GOOD_MATCH = 0.75

export const strength = (h: SeriesHitRow) => Number(h.score) - (h.best_is_volume_hit ? 0.3 : 0)

/** Every word that was typed is in the title: "อิรุมะคุง ภาค if mafia" for "อิรุมะคุง ผจญในแดนปิศาจ ภาค if mafia", which scores low. */
export function hasEveryWord(title: string, typed: string): boolean {
  const words = fold(typed).split(/\s+/).filter((w) => w.length >= 2)
  return words.length >= 2 && words.join('').length >= 6 && words.every((w) => fold(title).includes(w))
}

const joined = (s: string) => fold(s).replace(/\s+/g, '')

/**
 * What was typed is the name of a creator and of no title found: "Akira" brings the books of people called Akira.
 * They score as well as a title does, so without this they pass for the book itself. An alias the search knows
 * ("เบอร์เซิร์ก" for BERSERK) has no such creator and stays a match.
 * "… by AKIRA Shoko" inside a title is a credit too.
 */
export function onlyACreator(titles: (string | null | undefined)[], creators: string[], typed: string): string | null {
  const t = joined(typed)
  if (t.length < 3 || titles.some((x) => x && joined(x.replace(/\sby\s.*$/i, '')).includes(t))) return null
  return creators.find((c) => joined(c).includes(t)) ?? null
}

export function seriesCard(s: {
  id: string
  title: string
  original_title?: string | null
  publisher_name?: string | null
  series_type?: string | null
  cover_url?: string | null
  volumes?: number | null
}): ChatCard {
  return {
    kind: 'series',
    id: s.id,
    title: s.title,
    subtitle: s.original_title && s.original_title !== s.title ? s.original_title : null,
    publisher: s.publisher_name ?? null,
    itemType: s.series_type ?? null,
    volumeCount: s.volumes ?? null,
    coverUrl: s.cover_url ?? null,
    path: `/series/${s.id}`,
  }
}

// ---------------------------------------------------------------------------
// Name -> id resolution (the model writes names; the catalog filters by id)
// ---------------------------------------------------------------------------
function resolveName<T extends { name: string }>(rows: T[], wanted: string, alt: (row: T) => string[] = () => []): T | null {
  const w = fold(wanted)
  if (!w) return null
  const keys = (r: T) => [r.name, ...alt(r)].map(fold)
  const exact = rows.find((r) => keys(r).includes(w))
  if (exact) return exact
  const starts = rows.filter((r) => keys(r).some((k) => k.startsWith(w)))
  const pool = starts.length ? starts : rows.filter((r) => keys(r).some((k) => k.includes(w) || (k.length >= 3 && w.includes(k))))
  return pool.length ? [...pool].sort((a, b) => a.name.length - b.name.length)[0] : null
}

const names = (rows: { name: string }[], max = 80) => rows.slice(0, max).map((r) => r.name)

export async function resolvePublisher(ctx: ToolContext, name: string | null): Promise<{ row: PublisherRow | null; error?: ToolOutcome }> {
  if (!name || !name.trim()) return { row: null }
  const all = await ctx.db.publishers()
  const row = resolveName(all, name)
  if (row) return { row }
  return { row: null, error: fail(`No publisher named "${clip(name, 60)}" in the catalog.`, { publishers: names(all) }) }
}

export async function resolveGenres(ctx: ToolContext, wanted: string[]): Promise<{ rows: GenreRow[]; error?: ToolOutcome }> {
  const asked = wanted.map((g) => g.trim()).filter(Boolean).slice(0, 5)
  if (!asked.length) return { rows: [] }
  const all = await ctx.db.genres()
  const rows: GenreRow[] = []
  for (const g of asked) {
    const row = resolveName(all, g, (r) => [r.slug])
    if (!row) return { rows: [], error: fail(`No genre named "${clip(g, 40)}" in the catalog. Use one of the catalog's genre names.`, { genres: names(all) }) }
    if (!rows.some((r) => r.id === row.id)) rows.push(row)
  }
  return { rows }
}

/** Catalog reads that may time out on the public role: a timeout becomes `fallback`, anything else is rethrown. */
export async function soft<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise
  } catch (e) {
    if (isTimeout(e)) return fallback
    throw e
  }
}
