import { useEffect, useState } from 'react'
import { currentWeekStart, msUntilNextWeek } from '@/lib/week'

/**
 * The current Bangkok week's Monday. It changes at Monday 00:00 (one timer that re-arms itself) and when a sleeping
 * background tab becomes visible again (timers do not fire reliably there). No polling.
 */
export function useCurrentWeek(): string {
  const [week, setWeek] = useState(() => currentWeekStart())
  useEffect(() => {
    let timer = 0
    const sync = () => setWeek(currentWeekStart())
    const arm = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        sync()
        arm()
      }, msUntilNextWeek() + 1000)
    }
    const onVisible = () => {
      if (document.hidden) return
      sync()
      arm()
    }
    arm()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return week
}
