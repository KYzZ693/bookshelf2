// Bundle budget for the built app (run `npm run build` first, then `npm run check:bundle`).
//
// 1. Initial JS = the entry script + every modulepreload in dist/index.html, summed as gzip. It must stay under
//    INITIAL_JS_GZIP_BUDGET (the measured size plus ~5 %).
// 2. Every other JS chunk in dist/assets is lazy (a route, the login scene, ...). None may exceed
//    LAZY_CHUNK_GZIP_BUDGET gzip, except the chunks listed in LAZY_EXCEPTIONS (the 3D merchandise viewer).
// Node built-ins only. Exits 1 on a violation so it can run in CI after the build.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join, basename } from 'node:path'

const KB = 1024
/**
 * Entry + modulepreloads, gzip. Measured 2026-12-04 after the login scene became a lazy chunk: 219.6 KB JS and 13.1 KB
 * CSS (before it: 227.1 and 15.2); the budgets are those numbers + 5 %. Raise one on purpose, with a reason, never to
 * make a build pass.
 * 2026-12-10: CSS 14 -> 14.5 KB for the publisher shelf in the home hero (direction B). It is the first screen, so its
 * CSS cannot be lazy without the shelf popping in late; the search page's new styles were moved to lazy CSS instead.
 * Measured 14.3 KB after that.
 */
const INITIAL_JS_GZIP_BUDGET = 231 * KB
const INITIAL_CSS_GZIP_BUDGET = 14.5 * KB
const LAZY_CHUNK_GZIP_BUDGET = 60 * KB
const LAZY_EXCEPTIONS = [/^MerchViewer-/]

const dist = join(import.meta.dirname, '..', 'dist')
const indexPath = join(dist, 'index.html')
if (!existsSync(indexPath)) {
  console.error('dist/index.html not found: run `npm run build` first.')
  process.exit(1)
}

const html = readFileSync(indexPath, 'utf8')
// Works with any base path ("/" or "/bookshelf2/"): only the part after "assets/" matters.
const assetOf = (href) => href.match(/assets\/([^"'?#]+)/)?.[1]
const initialJs = new Set()
const initialCss = new Set()
for (const m of html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g)) initialJs.add(assetOf(m[1]))
for (const m of html.matchAll(/<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+)"/g)) initialJs.add(assetOf(m[1]))
for (const m of html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]*assets\/[^"]+)"/g)) initialCss.add(assetOf(m[1]))
initialJs.delete(undefined)
initialCss.delete(undefined)

const sizeOf = (file) => {
  const buf = readFileSync(join(dist, 'assets', file))
  return { raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length }
}
const kb = (n) => `${(n / KB).toFixed(1)} KB`.padStart(10)
const row = (name, s) => `  ${name.padEnd(44)}${kb(s.raw)}${kb(s.gzip)}`

const sum = (files) => [...files].map(sizeOf).reduce((a, s) => ({ raw: a.raw + s.raw, gzip: a.gzip + s.gzip }), { raw: 0, gzip: 0 })
const byGzip = (files) => [...files].sort((a, b) => sizeOf(b).gzip - sizeOf(a).gzip)

let failed = false
const fail = (msg) => {
  failed = true
  console.error(`FAIL ${msg}`)
}

console.log(`\nInitial JS (entry + modulepreloads)${'raw'.padStart(18)}${'gzip'.padStart(10)}`)
for (const f of byGzip(initialJs)) console.log(row(f, sizeOf(f)))
const js = sum(initialJs)
console.log(row('TOTAL initial JS', js))
console.log(`  budget ${kb(INITIAL_JS_GZIP_BUDGET).trim()} gzip`)
if (js.gzip > INITIAL_JS_GZIP_BUDGET) fail(`initial JS is ${kb(js.gzip).trim()} gzip, over the ${kb(INITIAL_JS_GZIP_BUDGET).trim()} budget`)

console.log(`\nInitial CSS${'raw'.padStart(51)}${'gzip'.padStart(10)}`)
for (const f of initialCss) console.log(row(f, sizeOf(f)))
const css = sum(initialCss)
console.log(`  budget ${kb(INITIAL_CSS_GZIP_BUDGET).trim()} gzip`)
if (css.gzip > INITIAL_CSS_GZIP_BUDGET) fail(`initial CSS is ${kb(css.gzip).trim()} gzip, over the ${kb(INITIAL_CSS_GZIP_BUDGET).trim()} budget`)

const lazy = readdirSync(join(dist, 'assets')).filter((f) => f.endsWith('.js') && !initialJs.has(f))
console.log(`\nLazy chunks, largest first (limit ${kb(LAZY_CHUNK_GZIP_BUDGET).trim()} gzip)${'raw'.padStart(6)}${'gzip'.padStart(10)}`)
for (const f of byGzip(lazy).slice(0, 12)) console.log(row(f, sizeOf(f)))
for (const f of lazy) {
  if (LAZY_EXCEPTIONS.some((re) => re.test(basename(f)))) continue
  const { gzip } = sizeOf(f)
  if (gzip > LAZY_CHUNK_GZIP_BUDGET) fail(`lazy chunk ${f} is ${kb(gzip).trim()} gzip, over the ${kb(LAZY_CHUNK_GZIP_BUDGET).trim()} limit`)
}

console.log(failed ? '\nBundle budget FAILED' : '\nBundle budget OK')
process.exit(failed ? 1 : 0)
