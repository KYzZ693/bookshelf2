#!/usr/bin/env node
// Re-hosts cover pictures in our own storage bucket ("covers"), in two modes.
//
//   node scripts/rehost-covers.mjs --publisher=amarin --mode=trim                 dry run (the default): nothing is uploaded
//   node scripts/rehost-covers.mjs --publisher=amarin --mode=trim --apply         upload + write scripts/cover-overrides.json
//   node scripts/rehost-covers.mjs --publisher=all --mode=thumb --limit=200       dry run on a sample, prints the projected size
//
// Options:
//   --publisher=<name|key|all>  a publisher name (case-insensitive, part of it is enough: "amarin") or a source_ref
//                               prefix ("amarin" matches amarin:123). "all" = every book with a cover.
//   --mode=trim|thumb
//   --hosts=a,b                 only covers on these hosts (thumb mode defaults to THUMB_HOSTS below)
//   --limit=N                   process at most N covers (a sample)
//   --apply                     upload to the bucket (and, in trim mode, update cover-overrides.json). Needs
//                               SUPABASE_SECRET_KEY in .env.local; without --apply the secret key is never read.
//   --allow-large               thumb mode: allow the bucket to grow above 800 MB in total
//
// mode=trim   Mock-up covers (Amarin 1185x1185 squares with transparent / blank margins, the DEX and Sataporn squares).
//             The picture is trimmed to its content; it is kept only if the trimmed shape is a book cover (ratio 0.60 to
//             0.80, at least 300 px wide). Others are "rejected" (angled mock-ups: they go to the cover rescrape list).
//             Stored as flat/<source_ref with : -> ->-v1-168|320|568.webp, the same naming as the Luckpim flat covers, which
//             responsiveImage() in src/lib/images.ts already serves. cover-overrides.json keeps them across imports.
// mode=thumb  Weight. Hosts whose covers average over 300 KB get 168 and 320 px copies, stored as
//             thumb/<first 16 hex of sha1(cover_url)>-168|320.webp. cover_url stays the original; images.ts maps to the
//             thumbnail once THUMBS_ENABLED is true there (it is false: nothing changes for users until the owner runs
//             this with --apply and checks the bucket).
//
// A report is written to scripts/.cache/rehost-<mode>-report.json on every run.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { createClient } from '@supabase/supabase-js'
import { CACHE_DIR, ROOT, fail, loadEnv, parseArgs, sleep } from './import/core.mjs'
import { sha1Hex } from '../src/lib/sha1.ts'

// KEEP IN SYNC with THUMB_HOSTS in src/lib/images.ts.
const THUMB_HOSTS = [
  'gm.lnwfile.com', 'cj.lnwfile.com', 'du.lnwfile.com', 'di.lnwfile.com', 'dw.lnwfile.com',
  'apimain.burapatcomics.com', 'www.hongsamut.com', 'yumeyaclub.com', 'amarinbooks.com', 'satapornbooks.com', 'www.bongkoch.com',
]
const BUCKET = 'covers'
const TRIM_WIDTHS = [168, 320, 568]
const THUMB_WIDTHS = [168, 320]
const MAX_BUCKET_BYTES = 800 * 1024 * 1024
const OVERRIDES = path.join(ROOT, 'scripts', 'cover-overrides.json')
const CONCURRENCY = 6

// ---------------------------------------------------------------------------
// The browser's pure-JS sha1 (src/lib/sha1.ts) must give the same file names as Node's crypto: check it first.
// ---------------------------------------------------------------------------
function checkSha1() {
  const samples = ['', 'abc', 'https://gm.lnwfile.com/_/gm/_raw/ab/cd/ef.jpg', 'https://amarinbooks.com/ภาพ/ปก 1.jpg', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(1000), '🙂 emoji']
  for (const s of samples) {
    const want = crypto.createHash('sha1').update(s, 'utf8').digest('hex')
    const got = sha1Hex(s)
    if (want !== got) fail(`src/lib/sha1.ts disagrees with node crypto for ${JSON.stringify(s.slice(0, 40))}: ${got} != ${want}. Thumbnail names would not match the browser.`)
  }
}

// ---------------------------------------------------------------------------
const args = parseArgs(process.argv.slice(2))
const MODE = args.mode
const APPLY = args.apply === true
const ALLOW_LARGE = args['allow-large'] === true
const LIMIT = args.limit ? Number(args.limit) : Infinity
if (!['trim', 'thumb'].includes(MODE)) fail('--mode=trim or --mode=thumb is required')
if (!args.publisher || args.publisher === true) fail('--publisher=<name|key|all> is required')
if (!Number.isFinite(LIMIT) && args.limit) fail('--limit must be a number')
const HOSTS = args.hosts && args.hosts !== true ? String(args.hosts).split(',').map((h) => h.trim().toLowerCase()).filter(Boolean) : MODE === 'thumb' ? THUMB_HOSTS : null

checkSha1()

const env = loadEnv()
const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
if (!/^https?:\/\//.test(url)) fail('VITE_SUPABASE_URL is missing in .env')
const publishable = env.VITE_SUPABASE_PUBLISHABLE_KEY
if (!publishable) fail('VITE_SUPABASE_PUBLISHABLE_KEY is missing in .env')
const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } }
// Reading goes through the publishable key, like the website. The secret key is read only for --apply.
const reader = createClient(url, publishable, clientOptions)
let writer = null
if (APPLY) {
  const secret = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) fail('--apply needs SUPABASE_SECRET_KEY in .env.local (Dashboard -> Project Settings -> API Keys -> Secret keys).')
  if (secret.startsWith('sb_publishable_')) fail('SUPABASE_SECRET_KEY holds the publishable key.')
  writer = createClient(url, secret, clientOptions)
}

const hostOf = (u) => {
  try {
    return new URL(u).host.toLowerCase()
  } catch {
    return null
  }
}
const ours = (u) => u.startsWith(`${url}/storage/`)

// Hosts whose robots.txt disallows crawling: never download from them, not even in a dry run.
// (mp-static.se-ed.com says "User-agent: *  Disallow: /".) Covers already stored on them keep their links.
const BLOCKED_HOSTS = ['mp-static.se-ed.com']
const blocked = (u) => BLOCKED_HOSTS.includes(hostOf(u))

async function loadBooks() {
  const { data: pubs, error: pe } = await reader.from('publishers').select('id, name')
  if (pe) fail(`reading publishers: ${pe.message}`)
  const pubName = new Map(pubs.map((p) => [p.id, p.name]))
  const want = String(args.publisher).toLowerCase()
  const rows = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await reader
      .from('books')
      .select('id, source_ref, cover_url, publisher_id, series:series(publisher_id)')
      .not('cover_url', 'is', null)
      .not('source_ref', 'is', null)
      .order('source_ref')
      .range(from, from + 999)
    if (error) fail(`reading books: ${error.message}`)
    rows.push(...data)
    if (data.length < 1000) break
  }
  return rows
    .map((b) => ({ id: b.id, ref: b.source_ref, cover: b.cover_url, publisher: pubName.get(b.publisher_id ?? b.series?.publisher_id) ?? '(none)' }))
    .filter((b) => want === 'all' || b.publisher.toLowerCase().includes(want) || b.ref.toLowerCase().startsWith(`${want}:`))
    .filter((b) => !ours(b.cover))
    .filter((b) => !blocked(b.cover))
    .filter((b) => !HOSTS || HOSTS.includes(hostOf(b.cover)))
}

// amarinbooks.com has unencoded Thai paths: browsers encode them, fetch needs it too (decode first so nothing is double-encoded).
const safeUrl = (u) => {
  try {
    return encodeURI(decodeURI(u))
  } catch {
    return u
  }
}

async function download(u) {
  if (blocked(u)) throw new Error(`${hostOf(u)} disallows crawling in robots.txt`)
  let last
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(safeUrl(u), { signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; BookShelfCoverRehost/1.0)' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return Buffer.from(await res.arrayBuffer())
    } catch (e) {
      last = e
      await sleep(500 * attempt)
    }
  }
  throw last
}

const webp = (input, width, quality) => sharp(input).resize({ width, withoutEnlargement: true }).webp({ quality }).toBuffer()

/** trim mode: one cover -> { status, ratio, files: [{ path, buf }] } */
async function trimOne(b) {
  const buf = await download(b.cover)
  const { data, info } = await sharp(buf).trim({ threshold: 12 }).toBuffer({ resolveWithObject: true })
  const ratio = info.width / info.height
  const result = { ratio: Number(ratio.toFixed(3)), trimmed: `${info.width}x${info.height}`, files: [] }
  if (ratio < 0.6 || ratio > 0.8 || info.width < 300) return { ...result, status: 'rejected' }
  const safe = b.ref.replace(/:/g, '-')
  for (const w of TRIM_WIDTHS) result.files.push({ path: `flat/${safe}-v1-${w}.webp`, buf: await webp(data, w, 78) })
  return { ...result, status: 'accepted' }
}

/** thumb mode: one cover URL -> { status, files } */
async function thumbOne(coverUrl) {
  const buf = await download(coverUrl)
  const stem = sha1Hex(coverUrl).slice(0, 16)
  const files = []
  for (const w of THUMB_WIDTHS) files.push({ path: `thumb/${stem}-${w}.webp`, buf: await webp(buf, w, 75) })
  return { status: 'accepted', original_bytes: buf.length, files }
}

async function pool(items, worker) {
  let next = 0
  let done = 0
  const run = async () => {
    while (next < items.length) {
      const i = next++
      await worker(items[i], i)
      done++
      if (done % 20 === 0 || done === items.length) process.stdout.write(`\r  ${done}/${items.length}`)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, run))
  process.stdout.write('\n')
}

/** Total size of everything in the bucket (needs the secret key: listing is not public). */
async function bucketBytes(db, prefix = '') {
  let total = 0
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.storage.from(BUCKET).list(prefix, { limit: 1000, offset })
    if (error) fail(`listing the ${BUCKET} bucket: ${error.message}`)
    for (const f of data) total += f.id ? Number(f.metadata?.size ?? 0) : await bucketBytes(db, prefix ? `${prefix}/${f.name}` : f.name)
    if (data.length < 1000) break
  }
  return total
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`
const kb = (n) => `${(n / 1024).toFixed(0)} KB`

async function upload(files) {
  for (const f of files) {
    const { error } = await writer.storage.from(BUCKET).upload(f.path, f.buf, { contentType: 'image/webp', cacheControl: '31536000', upsert: true })
    if (error) throw new Error(`upload ${f.path}: ${error.message}`)
  }
}

async function main() {
  console.log(`rehost-covers: mode=${MODE} publisher=${args.publisher}${HOSTS ? ` hosts=${HOSTS.length}` : ''} ${APPLY ? 'APPLY' : 'dry run (nothing is uploaded)'}`)
  let books = await loadBooks()
  console.log(`  ${books.length} books with a cover to look at`)
  const report = { mode: MODE, publisher: args.publisher, apply: APPLY, at: new Date().toISOString(), items: [] }

  if (MODE === 'trim') {
    if (books.length > LIMIT) books = books.slice(0, LIMIT)
    const overrides = {}
    await pool(books, async (b) => {
      const item = { ref: b.ref, publisher: b.publisher, cover: b.cover }
      try {
        const r = await trimOne(b)
        Object.assign(item, { status: r.status, ratio: r.ratio, trimmed: r.trimmed })
        if (r.status === 'accepted') {
          item.bytes = r.files.map((f) => f.buf.length)
          if (APPLY) {
            await upload(r.files)
            overrides[b.ref] = writer.storage.from(BUCKET).getPublicUrl(r.files[r.files.length - 1].path).data.publicUrl
          }
        }
      } catch (e) {
        Object.assign(item, { status: 'error', error: String(e.message ?? e) })
      }
      report.items.push(item)
    })
    const by = (s) => report.items.filter((i) => i.status === s)
    const accepted = by('accepted')
    const bytes = accepted.reduce((n, i) => n + i.bytes.reduce((a, c) => a + c, 0), 0)
    report.summary = { books: books.length, accepted: accepted.length, rejected: by('rejected').length, errors: by('error').length, new_bytes: bytes }
    console.log(`  accepted ${accepted.length}, rejected ${by('rejected').length} (not book-shaped after trimming: rescrape list), errors ${by('error').length}`)
    console.log(`  new files: ${accepted.length * TRIM_WIDTHS.length} (${mb(bytes)}, ${accepted.length ? kb(bytes / accepted.length) : '0 KB'} per cover)`)
    if (APPLY && accepted.length) {
      const file = JSON.parse(fs.readFileSync(OVERRIDES, 'utf8'))
      const covers = { ...(file.covers ?? {}), ...overrides }
      file.covers = Object.fromEntries(Object.entries(covers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      fs.writeFileSync(OVERRIDES, JSON.stringify(file, null, 2) + '\n')
      console.log(`  uploaded; ${Object.keys(overrides).length} covers written to scripts/cover-overrides.json (run the importer for those publishers to apply them)`)
    }
  } else {
    const urls = [...new Set(books.map((b) => b.cover))]
    const sample = urls.length > LIMIT ? urls.slice(0, LIMIT) : urls
    console.log(`  ${urls.length} distinct cover URLs${sample.length < urls.length ? `, processing a sample of ${sample.length}` : ''}`)
    // Make the thumbnails of `list`; upload them as they are made when `send`.
    const make = async (list, send) => {
      const items = []
      await pool(list, async (u) => {
        const item = { cover: u, host: hostOf(u) }
        try {
          const r = await thumbOne(u)
          item.status = r.status
          item.original_bytes = r.original_bytes
          item.bytes = r.files.map((f) => f.buf.length)
          if (send) await upload(r.files)
        } catch (e) {
          Object.assign(item, { status: 'error', error: String(e.message ?? e) })
        }
        items.push(item)
      })
      return items
    }
    const average = (items) => {
      const ok = items.filter((i) => i.status === 'accepted')
      const per = (pick) => (ok.length ? ok.reduce((n, i) => n + pick(i), 0) / ok.length : 0)
      return { ok: ok.length, thumb: per((i) => i.bytes.reduce((a, c) => a + c, 0)), original: per((i) => i.original_bytes) }
    }
    if (APPLY) {
      // Measure a small batch first, so the size limit is checked before anything is uploaded.
      console.log('  measuring a batch of 50 before uploading')
      const probe = average(await make(sample.slice(0, 50), false))
      const projectedUpload = Math.round(probe.thumb * sample.length)
      const existing = await bucketBytes(writer)
      const total = existing + projectedUpload
      console.log(`  bucket today ${mb(existing)}; this run adds about ${mb(projectedUpload)}, so about ${mb(total)} (limit ${mb(MAX_BUCKET_BYTES)} unless --allow-large)`)
      if (total > MAX_BUCKET_BYTES && !ALLOW_LARGE) fail(`The ${BUCKET} bucket would grow to about ${mb(total)}. Check the storage plan, then add --allow-large (or lower --limit / narrow --hosts).`)
    }
    report.items = await make(sample, APPLY)
    const avg = average(report.items)
    const projected = Math.round(avg.thumb * urls.length)
    report.summary = { urls: urls.length, processed: sample.length, ok: avg.ok, errors: report.items.length - avg.ok, avg_thumb_bytes: Math.round(avg.thumb), avg_original_bytes: Math.round(avg.original), projected_new_bytes: projected }
    console.log(`  ok ${avg.ok}, errors ${report.items.length - avg.ok}; average ${kb(avg.original)} original -> ${kb(avg.thumb)} for both thumbnails`)
    console.log(`  projected new storage for all ${urls.length} covers: ${mb(projected)}`)
    if (APPLY) console.log(`  uploaded ${avg.ok * THUMB_WIDTHS.length} files. Set THUMBS_ENABLED = true in src/lib/images.ts after checking a few of them.`)
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true })
  const out = path.join(CACHE_DIR, `rehost-${MODE}-report.json`)
  fs.writeFileSync(out, JSON.stringify(report, null, 1))
  console.log(`  report: ${path.relative(ROOT, out)}`)
  if (!APPLY) console.log('  dry run: nothing was uploaded and no file but the report was written. Add --apply to upload.')
}

main().catch((e) => fail(String(e?.message ?? e)))
