import { useEffect, useRef } from 'react'
import { warmWhenViewed } from '@/lib/viewportWarm'

/** Attach the returned ref to a card's link: on touch screens `action` runs once the card has stayed in view for ~300 ms. */
export function useViewportWarm<T extends Element>(action: () => Promise<unknown> | void) {
  const ref = useRef<T>(null)
  const latest = useRef(action)
  latest.current = action
  useEffect(() => (ref.current ? warmWhenViewed(ref.current, () => latest.current()) : undefined), [])
  return ref
}
