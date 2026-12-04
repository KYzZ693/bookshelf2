import { useCallback, useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

type LocState = Record<string, unknown> | null

const flagOf = (state: unknown, flag: string) => !!(state as LocState)?.[flag]

/**
 * Makes a full-screen overlay a history entry, so the system Back button / back swipe closes the
 * overlay instead of leaving the page.
 *
 * - When `open` turns true, one same-URL entry is pushed with `state[flag] = true` (existing state kept).
 * - Back (or any navigation away from that entry) while open -> `onPopClose()`.
 * - UI close actions (X, Escape, success) call `closeViaHistory()`, which pops our entry with
 *   `navigate(-1)`; the same watcher then calls `onPopClose()`, so there is one source of truth.
 *   If the entry is somehow not ours, it calls `onPopClose()` directly.
 * - An entry carrying the flag while the overlay is closed (Forward, or a reload) is replaced with the
 *   flag stripped. The overlay is never reopened from history.
 */
export function useOverlayHistory(open: boolean, onPopClose: () => void, flag = 'overlay') {
  const location = useLocation()
  const navigate = useNavigate()
  const flagged = flagOf(location.state, flag)

  const latest = useRef({ location, navigate, onPopClose })
  useEffect(() => {
    latest.current = { location, navigate, onPopClose }
  })

  const armed = useRef(false) // our entry has been seen as current while open
  const closing = useRef(false) // navigate(-1) already issued

  // Opening: push one entry.
  useEffect(() => {
    if (!open) return
    armed.current = false
    closing.current = false
    const { location: loc, navigate: nav } = latest.current
    if (flagOf(loc.state, flag)) return
    nav(
      { pathname: loc.pathname, search: loc.search, hash: loc.hash },
      { state: { ...((loc.state as LocState) ?? {}), [flag]: true } },
    )
  }, [open, flag])

  // Watch the entry: closed by Back, or a stale flag with the overlay closed.
  useEffect(() => {
    if (open && flagged) {
      armed.current = true
    } else if (open && armed.current) {
      armed.current = false
      closing.current = false
      latest.current.onPopClose()
    } else if (!open && flagged) {
      armed.current = false
      closing.current = false
      const { location: loc, navigate: nav } = latest.current
      const rest = { ...((loc.state as LocState) ?? {}) }
      delete rest[flag]
      nav({ pathname: loc.pathname, search: loc.search, hash: loc.hash }, { replace: true, state: rest })
    }
  }, [open, flagged, flag])

  return useCallback(() => {
    if (closing.current) return
    if (flagOf(window.history.state?.usr, flag)) {
      closing.current = true
      latest.current.navigate(-1)
    } else {
      latest.current.onPopClose()
    }
  }, [flag])
}
