#!/usr/bin/env node
// Moves the merchandise of a merchandise-only series into the series of books it belongs to
// (the mapping lives in scripts/series-links.json), then removes the emptied series.
//
// Rules:
//   - only a series with NO books is moved: two series of books are never merged,
//     even when they have the same title from different publishers;
//   - idempotent: a publisher import may recreate the empty series, the next run clears it again.
//
//   node scripts/link-series.mjs --dry-run     show what would move
//   node scripts/link-series.mjs               apply (needs SUPABASE_SECRET_KEY)
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, createDb, fail, loadEnv } from './import/core.mjs'

const dry = process.argv.includes('--dry-run')
const links = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'series-links.json'), 'utf8')).links
const db = createDb(loadEnv(), { write: !dry })
if (!db) fail('No database connection.')

const refs = [...new Set([...Object.keys(links), ...Object.values(links)])]
const { data: rows, error } = await db.from('series').select('id, source_ref, title').in('source_ref', refs)
if (error) fail(error.message)
const byRef = new Map(rows.map((r) => [r.source_ref, r]))

let moved = 0
let removed = 0
for (const [fromRef, toRef] of Object.entries(links)) {
  const from = byRef.get(fromRef)
  const to = byRef.get(toRef)
  if (!from) continue // nothing to do (already linked, or not imported)
  if (!to) {
    console.log(`  skip: "${from.title}" -> ${toRef} is not in the catalog`)
    continue
  }
  const { count: books } = await db.from('books').select('id', { count: 'exact', head: true }).eq('series_id', from.id)
  if (books) {
    console.log(`  skip: "${from.title}" has ${books} book(s); only merchandise-only series are linked`)
    continue
  }
  const { data: items, error: me } = await db.from('merchandise').select('id').eq('series_id', from.id)
  if (me) fail(me.message)
  console.log(`  ${dry ? 'would move' : 'move'} ${items.length} merchandise: "${from.title}" -> "${to.title}"`)
  if (dry) continue
  if (items.length) {
    const { error: ue } = await db.from('merchandise').update({ series_id: to.id }).eq('series_id', from.id)
    if (ue) fail(ue.message)
    moved += items.length
  }
  const { error: de } = await db.from('series').delete().eq('id', from.id)
  if (de) fail(de.message)
  removed++
}
console.log(dry ? '\nDry run: nothing was written.' : `\nDone: ${moved} merchandise moved, ${removed} empty series removed.`)
