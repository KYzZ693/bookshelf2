#!/usr/bin/env node
// Uploads the Opus-verified cover pictures of one group (.pipeline/enrich/covers-verified-<group>.json, decision "accept").
//
//   node scripts/upload-verified-covers.mjs --group=c            dry run (default): converts to scripts/.cache/covers/<group>/upload/,
//                                                                writes the SQL files. Never reads the secret key, never contacts Supabase.
//   node scripts/upload-verified-covers.mjs --group=c --apply    uploads the webp files to the "covers" bucket and adds the entries
//                                                                to scripts/cover-overrides.json (needs SUPABASE_SECRET_KEY in .env.local).
//   node scripts/upload-verified-covers.mjs --group=c --rollback removes this group's entries from scripts/cover-overrides.json.
//                                                                Run it together with .pipeline/enrich/covers-<group>.rollback.sql,
//                                                                otherwise the next import puts the covers back from the overrides.
//
// Same storage layout as scripts/rehost-covers.mjs (trim mode): flat/<source_ref with : -> ->-v1-168|320|568.webp, which
// responsiveImage() in src/lib/images.ts serves. Pictures are never enlarged; the aspect ratio is kept.
// Output: .pipeline/enrich/covers-<group>.sql (set cover_url only where it is null/empty) and covers-<group>.rollback.sql.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { createClient } from '@supabase/supabase-js'
import { CACHE_DIR, ROOT, fail, loadEnv, parseArgs } from './import/core.mjs'

const BUCKET = 'covers'
const WIDTHS = [168, 320, 568]
const OVERRIDES = path.join(ROOT, 'scripts', 'cover-overrides.json')

const args = parseArgs(process.argv.slice(2))
const GROUP = args.group
const APPLY = args.apply === true
const ROLLBACK = args.rollback === true
if (APPLY && ROLLBACK) fail('use either --apply or --rollback')
if (!GROUP || GROUP === true || !/^[a-z0-9-]+$/i.test(GROUP)) fail('--group=<key> is required (e.g. --group=c)')

const input = path.join(ROOT, '.pipeline', 'enrich', `covers-verified-${GROUP}.json`)
if (!fs.existsSync(input)) fail(`missing ${path.relative(ROOT, input)}`)
const accepted = JSON.parse(fs.readFileSync(input, 'utf8')).books.filter((b) => b.decision === 'accept')
if (ROLLBACK) {
  const file = JSON.parse(fs.readFileSync(OVERRIDES, 'utf8'))
  let removed = 0
  for (const b of accepted) {
    if (file.covers && b.ref in file.covers) {
      delete file.covers[b.ref]
      removed++
    }
  }
  fs.writeFileSync(OVERRIDES, JSON.stringify(file, null, 1) + '\n')
  console.log(`upload-verified-covers: group=${GROUP} rollback: removed ${removed} entries from scripts/cover-overrides.json`)
  console.log(`  now run .pipeline/enrich/covers-${GROUP}.rollback.sql on the database (the uploaded files stay in the bucket).`)
  process.exit(0)
}
const outDir = path.join(CACHE_DIR, 'covers', GROUP, 'upload')
fs.mkdirSync(outDir, { recursive: true })

// The dry run reads only the public project URL from .env; .env.local (with the secret key) is read only under --apply.
function publicEnv() {
  const env = {}
  const p = path.join(ROOT, '.env')
  if (fs.existsSync(p))
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(VITE_SUPABASE_URL|SUPABASE_URL)\s*=\s*(.*?)\s*$/)
      if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
  if (process.env.VITE_SUPABASE_URL) env.VITE_SUPABASE_URL = process.env.VITE_SUPABASE_URL
  return env
}
const env = APPLY ? loadEnv() : publicEnv()
const base = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
if (!/^https?:\/\//.test(base)) fail('VITE_SUPABASE_URL is missing in .env')
const publicUrl = (p) => `${base}/storage/v1/object/public/${BUCKET}/${p}`
const sq = (s) => `'${String(s).replace(/'/g, "''")}'`

const rows = []
const perPublisher = {}
let totalBytes = 0
for (const b of accepted) {
  if (!b.ref || !/^[0-9a-f-]{36}$/i.test(b.book_id ?? '')) fail(`bad row (ref/book_id): ${JSON.stringify(b).slice(0, 200)}`)
  const src = path.resolve(ROOT, b.file ?? '')
  if (!b.file || !fs.existsSync(src)) fail(`file missing for ${b.ref}: ${b.file}`)
  const stem = b.ref.replace(/:/g, '-')
  const bytes = []
  const files = []
  for (const w of WIDTHS) {
    const name = `${stem}-v1-${w}.webp`
    const buf = await sharp(src).resize({ width: w, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer()
    fs.writeFileSync(path.join(outDir, name), buf)
    files.push({ name, path: `flat/${name}` })
    bytes.push(buf.length)
  }
  const size = bytes.reduce((a, c) => a + c, 0)
  totalBytes += size
  const p = (perPublisher[b.publisher] ??= { books: 0, bytes: 0 })
  p.books++
  p.bytes += size
  rows.push({ id: b.book_id, ref: b.ref, files, url: publicUrl(files[files.length - 1].path) })
}

const ids = new Set(rows.map((r) => r.id))
if (ids.size !== rows.length) fail('duplicate book_id in the accepted list')
const refs = new Set(rows.map((r) => r.ref))
if (refs.size !== rows.length) fail('duplicate ref in the accepted list')

const values = rows.map((r) => `  (${sq(r.id)}::uuid, ${sq(r.url)})`).join(',\n')
const enrich = path.join(ROOT, '.pipeline', 'enrich')
fs.writeFileSync(
  path.join(enrich, `covers-${GROUP}.sql`),
  `-- Verified covers, group ${GROUP}: ${rows.length} books. Sets cover_url only where it is empty. Series covers follow automatically (trigger books_series_cover).\nbegin;\nupdate public.books b\n   set cover_url = v.url\n  from (values\n${values}\n  ) as v(id, url)\n where b.id = v.id\n   and (b.cover_url is null or b.cover_url = '');\ncommit;\n`,
)
fs.writeFileSync(
  path.join(enrich, `covers-${GROUP}.rollback.sql`),
  `-- Rollback of covers-${GROUP}.sql: clears the cover only where it still equals the new URL.\n-- Also run: node scripts/upload-verified-covers.mjs --group=${GROUP} --rollback (removes the overrides; otherwise the next import restores them).\nbegin;\nupdate public.books b\n   set cover_url = null\n  from (values\n${values}\n  ) as v(id, url)\n where b.id = v.id\n   and b.cover_url = v.url;\ncommit;\n`,
)

const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`
console.log(`upload-verified-covers: group=${GROUP} ${APPLY ? 'APPLY' : 'dry run (nothing is uploaded, Supabase is not contacted)'}`)
console.log(`  ${rows.length} accepted books, ${rows.length * WIDTHS.length} webp files in ${path.relative(ROOT, outDir)}, total ${mb(totalBytes)}`)
for (const [name, p] of Object.entries(perPublisher)) console.log(`  ${name}: ${p.books} books, ${mb(p.bytes)}`)
console.log(`  wrote .pipeline/enrich/covers-${GROUP}.sql and covers-${GROUP}.rollback.sql`)

if (!APPLY) {
  console.log('  dry run: add --apply to upload and update scripts/cover-overrides.json.')
} else {
  const secret = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) fail('--apply needs SUPABASE_SECRET_KEY in .env.local')
  if (secret.startsWith('sb_publishable_')) fail('SUPABASE_SECRET_KEY holds the publishable key.')
  const writer = createClient(base, secret, { auth: { persistSession: false, autoRefreshToken: false } })
  const overrides = {}
  let n = 0
  for (const r of rows) {
    for (const f of r.files) {
      const buf = fs.readFileSync(path.join(outDir, f.name))
      const { error } = await writer.storage.from(BUCKET).upload(f.path, buf, { contentType: 'image/webp', cacheControl: '31536000', upsert: true })
      if (error) fail(`upload ${f.path}: ${error.message}`)
      n++
    }
    overrides[r.ref] = r.url
    process.stdout.write(`\r  uploaded ${n}/${rows.length * WIDTHS.length}`)
  }
  process.stdout.write('\n')
  const file = JSON.parse(fs.readFileSync(OVERRIDES, 'utf8'))
  // Keep the existing order and append new keys, so the git diff shows only the added covers.
  file.covers = { ...(file.covers ?? {}), ...overrides }
  fs.writeFileSync(OVERRIDES, JSON.stringify(file, null, 1) + '\n')
  console.log(`  ${Object.keys(overrides).length} entries written to scripts/cover-overrides.json`)
}
