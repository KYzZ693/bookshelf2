// The pages Booky may offer or open. Anything else (admin, auth pages, external URLs) is refused
// here, on the server, so a navigate action can only ever point inside the public app.
import { isUuid, parseIsoDate } from './util.ts'

export type RouteCheck = { ok: true; path: string } | { ok: false; reason: string }

type ParamCheck = (value: string) => boolean

const oneOf =
  (...allowed: string[]): ParamCheck =>
  (v) =>
    allowed.includes(v)
const listOf =
  (item: ParamCheck): ParamCheck =>
  (v) => {
    const parts = v.split(',')
    return parts.length > 0 && parts.length <= 20 && parts.every((p) => item(p.trim()))
  }
const text: ParamCheck = (v) => v.trim().length > 0 && v.length <= 100
const uuid: ParamCheck = (v) => isUuid(v)

export const ITEM_TYPES = ['light_novel', 'manga', 'novel', 'artbook', 'special_edition', 'merchandise', 'other']
export const BOOK_FORMATS = ['light_novel', 'manga', 'novel', 'artbook', 'other']
export const STATUSES = ['ongoing', 'completed', 'hiatus', 'cancelled']

const NO_PARAMS: Record<string, ParamCheck> = {}

/** Query parameters each page actually reads (src/pages/*.tsx, src/api/search.ts). */
const STATIC_ROUTES: Record<string, Record<string, ParamCheck>> = {
  '/': NO_PARAMS,
  '/ask': NO_PARAMS,
  '/search': {
    q: text,
    publishers: listOf(uuid),
    genres: listOf(uuid),
    authors: listOf(uuid),
    illustrators: listOf(uuid),
    translators: listOf(uuid),
    types: listOf(oneOf(...ITEM_TYPES)),
    status: listOf(oneOf(...STATUSES)),
    collection: listOf(oneOf('owned', 'want')),
  },
  '/new': {
    week: (v) => parseIsoDate(v) !== null,
    publisher: (v) => v === 'none' || isUuid(v),
    type: oneOf(...BOOK_FORMATS),
    series: oneOf('new'),
  },
  '/merchandise': {
    q: text,
    type: listOf((v) => /^[a-z_]{2,30}$/.test(v)),
    series: uuid,
    sort: oneOf('newest', 'name', 'series', 'price_asc', 'price_desc'),
  },
  '/collection': { tab: oneOf('owned', 'want') },
  '/profile': NO_PARAMS,
}

const ITEM_ROUTES: Record<string, Record<string, ParamCheck>> = {
  series: NO_PARAMS,
  book: { tab: oneOf('synopsis') },
  merch: { tab: oneOf('synopsis') },
}

const refuse = (reason: string): RouteCheck => ({ ok: false, reason })

/**
 * Checks an app-relative path against the route list and returns it normalised (fragment dropped,
 * query re-encoded). The reason of a refusal goes back to the model only, never to the visitor.
 */
export function validateAppPath(input: unknown): RouteCheck {
  if (typeof input !== 'string') return refuse('path must be a string')
  const raw = input.trim()
  if (!raw || raw.length > 600) return refuse('path is empty or too long')
  // deno-lint-ignore no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return refuse('path contains characters that are not allowed')
  if (!raw.startsWith('/') || raw.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.includes('://')) {
    return refuse('only app-relative paths are allowed (for example "/series/<id>"); external URLs are never opened')
  }
  const noHash = raw.split('#')[0]
  const cut = noHash.indexOf('?')
  let pathname = cut === -1 ? noHash : noHash.slice(0, cut)
  const query = cut === -1 ? '' : noHash.slice(cut + 1)
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '')
  if (pathname.includes('..') || pathname.includes('%')) return refuse('path is not a page of the app')

  let allowed: Record<string, ParamCheck> | undefined = STATIC_ROUTES[pathname]
  if (!allowed) {
    const m = /^\/(series|book|merch)\/([^/]+)$/.exec(pathname)
    if (m) {
      if (!isUuid(m[2])) return refuse(`"/${m[1]}/:id" needs the item's id from a tool result, not a title`)
      allowed = ITEM_ROUTES[m[1]]
      pathname = `/${m[1]}/${m[2].toLowerCase()}`
    }
  }
  if (!allowed) {
    return refuse(
      'not a page the assistant may open. Allowed: /, /ask, /search, /new, /series/:id, /book/:id, /merch/:id, /merchandise, /collection, /profile',
    )
  }

  let params: URLSearchParams
  try {
    params = new URLSearchParams(query)
  } catch {
    return refuse('query string could not be read')
  }
  const out = new URLSearchParams()
  for (const [key, value] of params) {
    const check = allowed[key]
    if (!check) {
      const names = Object.keys(allowed)
      return refuse(`"${key}" is not a parameter of ${pathname}. ${names.length ? 'Allowed: ' + names.join(', ') : 'This page takes no parameters'}`)
    }
    if (out.has(key)) return refuse(`"${key}" is given twice; join values with commas`)
    if (!check(value)) {
      return refuse(`"${key}" has a value ${pathname} cannot read. Filters take ids from tool results (comma separated), not names`)
    }
    out.set(key, value.trim())
  }
  const qs = out.toString()
  return { ok: true, path: qs ? `${pathname}?${qs}` : pathname }
}
