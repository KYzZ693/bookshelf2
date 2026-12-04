import { Component, lazy, Suspense, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { useStore } from '@/lib/store'
import { authModal, authModalStore } from '@/lib/authModal'
import { toast } from '@/lib/toast'
import { useAuth } from '@/contexts/AuthContext'
import { useOverlayHistory } from '@/hooks/useOverlayHistory'
import { loadedLoginScene, loadLoginScene } from './loginChunk'

const noop = () => {}

/**
 * Always mounted, tiny: it waits for the login to be asked for, then mounts the real scene (a separate chunk).
 * Once mounted the scene stays, so its close animation can finish and a second open is instant.
 *
 * Anonymous visitors fetch the chunk a few seconds after the page has loaded, in idle time, so even the first
 * click opens the books without a wait. Signed-in users never download it.
 */
export function LoginGate() {
  const { open } = useStore(authModalStore)
  const { user, initializing } = useAuth()
  const [attempt, setAttempt] = useState(0)
  // A new lazy() per attempt: React remembers a failed one for good.
  const Lazy = useMemo(
    () => lazy(() => loadLoginScene().then((m) => ({ default: m.LoginBookAnimation }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attempt],
  )
  // The scene component, chosen once when the login is first asked for and then never swapped (a swap would remount
  // it mid-animation). If the chunk is already in, it is the real component and mounts in this very render: no Suspense
  // fallback, no 300 ms reveal throttle. Otherwise it is the lazy one and the books appear when the chunk arrives.
  const [Scene, setScene] = useState<ComponentType | null>(() => (open ? (loadedLoginScene() ?? Lazy) : null))
  if (open && !Scene) setScene(() => loadedLoginScene() ?? Lazy)
  const mounted = !!Scene

  const idle = !mounted && !user && !initializing
  useEffect(() => {
    if (!idle) return
    let timer = 0
    let idleHandle = 0
    const start = () => {
      timer = window.setTimeout(() => {
        const go = () => void loadLoginScene().catch(noop)
        if ('requestIdleCallback' in window) idleHandle = window.requestIdleCallback(go, { timeout: 4000 })
        else go()
      }, 2500)
    }
    if (document.readyState === 'complete') start()
    else window.addEventListener('load', start, { once: true })
    return () => {
      window.removeEventListener('load', start)
      window.clearTimeout(timer)
      if (idleHandle) window.cancelIdleCallback(idleHandle)
    }
  }, [idle])

  if (!mounted) return <StaleEntryCleanup />
  return (
    <ChunkErrorBoundary
      onError={() => {
        // The chunk could not be fetched (offline, or a new deploy replaced it): drop the request and allow a retry.
        authModal.close()
        setScene(null)
        setAttempt((a) => a + 1)
        toast.error('Could not open the login', 'Check your connection and try again.')
      }}
    >
      <Suspense fallback={null}>
        <Scene />
      </Suspense>
    </ChunkErrorBoundary>
  )
}

/**
 * The scene's history hook also removes a leftover "overlay open" flag from the current history entry (after a reload
 * or a Forward) while the overlay is closed. Until the scene exists, this does that job.
 */
function StaleEntryCleanup() {
  useOverlayHistory(false, noop, 'authOverlay')
  return null
}

class ChunkErrorBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onError()
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}
