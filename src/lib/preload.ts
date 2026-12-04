// Starts downloading a route's code before it is needed. Importing the same module again is free,
// so the lazy route in App.tsx picks up the already-loaded chunk.
let series: Promise<unknown> | undefined
let book: Promise<unknown> | undefined

export function preloadSeriesPage(): void {
  series ??= import('@/pages/SeriesDetailPage')
}

export function preloadBookPage(): void {
  book ??= import('@/pages/BookDetailPage')
}

let newPage: Promise<unknown> | undefined

export function preloadNewPage(): void {
  newPage ??= import('@/pages/NewThisWeekPage')
}
