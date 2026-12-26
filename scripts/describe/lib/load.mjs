// Puts the files under .describe/ together into the rows the Librarian searches
// (supabase/functions/chat/core/describe.ts). Used by the local chat server at start and by the CLI.
import fs from 'node:fs'
import { EMBED_MODEL, files, isEchoedPrompt, readJsonl, sha1 } from './common.mjs'

/** The key a text's embedding is stored under. */
export const embedKey = (model, text) => sha1(`${model}\n${text}`).slice(0, 24)

/** What is embedded for a cover: the description without the printed-text line. */
export const coverEmbedText = (description) =>
  description
    .split('\n')
    .filter((l) => !/^\s*text\s*:/i.test(l))
    .join('\n')

/** What is embedded for a story: the series title and the synopsis. null when the book has no synopsis. */
export const storyEmbedText = (row) => (row.synopsis ? `${row.series_title ?? row.title}\n${row.synopsis}`.slice(0, 1600) : null)

export function decodeVector(base64) {
  const bytes = Buffer.from(base64, 'base64')
  const out = new Float32Array(bytes.length / 4)
  for (let i = 0; i < out.length; i++) out[i] = bytes.readFloatLE(i * 4)
  return out
}
export function encodeVector(values) {
  let len = 0
  for (const v of values) len += v * v
  len = Math.sqrt(len) || 1
  const bytes = Buffer.alloc(values.length * 4)
  for (let i = 0; i < values.length; i++) bytes.writeFloatLE(values[i] / len, i * 4)
  return bytes.toString('base64')
}

/** Cover descriptions by cover URL. A real model's description wins over the stub's, a newer way of reading over an older one, then the newest row. */
export function readCovers(file) {
  const byUrl = new Map()
  for (const row of readJsonl(file)) {
    if (!row?.url || !row.description || isEchoedPrompt(row.description)) continue
    const old = byUrl.get(row.url)
    if (old && old.model !== 'stub' && (row.model === 'stub' || (row.v ?? 1) < (old.v ?? 1))) continue
    byUrl.set(row.url, row)
  }
  return byUrl
}

const byVolume = (a, b) => (a.edition ? 1 : 0) - (b.edition ? 1 : 0) || (a.volume ?? 1.5) - (b.volume ?? 1.5) || String(a.id).localeCompare(String(b.id))

/**
 * The first volume of every series, for the item types that are read one cover per series (manga).
 * Regular editions first, then the lowest number; a book without a number stands after volume 1 (it is a
 * one-shot, or a box set). `has` says whether a row can be the one, e.g. has a cover.
 */
export function firstVolumes(rows, has = () => true) {
  const bySeries = new Map()
  for (const r of rows) {
    if (!r.series_id || !has(r)) continue
    const old = bySeries.get(r.series_id)
    if (!old || byVolume(r, old) < 0) bySeries.set(r.series_id, r)
  }
  return [...bySeries.values()]
}

/**
 * Gives every book without a synopsis the one of its series: the first volume that has one. Marked in
 * synopsis_from, so nothing takes it for the book's own. Changes the rows in place; returns how many.
 */
export function borrowSynopses(rows) {
  const donors = new Map(firstVolumes(rows, (r) => r.synopsis && !r.synopsis_from).map((r) => [r.series_id, r]))
  let borrowed = 0
  for (const r of rows) {
    if (r.synopsis || !donors.has(r.series_id)) continue
    r.synopsis = donors.get(r.series_id).synopsis
    r.synopsis_from = 'volume'
    borrowed++
  }
  return borrowed
}

/** Item types that have a catalog file. */
export function catalogTypes(dir) {
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names.map((n) => /^catalog\.([a-z_]+)\.jsonl$/.exec(n)?.[1]).filter(Boolean)
}

/**
 * Reads the index from disk. Returns null when there is no catalog file (the index was never built).
 * rows: DescribeRow[] (cover descriptions and vectors joined in); series: every series title.
 */
export function loadDescribeData(dir, { embedModel = EMBED_MODEL, withVectors = true } = {}) {
  const f = files(dir)
  const types = catalogTypes(dir)
  if (!types.length) return null
  const covers = readCovers(f.covers)
  const vectors = new Map()
  if (withVectors) {
    for (const row of readJsonl(f.embeddings)) {
      if (row?.m === embedModel && typeof row.k === 'string' && typeof row.v === 'string') vectors.set(row.k, row.v)
    }
  }
  const decoded = new Map()
  const vectorOf = (text) => {
    if (!text || !vectors.size) return null
    const key = embedKey(embedModel, text)
    const raw = vectors.get(key)
    if (!raw) return null
    let v = decoded.get(key)
    if (!v) decoded.set(key, (v = decodeVector(raw)))
    return v
  }

  const rows = []
  const seen = new Set()
  let stub = 0
  for (const type of types) {
    for (const r of readJsonl(f.catalog(type))) {
      if (!r?.id || !r.series_id || seen.has(r.id)) continue
      seen.add(r.id)
      const cover = r.cover_url ? covers.get(r.cover_url) : null
      // The stub knows only colours: good enough to test the pipeline, not to search by.
      const description = cover && cover.model !== 'stub' ? cover.description : null
      if (cover?.model === 'stub') stub++
      rows.push({
        id: r.id,
        series_id: r.series_id,
        title: r.title,
        series_title: r.series_title ?? null,
        volume: r.volume ?? null,
        item_type: r.item_type ?? null,
        edition: r.edition ?? null,
        publisher: r.publisher ?? null,
        genres: Array.isArray(r.genres) ? r.genres : [],
        synopsis: r.synopsis ?? null,
        synopsis_from: r.synopsis_from ?? null,
        cover_url: r.cover_url ?? null,
        cover: description,
        cover_vec: description ? vectorOf(coverEmbedText(description)) : null,
        story_vec: null,
      })
    }
  }
  borrowSynopses(rows)
  // After borrowing: a borrowed synopsis is the same text as its donor's, so it finds the same vector.
  for (const r of rows) r.story_vec = vectorOf(storyEmbedText(r))
  const withVec = rows.filter((r) => r.cover_vec || r.story_vec).length
  return { rows, series: readJsonl(f.series).filter((s) => s?.id && s.title), types, stubCovers: stub, vectors: withVec, embedModel }
}

/**
 * Loads the index for the chat server: { index, titles, summary } or null when .describe/ has no catalog.
 * The query embedder (bge-m3 on the CPU) is used only when vectors are stored and the model is pulled;
 * otherwise, and whenever it fails or is slow, the search runs on words alone.
 */
export async function openDescribeIndex({ dir, ollamaUrl, embedModel = EMBED_MODEL, doFetch = fetch, embedTimeoutMs = 4000 }) {
  const { buildDescribeIndex, buildTitleSuggester } = await import('../../../supabase/functions/chat/core/describe.ts')
  const { ollamaEmbedder } = await import('./pipeline.mjs')
  const data = loadDescribeData(dir, { embedModel })
  if (!data) return null
  let embed = null
  if (data.vectors > 0 && ollamaUrl) {
    try {
      const tags = await (await doFetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(2000) })).json()
      const names = (tags.models ?? []).flatMap((m) => [m.name, m.model])
      if (names.includes(embedModel) || names.includes(`${embedModel}:latest`)) embed = ollamaEmbedder({ ollamaUrl, model: embedModel, numGpu: 0, keepAlive: '2h', doFetch, timeoutMs: 60_000 })
    } catch {
      // Ollama is not up yet: words only until the server is restarted.
    }
  }
  const index = buildDescribeIndex(data.rows, embed ? { embed, embedTimeoutMs } : {})
  const titles = data.series.length ? buildTitleSuggester(data.series) : null
  const { info } = index
  return {
    index,
    titles,
    embed,
    summary: { books: info.books, cover_descriptions: info.described, types: info.types, embeddings: info.embeddings ? embedModel : null, series_titles: data.series.length },
  }
}
