/**
 * Series the visitor opened on this device, newest first (max 20). Never stored on the server: it only
 * leaves the device as the `p_viewed_series` argument of get_recommendations and with a question to Booky
 * (ChatRequest.taste.viewed), and it is cleared on sign-out.
 */
const KEY = 'bookshelf:recent-series:v1'
const MAX = 20
const UUID = /^[0-9a-f-]{36}$/i

export function readRecentSeries(): string[] {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]')
    if (!Array.isArray(raw)) return []
    return [...new Set(raw.filter((v): v is string => typeof v === 'string' && UUID.test(v)))].slice(0, MAX)
  } catch {
    return []
  }
}

export function recordSeriesView(id: string): void {
  if (!UUID.test(id)) return
  try {
    const next = [id, ...readRecentSeries().filter((x) => x !== id)].slice(0, MAX)
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* storage unavailable: recommendations just have one signal less */
  }
}

export function clearRecentSeries(): void {
  try {
    window.localStorage.removeItem(KEY)
  } catch {
    /* nothing to clear */
  }
}
