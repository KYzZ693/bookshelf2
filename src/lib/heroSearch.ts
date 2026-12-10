import { createStore } from './store'

/**
 * True while the home page's own search box is on screen. The navbar hides its search box meanwhile,
 * so the page never shows two search boxes at once.
 */
export const heroSearchVisible = createStore(false)
