import { useCallback, useEffect, useRef, type PointerEvent } from 'react'

/**
 * Runs `action` once the pointer has rested on an element (or it has had focus) for `delay` ms, so sweeping
 * the mouse across a shelf of cards does not start work for every card on the way. Leaving or blurring
 * cancels it. A finger has no hover to wait for: touch runs it at once.
 */
export function useHoverIntent(action: () => void, delay = 100) {
  const timer = useRef<number | undefined>(undefined)
  const latest = useRef(action)
  latest.current = action

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = undefined
  }, [])
  const start = useCallback(() => {
    cancel()
    timer.current = window.setTimeout(() => latest.current(), delay)
  }, [cancel, delay])
  useEffect(() => cancel, [cancel])

  return {
    onPointerEnter: useCallback(
      (e: PointerEvent) => {
        if (e.pointerType === 'mouse' || e.pointerType === 'pen') start()
        else latest.current()
      },
      [start],
    ),
    onPointerLeave: cancel,
    onFocus: start,
    onBlur: cancel,
  }
}
