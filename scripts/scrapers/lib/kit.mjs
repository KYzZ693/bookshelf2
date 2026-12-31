// Shared plumbing for the scrapers palo, punica, salmonbooks and tmcx (stage 1 collect, opus-collect-c).
//
//   - disk cache per scraper (scripts/.cache/<key>/<sha1>.meta.json + .body): a re-run needs no network
//     for anything already fetched, so a crashed crawl resumes where it stopped (--offline: cache only);
//   - robots.txt read and obeyed before the first request to every host (Disallow / Allow / Crawl-delay);
//   - at most one request per MIN_INTERVAL_MS (>= 3.5 s) per host, polite user agent;
//   - a block (403 / 429 / captcha or Cloudflare challenge) stops all further requests to that host and
//     writes a question file for the coordinator instead of working around it;
//   - --status <agent>: the scraper writes .pipeline/agents/<agent>.json itself (at least every 15 s);
//   - image size from the first bytes of the file (Range request), cached as a tiny JSON.
import { createHash } from 'node:crypto';
import { promises as fs, readdirSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SCRIPTS_DIR = path.resolve(HERE, '..', '..');
export const ROOT = path.resolve(SCRIPTS_DIR, '..');
const PIPELINE_DIR = path.join(ROOT, '.pipeline');

export const UA = 'BookShelfImporter/1.0 (catalog sync)';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha1 = (s) => createHash('sha1').update(s).digest('hex');

/** Writes JSON whole: <file>.tmp, then rename over <file>. */
export function writeJsonAtomic(file, obj) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file.replace(/\.json$/, '') + '.tmp';
  writeFileSync(tmp, JSON.stringify(obj, null, 1) + '\n', 'utf8');
  renameSync(tmp, file);
}

// ---------- text helpers ----------

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', hellip: '…', laquo: '«', raquo: '»', middot: '·', bull: '•', times: '×', copy: '©', reg: '®', trade: '™',
};
export function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED_ENTITIES[n.toLowerCase()] ?? m);
}

/** HTML fragment -> plain text with \n line breaks (blank lines collapsed to one). */
export function htmlToText(html) {
  const t = String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<wbr\s*\/?>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|table|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(t)
    .replace(/[​‌‍﻿]/g, '')
    .split('\n')
    .map((l) => l.replace(/[\s ]+/g, ' ').trim())
    .filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== ''))
    .join('\n')
    .trim();
}

export const clean = (s) => (s == null ? null : String(s).replace(/[\s ]+/g, ' ').trim() || null);
export const normKey = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export function slugify(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/** ISBN-10 -> ISBN-13 (978 prefix, new check digit); ISBN-13 checked. Returns digits or null. */
export function isbn13(raw) {
  if (raw == null) return null;
  const d = String(raw).replace(/[^0-9Xx]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(d)) {
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1);
    return (10 - (sum % 10)) % 10 === Number(d[12]) ? d : null;
  }
  if (/^\d{9}[\dX]$/.test(d)) {
    let s10 = 0;
    for (let i = 0; i < 10; i++) s10 += (d[i] === 'X' ? 10 : Number(d[i])) * (10 - i);
    if (s10 % 11 !== 0) return null;
    const core = '978' + d.slice(0, 9);
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 ? 3 : 1);
    return core + ((10 - (sum % 10)) % 10);
  }
  return null;
}

// ---------- image header parsing ----------

export function imageSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), type: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const m = buf[i + 1];
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      if (m === 0xd9) break;
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), type: 'jpeg' };
      }
      i += 2 + len;
    }
    return null;
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, type: 'webp' };
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1, type: 'webp' };
    }
    if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3), type: 'webp' };
  }
  if (buf.toString('ascii', 0, 3) === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), type: 'gif' };
  return null;
}

// ---------- robots.txt ----------

/** Rules of the group that applies to our agent ("bookshelfimporter" if named, else "*"). */
export function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent || !cur) {
        cur = { agents: [], rules: [], delay: null };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (field === 'disallow' || field === 'allow') cur.rules.push({ allow: field === 'allow', path: value });
    else if (field === 'crawl-delay') cur.delay = Number(value) || null;
  }
  const ours = groups.filter((g) => g.agents.some((a) => a !== '*' && 'bookshelfimporter'.includes(a)));
  const pick = ours.length ? ours : groups.filter((g) => g.agents.includes('*'));
  // Several "*" groups (e.g. WordPress + Yoast blocks) are merged.
  return { rules: pick.flatMap((g) => g.rules), delay: Math.max(0, ...pick.map((g) => g.delay ?? 0)) || null };
}

function ruleMatches(rulePath, p) {
  if (rulePath === '') return false;
  const re = new RegExp(
    '^' +
      rulePath
        .split('')
        .map((c) => (c === '*' ? '.*' : c === '$' ? '$' : c.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
        .join(''),
  );
  return re.test(p);
}

/** Longest matching rule wins; Allow wins a tie; no match = allowed. */
export function robotsAllows(robots, pathAndQuery) {
  let best = null;
  for (const r of robots.rules) {
    if (!ruleMatches(r.path, pathAndQuery)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return !best || best.allow;
}

// ---------- the kit ----------

export class HostBlocked extends Error {}

/**
 * createKit({ key, publisher, label, minIntervalMs }) reads the command line:
 *   --offline        cache only, no network
 *   --max N          stop after N products (quick test)
 *   --status AGENT   write .pipeline/agents/AGENT.json while running
 */
export function createKit({ key, publisher, minIntervalMs = 3500 }) {
  if (minIntervalMs < 3500) throw new Error('MIN_INTERVAL_MS must be at least 3500');
  const args = process.argv.slice(2);
  const OFFLINE = args.includes('--offline');
  const maxIdx = args.indexOf('--max');
  const MAX = maxIdx >= 0 ? Number(args[maxIdx + 1]) : Infinity;
  if (maxIdx >= 0 && !(MAX > 0)) {
    console.error('--max needs a positive number');
    process.exit(1);
  }
  const stIdx = args.indexOf('--status');
  const AGENT = stIdx >= 0 ? args[stIdx + 1] : null;
  const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', key);
  const OUT_FILE = path.join(SCRIPTS_DIR, 'data', `${key}.json`);

  const warnings = [];
  const warn = (msg) => {
    warnings.push(msg);
    console.warn('WARN:', msg);
  };

  // ----- progress file -----
  const st = { doing: 'Crawling', series: null, done: 0, total: 0, state: 'running' };
  let lastWrite = 0;
  const writeStatus = () => {
    if (!AGENT) return;
    lastWrite = Date.now();
    try {
      writeJsonAtomic(path.join(PIPELINE_DIR, 'agents', `${AGENT}.json`), {
        agent: AGENT,
        model: 'opus',
        stage: 1,
        doing: st.doing,
        publisher,
        series: st.series,
        done: st.done,
        total: st.total,
        state: st.state,
        updated: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('status write failed:', err.message);
    }
  };
  const status = (patch = {}, force = false) => {
    const changed = (patch.series !== undefined && patch.series !== st.series) || (patch.doing !== undefined && patch.doing !== st.doing);
    Object.assign(st, patch);
    if (force || changed || Date.now() - lastWrite > 3000) writeStatus();
  };
  let heartbeat = null;
  if (AGENT) {
    heartbeat = setInterval(writeStatus, 15000);
    heartbeat.unref();
  }

  // ----- per-host throttle, robots, blocks -----
  const hosts = new Map(); // host -> { last, interval, robots, blocked }
  const hostState = (host) => {
    if (!hosts.has(host)) hosts.set(host, { last: 0, interval: minIntervalMs, robots: null, blocked: null });
    return hosts.get(host);
  };
  async function throttle(h) {
    const wait = h.last + h.interval - Date.now();
    if (wait > 0) await sleep(wait);
    h.last = Date.now();
  }

  const cachePaths = (url) => {
    const h = sha1(url);
    return { meta: path.join(CACHE_DIR, `${h}.meta.json`), body: path.join(CACHE_DIR, `${h}.body`) };
  };
  async function readCache(url) {
    const p = cachePaths(url);
    try {
      const meta = JSON.parse(await fs.readFile(p.meta, 'utf8'));
      const body = meta.status === 200 || meta.status === 206 ? await fs.readFile(p.body) : null;
      return { ...meta, body, cached: true };
    } catch {
      return null;
    }
  }
  async function writeCache(url, meta, body) {
    const p = cachePaths(url);
    await fs.mkdir(CACHE_DIR, { recursive: true });
    if (body) await fs.writeFile(p.body, body);
    await fs.writeFile(p.meta, JSON.stringify(meta));
  }

  // Strong markers only appear on a real challenge page. Weak markers (Cloudflare injects challenge-platform scripts
  // on normal pages; reCAPTCHA / hCaptcha widgets sit on ordinary forms) count only together with an error status.
  const CHALLENGE_RE = /cf-browser-verification|cf_chl_|Just a moment\.\.\.|Attention Required! \| Cloudflare|captcha-delivery/i;
  const CHALLENGE_WEAK_RE = /challenge-platform|g-recaptcha|hcaptcha/i;

  async function block(host, reason, url) {
    const h = hostState(host);
    if (h.blocked) return;
    h.blocked = reason;
    warn(`BLOCKED on ${host}: ${reason} (${url}); stopped all requests to this host`);
    try {
      const dir = path.join(PIPELINE_DIR, 'questions');
      mkdirSync(dir, { recursive: true });
      let n = 1;
      const taken = new Set(readdirSync(dir));
      while (taken.has(`cc-${n}.json`) || taken.has(`cc-${n}.tmp`)) n++;
      writeJsonAtomic(path.join(dir, `cc-${n}.json`), {
        id: `cc-${n}`,
        for: 'opus',
        from: AGENT ?? 'opus-collect-c',
        publisher,
        text: `${publisher} (${key}): ${host} answered ${reason} for ${url}. The scraper stopped on this host and did not work around it. Data so far is in the cache; how should we proceed?`,
        options: ['wait and retry later at a slower rate', 'skip this host', 'ask the owner'],
        state: 'open',
        answer: null,
        asked: new Date().toISOString(),
        answered_at: null,
      });
    } catch (err) {
      console.warn('question write failed:', err.message);
    }
  }

  async function robotsFor(origin) {
    const host = new URL(origin).host;
    const h = hostState(host);
    if (h.robots) return h.robots;
    const url = `${origin}/robots.txt`;
    let r = await readCache(url);
    if (!r && !OFFLINE) {
      await throttle(h);
      try {
        const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
        const body = Buffer.from(await res.arrayBuffer());
        r = { status: res.status, finalUrl: res.url, fetchedAt: new Date().toISOString(), body: res.status === 200 ? body : null };
        await writeCache(url, { status: r.status, finalUrl: r.finalUrl, fetchedAt: r.fetchedAt }, r.body);
        if (res.status === 403 || res.status === 429) await block(host, `HTTP ${res.status} on robots.txt`, url);
      } catch (err) {
        warn(`robots.txt of ${host} not readable (${err.message}); treated as allow-all`);
        r = { status: null, body: null };
      }
    }
    // 4xx = no robots file = no restrictions (RFC 9309); unreachable in --offline = assume what the crawl obeyed.
    h.robots = r && r.status === 200 && r.body ? parseRobots(r.body.toString('utf8')) : { rules: [], delay: null };
    if (h.robots.delay && h.robots.delay * 1000 > h.interval) h.interval = h.robots.delay * 1000;
    return h.robots;
  }

  /**
   * GET with cache. Returns { status, body, finalUrl, contentType } — status null when unavailable
   * (offline and not cached, network failure, robots-disallowed or host blocked).
   */
  async function get(url, { headers = {}, range = null } = {}) {
    const cacheKey = range ? `${url}#range=${range}` : url;
    const cached = await readCache(cacheKey);
    if (cached) return cached;
    if (OFFLINE) return { status: null, body: null, finalUrl: null };
    const u = new URL(url);
    const h = hostState(u.host);
    if (h.blocked) return { status: null, body: null, finalUrl: null };
    const robots = await robotsFor(u.origin);
    if (!robotsAllows(robots, u.pathname + u.search)) {
      warn(`robots.txt disallows ${url}; not fetched`);
      return { status: null, body: null, finalUrl: null };
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await sleep(5000 * 2 ** (attempt - 1));
      if (h.blocked) break;
      await throttle(h);
      let res;
      try {
        res = await fetch(url, {
          headers: { 'User-Agent': UA, 'Accept-Language': 'th,en;q=0.8', ...(range ? { Range: `bytes=${range}` } : {}), ...headers },
          redirect: 'follow',
          signal: AbortSignal.timeout(45000),
        });
      } catch (err) {
        if (attempt === 2) warn(`fetch failed after retries: ${url} (${err.message})`);
        continue;
      }
      const body = Buffer.from(await res.arrayBuffer());
      const contentType = res.headers.get('content-type') ?? '';
      if (res.status === 403 || res.status === 429) {
        await block(u.host, `HTTP ${res.status}`, url);
        return { status: res.status, body: null, finalUrl: res.url };
      }
      if (/text\/html/.test(contentType) && body.length < 200000
          && (CHALLENGE_RE.test(body.toString('utf8')) || (res.status >= 400 && CHALLENGE_WEAK_RE.test(body.toString('utf8'))))) {
        await block(u.host, 'a captcha / bot challenge page', url);
        return { status: null, body: null, finalUrl: res.url };
      }
      if (res.status >= 500) {
        if (attempt === 2) {
          warn(`HTTP ${res.status} after retries: ${url}`);
          await writeCache(cacheKey, { status: res.status, finalUrl: res.url, fetchedAt: new Date().toISOString() }, null);
          return { status: res.status, body: null, finalUrl: res.url };
        }
        continue;
      }
      const ok = res.status === 200 || res.status === 206;
      const meta = { status: res.status, finalUrl: res.url, contentType, fetchedAt: new Date().toISOString() };
      await writeCache(cacheKey, meta, ok ? body : null);
      return { ...meta, body: ok ? body : null };
    }
    return { status: null, body: null, finalUrl: null };
  }

  async function getText(url, opts) {
    const r = await get(url, opts);
    return r.status === 200 && r.body ? r.body.toString('utf8') : null;
  }
  async function getJson(url, opts) {
    const t = await getText(url, opts);
    if (t == null) return null;
    try {
      return JSON.parse(t);
    } catch {
      warn(`not JSON: ${url}`);
      return null;
    }
  }

  /** { width, height, type } of an image from its first 128 KB (whole file if needed); null if unknown. */
  async function imageInfo(url) {
    let r = await get(url, { range: '0-131071' });
    let size = r.body ? imageSize(r.body) : null;
    if (!size && r.status === 206 && !OFFLINE) {
      r = await get(url);
      size = r.body ? imageSize(r.body) : null;
    }
    if (!size && r.status === 206) {
      const full = await readCache(url);
      if (full?.body) size = imageSize(full.body);
    }
    return size;
  }

  async function writeOutput(out) {
    await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
    const tmp = OUT_FILE.replace(/\.json$/, '.tmp');
    await fs.writeFile(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
    await fs.rename(tmp, OUT_FILE);
    console.log(`Wrote ${OUT_FILE}`);
  }

  function finish(state = 'done') {
    st.state = state;
    if (heartbeat) clearInterval(heartbeat);
    writeStatus();
  }

  const blockedHosts = () => [...hosts.entries()].filter(([, h]) => h.blocked).map(([host, h]) => `${host}: ${h.blocked}`);

  return { OFFLINE, MAX, AGENT, CACHE_DIR, OUT_FILE, warnings, warn, status, finish, get, getText, getJson, imageInfo, writeOutput, blockedHosts };
}
