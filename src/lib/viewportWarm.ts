// Touch screens have no hover, so "the visitor is about to open this" has to be guessed from what stays on screen:
// a card that has been in view for ~300 ms gets its data warmed. At most 6 are in flight, they start in idle
// time, and a card that scrolls away before its turn is dropped. Never runs on Save-Data or 2G (canWarm).
import { canWarm, whenIdle } from './preload'

const DWELL_MS = 300
const MAX_IN_FLIGHT = 6
/** Cards warmed per page in total (a long scroll must not warm hundreds); AppLayout resets it on navigation. */
const MAX_PER_PAGE = 24
let budget = MAX_PER_PAGE
export function resetWarmBudget() {
  budget = MAX_PER_PAGE
}

const actions = new WeakMap<Element, () => Promise<unknown> | void>()
const dwelling = new Map<Element, number>()
const waiting: Element[] = []
const scheduled = new Map<Element, () => void>() // started, waiting for an idle slot: element -> cancel
const done = new WeakSet<Element>()
let inFlight = 0
let observer: IntersectionObserver | undefined

const touchOnly = () => typeof matchMedia === 'function' && matchMedia('(hover: none)').matches

function pump() {
  while (inFlight < MAX_IN_FLIGHT && waiting.length) {
    const el = waiting.shift()!
    const action = actions.get(el)
    if (!action || done.has(el)) continue
    if (budget <= 0) {
      waiting.length = 0
      break
    }
    budget--
    inFlight++
    scheduled.set(
      el,
      whenIdle(() => {
        scheduled.delete(el)
        done.add(el)
        Promise.resolve()
          .then(action)
          .catch(() => {})
          .finally(() => {
            inFlight--
            pump()
          })
      }, 1500),
    )
  }
}

/** Cancel everything pending for a card that left the screen. */
function forget(el: Element) {
  window.clearTimeout(dwelling.get(el))
  dwelling.delete(el)
  const i = waiting.indexOf(el)
  if (i >= 0) waiting.splice(i, 1)
  const cancel = scheduled.get(el)
  if (cancel) {
    cancel()
    scheduled.delete(el)
    inFlight--
    pump()
  }
}

function io() {
  return (observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      const el = e.target
      if (e.isIntersecting) {
        if (done.has(el) || dwelling.has(el)) continue
        dwelling.set(
          el,
          window.setTimeout(() => {
            dwelling.delete(el)
            waiting.push(el)
            pump()
          }, DWELL_MS),
        )
      } else forget(el)
    }
  }))
}

/** Warms `action` once `el` has stayed in view for ~300 ms (touch screens only). Returns the cleanup function. */
export function warmWhenViewed(el: Element, action: () => Promise<unknown> | void): () => void {
  if (!touchOnly() || !canWarm() || typeof IntersectionObserver === 'undefined') return () => {}
  actions.set(el, action)
  io().observe(el)
  return () => {
    io().unobserve(el)
    forget(el)
    actions.delete(el)
  }
}
