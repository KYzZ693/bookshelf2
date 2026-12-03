// Admin preview: a development-only way to look at (and measure) the admin screens without an
// administrator account.
//
// Visiting /__admin-preview in `npm run dev` turns it on for the browser tab. While it is on:
//   * the app treats the viewer as an admin (UI only; the database still enforces RLS, so the
//     signed-out public key can read the catalog and nothing else), and
//   * every admin write is refused locally with a "preview" message, so nothing is ever saved.
// The route and this flag do not exist in production builds (import.meta.env.DEV is false there).
const KEY = 'bookshelf-admin-preview'

export const adminPreview = {
  get active(): boolean {
    if (!import.meta.env.DEV) return false
    try {
      return sessionStorage.getItem(KEY) === '1'
    } catch {
      return false
    }
  },
  set(on: boolean) {
    if (!import.meta.env.DEV) return
    try {
      if (on) sessionStorage.setItem(KEY, '1')
      else sessionStorage.removeItem(KEY)
    } catch {
      /* storage unavailable: the preview just stays off */
    }
  },
}

export const PREVIEW_WRITE_MESSAGE = 'Admin preview: nothing was saved.'
