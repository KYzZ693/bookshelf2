// Shared by the describe-to-find scripts: paths, settings, JSONL files, and the chat server's health.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
/** Everything the index consists of lives here (git-ignored, on D: with the project). */
export const DATA_DIR = process.env.DESCRIBE_DIR ? path.resolve(process.env.DESCRIBE_DIR) : path.join(ROOT, '.describe')

export const VISION_MODEL = 'qwen2.5vl:3b'
export const EMBED_MODEL = 'bge-m3'
/** The light novel series of the owner's test question: always part of the sample. */
export const SAMPLE_SERIES = ['ac2b37ab-1ef9-4a8d-9ee1-7a85ea6820d9']

export const files = (dir = DATA_DIR) => ({
  dir,
  catalog: (type) => path.join(dir, `catalog.${type}.jsonl`),
  series: path.join(dir, 'series.jsonl'),
  covers: path.join(dir, 'covers.jsonl'),
  failed: path.join(dir, 'covers.failed.jsonl'),
  embeddings: path.join(dir, 'embeddings.jsonl'),
})

/** KEY=value lines of .env and .env.local; the real environment wins, then .env.local, then .env. */
export function loadEnv(root = ROOT, env = process.env) {
  const out = {}
  for (const name of ['.env', '.env.local']) {
    let text
    try {
      text = fs.readFileSync(path.join(root, name), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
      if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  return (key) => String(env[key] ?? out[key] ?? '').trim()
}

/** --name=value and --flag from argv; everything else is positional. */
export function parseArgs(argv) {
  const flags = {}
  const rest = []
  for (const a of argv) {
    const m = /^--([a-z0-9-]+)(?:=(.*))?$/i.exec(a)
    if (m) flags[m[1]] = m[2] ?? true
    else rest.push(a)
  }
  return { flags, rest }
}

export const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex')

/** Every parseable line of a JSONL file; a torn last line (the run was stopped mid-write) is skipped. */
export function readJsonl(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const rows = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line))
    } catch {
      // torn line
    }
  }
  return rows
}

/** Appends one row. A file that does not end in a newline (a torn write) gets one first. */
export function appendJsonl(file, row) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let prefix = ''
  try {
    const fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    if (size > 0) {
      const last = Buffer.alloc(1)
      fs.readSync(fd, last, 0, 1, size - 1)
      if (last[0] !== 10) prefix = '\n'
    }
    fs.closeSync(fd)
  } catch {
    // new file
  }
  fs.appendFileSync(file, prefix + JSON.stringify(row) + '\n')
}

/** Writes a whole JSONL file through a temporary file, so a stopped run never leaves half a catalog. */
export function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  const out = fs.createWriteStream(tmp)
  return new Promise((resolve, reject) => {
    out.on('error', reject)
    for (const row of rows) out.write(JSON.stringify(row) + '\n')
    out.end(() => {
      fs.renameSync(tmp, file)
      resolve()
    })
  })
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** "1 h 12 min", "4 min 10 s", "38 s". */
export function duration(ms) {
  const s = Math.round(ms / 1000)
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`
  if (s >= 60) return `${Math.floor(s / 60)} min ${s % 60} s`
  return `${s} s`
}

/**
 * The local chat server's state. { running: false } when nothing answers on the port.
 * busy = it is answering a visitor or has visitors waiting: the GPU is theirs.
 */
export async function chatHealth(url, doFetch = fetch) {
  try {
    // The server asks Ollama before it answers (up to 3 s when Ollama is busy loading a model).
    const r = await doFetch(url, { signal: AbortSignal.timeout(6000) })
    if (!r.ok) return { running: false }
    const h = await r.json()
    return { running: true, busy: (h.queue?.answering ?? 0) + (h.queue?.waiting ?? 0) > 0, model: h.model, num_ctx: h.num_ctx, num_gpu: h.num_gpu }
  } catch {
    return { running: false }
  }
}

/** A "description" that is the instruction repeated back (a small vision model does this for a few covers). */
export const isEchoedPrompt = (description) => /then each person|for example|two or three dominant|objects and the place \(/i.test(String(description ?? ''))
