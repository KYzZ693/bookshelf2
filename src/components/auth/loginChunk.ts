import type { ComponentType } from 'react'

/**
 * The login scene (the two books, their forms and their CSS) is a separate chunk: most visitors never open it.
 * Everything that is about to open it calls loadLoginScene() first, so the chunk is already in by the time the
 * overlay mounts and its first open animates exactly like a later one. The promise is shared: one request.
 */
let request: Promise<{ LoginBookAnimation: ComponentType }> | undefined
let ready: ComponentType | undefined

export function loadLoginScene() {
  return (request ??= import('./LoginBookAnimation').then(
    (m) => {
      ready = m.LoginBookAnimation
      return m
    },
    (e) => {
      request = undefined // let the next attempt retry (offline, or a deploy replaced the chunk)
      throw e
    },
  ))
}

/** The scene, once its chunk has arrived: lets the gate mount it in the same render instead of through Suspense. */
export const loadedLoginScene = () => ready
