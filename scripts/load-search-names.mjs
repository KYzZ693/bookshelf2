#!/usr/bin/env node
// Turns the hidden search names file into SQL for public.series_search_names (migration 20261210000100).
//
// It NEVER writes to the database and never uses a secret key. It reads the names file, looks the series
// up read-only (through the Supabase CLI's read-only query, or a snapshot file), prints a report and
// writes two SQL files. The coordinator applies the SQL later, after the owner says yes:
//   npx supabase db query --remote --yes -f .pipeline/enrich/search-names.sql
//
//   node scripts/load-search-names.mjs                         reads scripts/search-names.json
//   node scripts/load-search-names.mjs --file=<names.json>     another names file
//   node scripts/load-search-names.mjs --series-file=<f.json>  series from a snapshot, no network:
//                                                              [{ "source_ref", "title", "original_title" }, ...]
//   node scripts/load-search-names.mjs --workdir=<dir>         the linked Supabase project to read from (default: this checkout)
//   node scripts/load-search-names.mjs --out-dir=<dir>         where the SQL goes (default .pipeline/enrich)
//   node scripts/load-search-names.mjs --split=5000            also cut the insert into part files of 5000 rows
//   node scripts/load-search-names.mjs --no-long-vowels        do not add the "yuusha" spellings (see below)
//   node scripts/load-search-names.mjs --no-write              report only
//
// Names file (the contract with the data track):
//   { "series": { "<series.source_ref>": [ { "name", "lang": "th|en|ja|ja-Latn", "source", "source_url" }, ... ] } }
//
// What is dropped, and reported:
//   - names whose series_ref is not in the database;
//   - invalid entries (empty or over 300 characters, unknown lang, no source);
//   - duplicates within a series (compared like the table's unique index: lower(name));
//   - names that only repeat what the series' title or original_title already contains.
// What is added: for a romaji name with a long-vowel mark ("Yūsha", "Tōkyō") search_norm() folds the mark
// ("yusha", "tokyo"), which does not contain what people type from kana ("yuusha", "toukyou"). The
// doubled spellings are stored as extra rows (source "derived-long-vowel"), so the SQL stays simple.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const LANGS = ['th', 'en', 'ja', 'ja-Latn']
export const LONG_VOWEL_SOURCE = 'derived-long-vowel'
const ROWS_PER_STATEMENT = 500

const FOLD = { ā: 'a', â: 'a', ī: 'i', î: 'i', ū: 'u', û: 'u', ē: 'e', ê: 'e', ō: 'o', ô: 'o' }
const fold = (s) => s.normalize('NFKC').toLowerCase().replace(/[āâīîūûēêōô]/g, (c) => FOLD[c])
/** The same as public.search_norm() and src/lib/searchText.ts searchNorm(): punctuation reads as spaces. */
export const searchNorm = (s) => fold(s).replace(/[\s!-/:-@[-`{-~‐-―‘’‚“”„‥…・･、。「」『』〜]+/g, ' ').trim()
// "Already in the title" is judged WITHOUT folding punctuation: titles are searched as they are written, so
// "Re Zero" is not a repeat of the title "Re:Zero" - it is exactly the name that makes "re zero" work.
const squash = (s) => fold(s).replace(/\s+/g, ' ').trim()
/** How the table's unique index compares two names of one series. */
const indexKey = (s) => s.toLowerCase()

const LONG = /[āâīîūûēêōôĀÂĪÎŪÛĒÊŌÔ]/
/** "Yūsha" -> ["Yuusha"]; "Tōkyō" -> ["Toukyou", "Tookyoo"]. Empty when the name has no long-vowel mark. */
export function longVowelSpellings(name) {
  if (!LONG.test(name)) return []
  const spell = (o) =>
    name.replace(/[āâīîūûēêōôĀÂĪÎŪÛĒÊŌÔ]/g, (c) => {
      const lower = c.toLowerCase()
      const base = FOLD[lower]
      const pair = base === 'o' ? o : base + base
      return c === lower ? pair : pair[0].toUpperCase() + pair.slice(1)
    })
  return [...new Set([spell('ou'), spell('oo')])]
}

/**
 * Checks the names against the series and decides what to load.
 * `series`: [{ source_ref, title, original_title }]. Returns the rows to insert and everything for the report.
 */
export function planNames(namesFile, series, { longVowels = true } = {}) {
  const byRef = new Map(series.map((s) => [s.source_ref, s]))
  const report = {
    seriesInFile: 0,
    seriesMatched: 0,
    seriesWithRows: 0,
    namesInFile: 0,
    unknownRefs: [], // [{ series_ref, names }]
    invalid: [], // [{ series_ref, name, reason }]
    duplicates: [], // [{ series_ref, name }]
    repeatsTitle: [], // [{ series_ref, name, field }]
    perLang: Object.fromEntries(LANGS.map((l) => [l, 0])),
    perSource: {},
    derived: 0,
  }
  const rows = []
  const entries = namesFile && typeof namesFile.series === 'object' && namesFile.series ? Object.entries(namesFile.series) : null
  if (!entries) throw new Error('The names file has no "series" object.')

  for (const [ref, list] of entries) {
    report.seriesInFile++
    const names = Array.isArray(list) ? list : []
    report.namesInFile += names.length
    const s = byRef.get(ref)
    if (!s) {
      report.unknownRefs.push({ series_ref: ref, names: names.length })
      continue
    }
    report.seriesMatched++
    const shown = [
      ['title', squash(s.title ?? '')],
      ['original_title', squash(s.original_title ?? '')],
    ].filter(([, v]) => v)
    const seen = new Set()
    let kept = 0

    const consider = (entry, derived) => {
      const name = typeof entry?.name === 'string' ? entry.name.normalize('NFC').replace(/\s+/g, ' ').trim() : ''
      const bad = (reason) => void (derived || report.invalid.push({ series_ref: ref, name: String(entry?.name ?? ''), reason }))
      if (!name) return bad('empty name')
      if ([...name].length > 300) return bad('over 300 characters')
      if (!LANGS.includes(entry.lang)) return bad(`unknown lang "${entry.lang}"`)
      const source = typeof entry.source === 'string' ? entry.source.trim() : ''
      if (!source || source.length > 60) return bad('missing or too long source')
      const url = typeof entry.source_url === 'string' && /^https?:\/\/\S+$/i.test(entry.source_url.trim()) ? entry.source_url.trim() : null
      if (entry.source_url && !url) return bad('source_url is not an http(s) URL')
      const key = indexKey(name)
      if (seen.has(key)) return void (derived || report.duplicates.push({ series_ref: ref, name }))
      const norm = squash(name)
      const repeat = shown.find(([, v]) => v.includes(norm))
      if (repeat) return void (derived || report.repeatsTitle.push({ series_ref: ref, name, field: repeat[0] }))
      seen.add(key)
      rows.push({ series_ref: ref, name, lang: entry.lang, source, source_url: url })
      kept++
      report.perLang[entry.lang]++
      report.perSource[source] = (report.perSource[source] ?? 0) + 1
      if (derived) report.derived++
      return name
    }

    for (const entry of names) {
      const name = consider(entry, false)
      if (!name || !longVowels || entry.lang !== 'ja-Latn') continue
      for (const spelling of longVowelSpellings(name)) consider({ ...entry, name: spelling, source: LONG_VOWEL_SOURCE }, true)
    }
    if (kept) report.seriesWithRows++
  }
  return { rows, report }
}

const lit = (v) => (v == null ? 'null' : `'${String(v).replaceAll('\0', '').replaceAll("'", "''")}'`)

function chunks(rows, size) {
  const out = []
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size))
  return out
}

const HEADER = (what, n) => `-- Book Shelf :: hidden search names :: ${what}
-- Written by scripts/load-search-names.mjs (${n.toLocaleString('en-US')} rows). Do not edit by hand: change the names file and run it again.
-- NOT APPLIED. Applying it to production requires the owner's explicit approval:
--   npx supabase db query --remote --yes -f <this file>
-- It is keyed on series.source_ref, so it still works if an import re-created the series ids, and it can
-- be run again at any time (rows that are already there are skipped).
`

/** insert ... on conflict do nothing, joined on series.source_ref. */
export function insertSql(rows) {
  const parts = chunks(rows, ROWS_PER_STATEMENT).map(
    (c) =>
      `insert into public.series_search_names (series_id, name, lang, source, source_url)
select s.id, v.name, v.lang, v.source, v.source_url
  from (values
${c.map((r) => `    (${lit(r.series_ref)}, ${lit(r.name)}, ${lit(r.lang)}, ${lit(r.source)}, ${lit(r.source_url)})`).join(',\n')}
  ) as v (series_ref, name, lang, source, source_url)
  join public.series s on s.source_ref = v.series_ref
on conflict do nothing;`,
  )
  return `${HEADER('upload', rows.length)}\nbegin;\n\n${parts.join('\n\n')}\n\ncommit;\n`
}

/** Deletes exactly the rows the upload adds (same series, same name, same source), nothing else. */
export function rollbackSql(rows) {
  const parts = chunks(rows, ROWS_PER_STATEMENT).map(
    (c) =>
      `delete from public.series_search_names n
 using public.series s, (values
${c.map((r) => `    (${lit(r.series_ref)}, ${lit(r.name)}, ${lit(r.source)})`).join(',\n')}
  ) as v (series_ref, name, source)
 where s.source_ref = v.series_ref and n.series_id = s.id and lower(n.name) = lower(v.name) and n.source = v.source;`,
  )
  return `${HEADER('ROLLBACK of the upload', rows.length)}\nbegin;\n\n${parts.join('\n\n')}\n\ncommit;\n`
}

export function formatReport({ rows, report: r }, { examples = 8 } = {}) {
  const n = (v) => v.toLocaleString('en-US')
  const some = (list, f) => list.slice(0, examples).map((x) => `      ${f(x)}`).concat(list.length > examples ? [`      ... and ${n(list.length - examples)} more`] : [])
  return [
    `Names file: ${n(r.seriesInFile)} series, ${n(r.namesInFile)} names`,
    `Series found in the database: ${n(r.seriesMatched)}   not found: ${n(r.unknownRefs.length)}`,
    ...some(r.unknownRefs, (x) => `${x.series_ref} (${x.names} names)`),
    `Rows to load: ${n(rows.length)} for ${n(r.seriesWithRows)} series`,
    `  per language: ${LANGS.map((l) => `${l} ${n(r.perLang[l])}`).join(', ')}`,
    `  per source:   ${Object.entries(r.perSource).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${n(v)}`).join(', ') || '-'}`,
    `  of these, long-vowel spellings added by the loader: ${n(r.derived)}`,
    `Dropped: duplicates within a series: ${n(r.duplicates.length)}`,
    ...some(r.duplicates, (x) => `${x.series_ref}: ${x.name}`),
    `Dropped: already in title / original_title: ${n(r.repeatsTitle.length)}`,
    ...some(r.repeatsTitle, (x) => `${x.series_ref}: ${x.name} (${x.field})`),
    `Dropped: invalid: ${n(r.invalid.length)}`,
    ...some(r.invalid, (x) => `${x.series_ref}: ${JSON.stringify(x.name).slice(0, 60)} - ${x.reason}`),
  ].join('\n')
}

/** Every series' source_ref and shown names, through the Supabase CLI's read-only query (no key in this script). */
function readSeriesFromProduction(cwd) {
  const sql = `select coalesce(jsonb_agg(jsonb_build_object('source_ref', source_ref, 'title', title, 'original_title', original_title)), '[]'::jsonb) as series
                 from public.series where source_ref is not null`
  // The query goes in a file: no shell quoting to get wrong.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-names-'))
  const sqlFile = path.join(dir, 'series.sql')
  fs.writeFileSync(sqlFile, sql)
  let out
  try {
    out = execSync(`npx supabase db query --remote --read-only -f "${sqlFile}"`, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const parsed = JSON.parse(out.slice(out.indexOf('{')))
  const cell = parsed.rows?.[0]?.series
  const series = typeof cell === 'string' ? JSON.parse(cell) : cell
  if (!Array.isArray(series)) throw new Error('Unexpected answer from "supabase db query".')
  return series
}

function main() {
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
  const flag = (name) => process.argv.includes(`--${name}`)
  const file = path.resolve(arg('file') ?? path.join(ROOT, 'scripts', 'search-names.json'))
  const outDir = path.resolve(arg('out-dir') ?? path.join(ROOT, '.pipeline', 'enrich'))
  const split = Number(arg('split') ?? 0)
  if (!fs.existsSync(file)) {
    console.error(`Names file not found: ${file}`)
    process.exit(1)
  }
  const names = JSON.parse(fs.readFileSync(file, 'utf8'))
  const seriesFile = arg('series-file')
  const series = seriesFile ? JSON.parse(fs.readFileSync(path.resolve(seriesFile), 'utf8')) : readSeriesFromProduction(path.resolve(arg('workdir') ?? ROOT))
  console.log(`Series read (${seriesFile ? 'snapshot file' : 'production, read-only'}): ${series.length.toLocaleString('en-US')}`)

  const plan = planNames(names, series, { longVowels: !flag('no-long-vowels') })
  console.log(formatReport(plan))
  console.log('\nNothing was written to the database.')
  if (flag('no-write')) return

  fs.mkdirSync(outDir, { recursive: true })
  const write = (name, text) => {
    const target = path.join(outDir, name)
    fs.writeFileSync(`${target}.tmp`, text)
    fs.renameSync(`${target}.tmp`, target)
    console.log(`  wrote ${target} (${(Buffer.byteLength(text) / 1024).toFixed(0)} KB)`)
  }
  write('search-names.sql', insertSql(plan.rows))
  write('search-names.rollback.sql', rollbackSql(plan.rows))
  if (split > 0) chunks(plan.rows, split).forEach((c, i) => write(`search-names.part${String(i + 1).padStart(3, '0')}.sql`, insertSql(c)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main()
