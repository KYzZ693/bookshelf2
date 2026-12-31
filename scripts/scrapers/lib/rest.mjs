// Fetch plumbing for the "find what you can" builders (stage 1, agent opus-find-rest): cx/comixnext,
// tko, talent1, mangahouse, negibose, nida, beyondmanga, boomtown, dangomanga, eln, jamsailn, jbook.
//
// Same rules as lib/kit.mjs (which it reuses for robots parsing, image sizes and text helpers), plus:
//   - the per-host gap is kept ACROSS processes (scripts/.cache/_hosts-find-rest.json), so exploration
//     runs and the builders together never hit a host faster than its gap (>= 3.5 s; phanpha 10 s;
//     robots Crawl-delay wins when larger);
//   - a block (403 / 429 / captcha or challenge page) stops that host and writes
//     .pipeline/questions/cr-<n>.json for the coordinator;
//   - --status <agent> patches .pipeline/agents/<agent>.json (doing / publisher / series) but keeps the
//     agent's own done / total counters (names finished out of 14).
//
// CLI for exploration (cached under the builder's key, so a later --offline build can reuse it):
//   node scripts/scrapers/lib/rest.mjs fetch <key> <url>     prints status + cache body path
import { promises as fs, readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRobots, robotsAllows, imageSize, UA, sha1, sleep, writeJsonAtomic, SCRIPTS_DIR, ROOT } from './kit.mjs';

const PIPELINE_DIR = path.join(ROOT, '.pipeline');
const HOSTS_FILE = path.join(SCRIPTS_DIR, '.cache', '_hosts-find-rest.json');
const MIN_GAP = 3500;
const HOST_GAP = { 'www.phanpha.com': 10000, 'phanpha.com': 10000, 'web.archive.org': 5000, 'archive.org': 5000 };
const CHALLENGE_RE = /cf-browser-verification|cf_chl_|challenge-platform|Just a moment\.\.\.|Attention Required! \| Cloudflare|g-recaptcha|hcaptcha|captcha-delivery/i;

function readHosts() {
  try {
    return JSON.parse(readFileSync(HOSTS_FILE, 'utf8'));
  } catch {
    return {};
  }
}
function stampHost(host, t) {
  const all = readHosts();
  all[host] = t;
  mkdirSync(path.dirname(HOSTS_FILE), { recursive: true });
  const tmp = HOSTS_FILE + '.tmp';
  writeFileSync(tmp, JSON.stringify(all));
  renameSync(tmp, HOSTS_FILE);
}

export function createRestKit({ key, publisher, argv = process.argv.slice(2) }) {
  const OFFLINE = argv.includes('--offline');
  const maxIdx = argv.indexOf('--max');
  const MAX = maxIdx >= 0 ? Number(argv[maxIdx + 1]) : Infinity;
  const stIdx = argv.indexOf('--status');
  const AGENT = stIdx >= 0 ? argv[stIdx + 1] : null;
  const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', key);
  const OUT_FILE = path.join(SCRIPTS_DIR, 'data', `${key}.json`);
  const warnings = [];
  const warn = (msg) => {
    warnings.push(msg);
    console.warn('WARN:', msg);
  };

  // ----- progress -----
  const st = { doing: 'Collecting', series: null };
  let lastWrite = 0;
  const writeStatus = (state) => {
    if (!AGENT) return;
    lastWrite = Date.now();
    const f = path.join(PIPELINE_DIR, 'agents', `${AGENT}.json`);
    let cur = {};
    try {
      cur = JSON.parse(readFileSync(f, 'utf8'));
    } catch {}
    try {
      writeJsonAtomic(f, {
        agent: AGENT,
        model: 'opus',
        stage: 1,
        done: 0,
        total: 14,
        ...cur,
        doing: st.doing,
        publisher,
        series: st.series,
        state: state ?? cur.state ?? 'running',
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
    heartbeat = setInterval(() => writeStatus(), 15000);
    heartbeat.unref();
  }
  const finish = () => {
    if (heartbeat) clearInterval(heartbeat);
    writeStatus('running');
  };

  // ----- hosts -----
  const hosts = new Map();
  const hostState = (host) => {
    if (!hosts.has(host)) hosts.set(host, { interval: Math.max(MIN_GAP, HOST_GAP[host] ?? 0), robots: null, blocked: null });
    return hosts.get(host);
  };
  async function throttle(host) {
    const h = hostState(host);
    // Another builder process may stamp the host while we sleep: re-check until the gap is really free.
    for (;;) {
      const last = readHosts()[host] ?? 0;
      const wait = last + h.interval - Date.now();
      if (wait <= 0) break;
      await sleep(wait + Math.floor(Math.random() * 400));
    }
    stampHost(host, Date.now());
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
      return { ...meta, body, cached: true, bodyPath: p.body };
    } catch {
      return null;
    }
  }
  async function writeCache(url, meta, body) {
    const p = cachePaths(url);
    await fs.mkdir(CACHE_DIR, { recursive: true });
    if (body) await fs.writeFile(p.body, body);
    await fs.writeFile(p.meta, JSON.stringify({ url, ...meta }));
    return p.body;
  }

  async function block(host, reason, url) {
    const h = hostState(host);
    if (h.blocked) return;
    h.blocked = reason;
    stampHost(`!blocked:${host}`, `${new Date().toISOString()} ${reason}`); // remembered by every later run
    warn(`BLOCKED on ${host}: ${reason} (${url}); stopped all requests to this host`);
    try {
      const dir = path.join(PIPELINE_DIR, 'questions');
      mkdirSync(dir, { recursive: true });
      const taken = new Set(readdirSync(dir));
      let n = 1;
      while (taken.has(`cr-${n}.json`) || taken.has(`cr-${n}.tmp`)) n++;
      writeJsonAtomic(path.join(dir, `cr-${n}.json`), {
        id: `cr-${n}`,
        for: 'opus',
        from: AGENT ?? 'opus-find-rest',
        publisher,
        text: `${publisher} (${key}): ${host} answered ${reason} for ${url}. Stopped on this host; not worked around.`,
        options: ['skip this host', 'retry later at a slower rate', 'ask the owner'],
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
      await throttle(host);
      try {
        const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
        const body = Buffer.from(await res.arrayBuffer());
        r = { status: res.status, body: res.status === 200 ? body : null };
        await writeCache(url, { status: res.status, finalUrl: res.url, fetchedAt: new Date().toISOString() }, r.body);
        if (res.status === 403 || res.status === 429) await block(host, `HTTP ${res.status} on robots.txt`, url);
      } catch (err) {
        warn(`robots.txt of ${host} not readable (${err.message}); host skipped`);
        h.blocked = 'robots.txt unreadable';
        r = { status: null, body: null };
      }
    }
    h.robots = r && r.status === 200 && r.body ? parseRobots(r.body.toString('utf8')) : { rules: [], delay: null };
    if (h.robots.delay && h.robots.delay * 1000 > h.interval) h.interval = h.robots.delay * 1000;
    return h.robots;
  }

  /** GET with cache; { status, body, finalUrl, contentType, bodyPath }. status null = unavailable. */
  async function get(url, { headers = {}, range = null, refresh = false } = {}) {
    const cacheKey = range ? `${url}#range=${range}` : url;
    if (!refresh) {
      const cached = await readCache(cacheKey);
      if (cached) return cached;
    }
    if (OFFLINE) return { status: null, body: null, finalUrl: null };
    const u = new URL(url);
    const h = hostState(u.host);
    if (!h.blocked && readHosts()[`!blocked:${u.host}`]) h.blocked = `blocked earlier: ${readHosts()[`!blocked:${u.host}`]}`;
    if (h.blocked) return { status: null, body: null, finalUrl: null };
    const robots = await robotsFor(u.origin);
    if (h.blocked) return { status: null, body: null, finalUrl: null };
    if (!robotsAllows(robots, u.pathname + u.search)) {
      warn(`robots.txt disallows ${url}; not fetched`);
      return { status: null, body: null, finalUrl: null, disallowed: true };
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await sleep(5000 * 2 ** (attempt - 1));
      await throttle(u.host);
      let res;
      try {
        res = await fetch(url, {
          headers: { 'User-Agent': UA, 'Accept-Language': 'th,en;q=0.8', ...(range ? { Range: `bytes=${range}` } : {}), ...headers },
          redirect: 'follow',
          signal: AbortSignal.timeout(60000),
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
      // Challenge pages are small; big pages (e.g. Wikipedia) carry "hcaptcha" in their config: not a block.
      if (/text\/html/.test(contentType) && body.length < 30000 && CHALLENGE_RE.test(body.toString('utf8'))) {
        await block(u.host, 'a captcha / bot challenge page', url);
        return { status: null, body: null, finalUrl: res.url };
      }
      if (res.status >= 500) {
        if (attempt < 2) continue;
        warn(`HTTP ${res.status} after retries: ${url} (not cached)`);
        return { status: res.status, body: null, finalUrl: res.url };
      }
      const ok = res.status === 200 || res.status === 206;
      const meta = { status: res.status, finalUrl: res.url, contentType, fetchedAt: new Date().toISOString() };
      const bodyPath = await writeCache(cacheKey, meta, ok ? body : null);
      return { ...meta, body: ok ? body : null, bodyPath };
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
  /** { width, height, type } from the first 128 KB of an image (cached); null if unknown. */
  async function imageInfo(url) {
    let r = await get(url, { range: '0-131071' });
    let size = r.body ? imageSize(r.body) : null;
    if (!size && r.status === 206 && !OFFLINE) {
      r = await get(url);
      size = r.body ? imageSize(r.body) : null;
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
  const blockedHosts = () => [...hosts.entries()].filter(([, h]) => h.blocked).map(([host, h]) => `${host}: ${h.blocked}`);

  return { OFFLINE, MAX, AGENT, CACHE_DIR, OUT_FILE, warnings, warn, status, finish, get, getText, getJson, imageInfo, writeOutput, blockedHosts };
}

// ---------- CLI (exploration fetches into a builder's cache) ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, key, url] = process.argv.slice(2);
  if (cmd !== 'fetch' || !key || !url) {
    console.error('usage: node scripts/scrapers/lib/rest.mjs fetch <key> <url> [--refresh]');
    process.exit(1);
  }
  const kit = createRestKit({ key, publisher: key, argv: [] });
  const r = await kit.get(url, { refresh: process.argv.includes('--refresh') });
  console.log(JSON.stringify({ status: r.status, finalUrl: r.finalUrl, contentType: r.contentType, cached: !!r.cached, bytes: r.body?.length ?? 0, bodyPath: r.bodyPath ?? null }));
}
