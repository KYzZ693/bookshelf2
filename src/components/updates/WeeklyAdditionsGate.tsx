import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { AnimatePresence } from 'framer-motion'
import { useAuth } from '@/contexts/AuthContext'
import { authModalStore } from '@/lib/authModal'
import {
  hasUnseenAdditions,
  markWeekSeen,
  newestAddedAt,
  readLocalSeen,
  toPublisherGroups,
  useDigestState,
  useNewBooksWeek,
  type NewBooksRow,
} from '@/api/updates'
import { currentWeekStart } from '@/lib/week'
import type { PublisherGroup } from '@/lib/releases'
import { WeeklyAdditionsDialog } from './WeeklyAdditionsDialog'

const FIRST_DELAY_MS = 1200
const RECHECK_MS = 2000
const GIVE_UP_MS = 60_000
// /new shows everything and counts as seen by itself.
const QUIET_ROUTES = ['/auth/callback', '/reset-password', '/new']

/** At most one pop-up per page load, even if the user signs out and in again. */
let shownThisLoad = false

interface Snapshot {
  groups: PublisherGroup[]
  weekStart: string
  through: string
}

/**
 * Decides when the "new this week" pop-up opens: signed-in user, auth ready, something in the current week added
 * after the user's last "seen through" time, ~1.2 s after mount, never on auth routes or /new, over the login overlay
 * or over another modal (checked again every 2 s for up to a minute). Renders nothing otherwise, and nothing on any
 * error. It reads the same cached query as the /new page and the home row.
 */
export default function WeeklyAdditionsGate() {
  const { user, initializing } = useAuth()
  const uid = user?.id
  const queryClient = useQueryClient()
  const { pathname } = useLocation()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const snapshotRef = useRef<Snapshot | null>(null)

  const active = !!uid && !initializing && !shownThisLoad
  const weekStart = currentWeekStart()
  const additions = useNewBooksWeek(weekStart, { enabled: active })
  const digest = useDigestState(active)

  const rows = additions.data
  const dbSeen = digest.data ?? null
  const settled = additions.isSuccess && (digest.isSuccess || digest.isError)
  const unseen = !!uid && settled && !!rows && hasUnseenAdditions(rows, dbSeen, readLocalSeen(uid))

  // Latest values for the polling callback, which must not restart on every navigation.
  const live = useRef<{ pathname: string; rows: NewBooksRow[] | null | undefined }>({ pathname, rows })
  useEffect(() => {
    live.current = { pathname, rows }
  })

  useEffect(() => {
    if (!active || !unseen) return
    let elapsed = FIRST_DELAY_MS
    let timer = 0
    const attempt = () => {
      if (shownThisLoad) return
      const { pathname: path, rows: current } = live.current
      const busy =
        QUIET_ROUTES.some((r) => path === r || path.startsWith(`${r}/`)) ||
        authModalStore.get().open ||
        !!document.querySelector('[aria-modal="true"]')
      if (!busy && current && current.length) {
        const through = newestAddedAt(current)
        if (!through) return
        shownThisLoad = true
        // A snapshot: a refetch while the dialog is open must not reshuffle it.
        snapshotRef.current = { groups: toPublisherGroups(current, { withDate: false }), weekStart, through }
        setSnapshot(snapshotRef.current)
        return
      }
      if (elapsed >= GIVE_UP_MS) return
      elapsed += RECHECK_MS
      timer = window.setTimeout(attempt, RECHECK_MS)
    }
    timer = window.setTimeout(attempt, FIRST_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [active, unseen, weekStart])

  const close = useCallback(() => {
    const shown = snapshotRef.current
    if (!shown) return
    snapshotRef.current = null
    setSnapshot(null)
    // Seen through the newest book that was shown (not "now"): books imported meanwhile still count next time.
    if (uid) markWeekSeen(queryClient, uid, [{ latest_added_at: shown.through }])
  }, [uid, queryClient])

  return <AnimatePresence>{snapshot && <WeeklyAdditionsDialog groups={snapshot.groups} weekStart={snapshot.weekStart} onClose={close} />}</AnimatePresence>
}
