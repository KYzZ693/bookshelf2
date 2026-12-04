import type { ComponentType } from 'react'
import type { NewWeekBookProps } from './NewWeekBook'

/**
 * The open book (its pages, 3D CSS and motion) is a separate chunk. The side book warms it on pointer / focus intent
 * and awaits it before it opens, so the overlay mounts in one go. The promise is shared: one request.
 */
type Book = ComponentType<NewWeekBookProps>
let request: Promise<{ NewWeekBook: Book }> | undefined
let ready: Book | undefined

export function loadNewWeekBook() {
  return (request ??= import('./NewWeekBook').then(
    (m) => {
      ready = m.NewWeekBook
      return m
    },
    (e) => {
      request = undefined // let the next attempt retry (offline, or a deploy replaced the chunk)
      throw e
    },
  ))
}

export const loadedNewWeekBook = () => ready
