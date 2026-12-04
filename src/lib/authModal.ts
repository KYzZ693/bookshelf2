import { createStore } from './store'
import { loadedLoginScene, loadLoginScene } from '@/components/auth/loginChunk'

export type AuthView = 'login' | 'signup'

/** sessionStorage key: where to send the user after the Google round trip (read by AuthCallbackPage). */
export const RETURN_TO_KEY = 'bookshelf-return-to'

interface AuthModalState {
  open: boolean
  /** Pre-selected book; null lets the user pick between LOGIN and SIGN UP. */
  initial: AuthView | null
  /** Optional reason shown above the books ("Sign in to save to your wishlist"). */
  reason?: string
  /** Opened from a guarded page: cancelling should leave that page instead of stranding the user on it. */
  leaveOnCancel?: boolean
  /** The element that opened the login, so focus can return to it on close. */
  opener?: HTMLElement | null
}

export const authModalStore = createStore<AuthModalState>({ open: false, initial: null })

export const authModal = {
  open(initial: AuthView | null = null, reason?: string, options?: { leaveOnCancel?: boolean }) {
    const active = typeof document !== 'undefined' ? document.activeElement : null
    const opener = active instanceof HTMLElement && active !== document.body ? active : null
    const show = () => authModalStore.set({ open: true, initial, reason, leaveOnCancel: options?.leaveOnCancel, opener })
    // Show the books only once their chunk is in, so they mount in one go (no Suspense fallback in between). If the
    // chunk cannot be fetched, show anyway: LoginGate reports the failure.
    if (loadedLoginScene()) show()
    else loadLoginScene().then(show, show)
  },
  close() {
    authModalStore.set((s) => ({ ...s, open: false }))
  },
}
