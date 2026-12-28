#!/usr/bin/env node
// How often the right book is among the first six when someone describes its cover in their own words.
//
//   node scripts/describe/eval-search.mjs [--set=dev|test|heldout|dev-stories|final-covers|final-stories] [--data=folder] [--misses] [--lexical] [--type]
//
// dev, test   the descriptions in gold/covers.json. The word lists were tuned on dev; the weight of the vectors was
//             chosen on both, so neither is unseen any more
// heldout     gold/heldout.json: 42 other covers, described before the tuning and not used for it. The one to quote
// dev-stories   20 stories told in a visitor's own words; the story side may be tuned on them
// final-covers, final-stories   books chosen before the full index run, for one last measurement. Never tune on them.
//             Stories go in as the story, in the visitor's own words, as the chat sends them
// --data reads the index from another folder, to compare a backup with the full index
// The words go in as the chat's shortcut sends them: the visitor's sentence alone, no keywords from the
// model. --type adds the item type. --cover=file.json adds English cover words per cover URL ({url: words}), as a
// model would read them out of the sentence. A book counts when its own cover comes back; "series" also counts
// another volume of it. Only books whose cover is in the index are asked for.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildDescribeIndex } from '../../supabase/functions/chat/core/describe.ts'
import { DATA_DIR, EMBED_MODEL, loadEnv, parseArgs } from './lib/common.mjs'
import { loadDescribeData } from './lib/load.mjs'
import { ollamaEmbedder } from './lib/pipeline.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const { flags } = parseArgs(process.argv.slice(2))
const read = (name) => JSON.parse(fs.readFileSync(path.join(HERE, 'gold', name), 'utf8'))
const set = String(flags.set || 'dev')
const stories = set.endsWith('-stories')
const asked = set === 'heldout' || set.startsWith('final-') || stories ? read(`${set}.json`) : read('covers.json').filter((g) => g.split === set)

const data = loadDescribeData(flags.data ? path.resolve(String(flags.data)) : DATA_DIR)
const ollamaUrl = (loadEnv()('OLLAMA_URL') || 'http://127.0.0.1:11434').replace(/\/+$/, '')
const index = buildDescribeIndex(data.rows, flags.lexical ? {} : { embed: ollamaEmbedder({ ollamaUrl, model: EMBED_MODEL }), embedTimeoutMs: 60_000 })
const described = new Set(data.rows.filter((r) => stories || r.cover).map((r) => r.cover_url))

const words = flags.cover ? JSON.parse(fs.readFileSync(String(flags.cover), 'utf8')) : {}
const kinds = {}
let ms = 0
let n = 0
for (const g of asked) {
  if (!described.has(g.url)) continue
  n++
  const t0 = performance.now()
  const { hits } = await index.search({ description: g.query_th ?? g.query, cover: words[g.url] ?? '', story: stories ? (g.query_th ?? g.query) : '', itemType: flags.type ? g.item_type : null, genre: null })
  ms += performance.now() - t0
  const at = hits.findIndex((h) => h.row.cover_url === g.url)
  const series = hits.some((h) => h.row.series_id === g.series_id)
  for (const key of ['all', g.item_type]) {
    const k = (kinds[key] ??= { n: 0, first: 0, six: 0, series: 0 })
    k.n++
    if (at === 0) k.first++
    if (at >= 0) k.six++
    if (at >= 0 || series) k.series++
  }
  if (flags.misses && at < 0) console.log(`  miss ${series ? '(series found) ' : ''}${g.title.slice(0, 40)} | ${g.query_th ?? g.query} | got: ${hits.map((h) => h.row.title.slice(0, 18)).join('; ') || 'nothing'}`)
}
console.log(`${set}: ${n} of ${asked.length} covers are in an index of ${described.size}; ${(ms / Math.max(1, n)).toFixed(0)} ms per search`)
for (const [kind, k] of Object.entries(kinds)) console.log(`  ${kind.padEnd(12)} first ${k.first}/${k.n}, in the first six ${k.six}/${k.n} (${Math.round((100 * k.six) / k.n)}%), counting its series ${k.series}/${k.n}`)
