// Runtime health reporting. Loaded before the app: node --import ./vitals.mjs server.js
// Writes one JSON line per event to stdout: errors, failed and slow requests, slow upstream
// calls, and a summary every five minutes. No dependencies. It never changes how the app
// answers or crashes, and never logs query strings, bodies, headers, cookies or IP addresses.
// Settings: VITALS=off, VITALS_SLOW_MS (1000), VITALS_UPSTREAM_SLOW_MS (3000), VITALS_WINDOW_S (300),
// VITALS_HIDE=/v,/api/live hides the path part after each of these prefixes (for secret links).
// VITALS_LONG_POLL=/api/poll names paths that wait on purpose: they never count as slow.
import http from 'node:http';
import { writeSync, readFileSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import diagnostics from 'node:diagnostics_channel';

const KEY = Symbol.for('vitals.v1');
const env = process.env;
const num = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);
const SLOW = num(env.VITALS_SLOW_MS, 1000);
const UPSTREAM_SLOW = num(env.VITALS_UPSTREAM_SLOW_MS, 3000);
const WINDOW = num(env.VITALS_WINDOW_S, 300) * 1000;
const DAY_BYTES = 20 * 1024 * 1024;
const prefixes = (value) => String(value ?? '').split(',').map((p) => p.trim().replace(/\/+$/, '')).filter((p) => p.startsWith('/'));
const HIDE = prefixes(env.VITALS_HIDE);
const LONG_POLL = prefixes(env.VITALS_LONG_POLL);
const now = () => performance.now();
const round = (value) => Math.round(value);

/**
 * Remove what could identify a person or open a door.
 * Every pattern must stay linear: error text can come from visitors, and this runs inside the app.
 */
export function scrub(value, limit = 1000) {
  return String(value ?? '')
    .slice(0, limit * 2)
    // Values that database libraries add to their messages.
    .replace(/(^|\n)([ \t]{0,20})params: [\s\S]*?(?=\n[ \t]{1,20}at |$)/g, '$1$2params: [redacted]')
    .replace(/\)=\((?:[\s\S]{0,600}?\)(?= (?:already|is not|is still|conflicts))|[^\n]*\)|[^\n]*)/g, ')=([redacted])')
    .replace(/(row contains )\([\s\S]*?(?=\n[ \t]{0,20}(?:CONTEXT:|HINT:|at )|$)/g, '$1([redacted])')
    .replace(/(invalid input (?:syntax|value) for [^:\n]{1,100}: )"[^\n]*"/g, '$1[redacted]')
    .replace(/(Unexpected (?:token|non-whitespace|string|number)[^\n]{0,40}?), \.{0,3}"[\s\S]{0,120}?"\.{0,3} is not valid JSON/g, '$1, [redacted] is not valid JSON')
    .replace(/\b([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@]*@/gi, '$1[redacted]@')
    .replace(/(https?:\/\/[^\s?#"')]*)(?:[?#][^\s"')]*)?/gi, '$1')
    .replace(/\/api\/webhooks\/[^\s"')]+/gi, '/api/webhooks/[redacted]')
    .replace(/(?<![\w.+-])[\w.+-]+@[\w-]+\.[\w.-]*[a-z]{2,}/gi, '[email]')
    .replace(/\beyJ[\w+/=-]{12,}(?:\.[\w-]*)*/g, '[token]')
    .replace(/\b(Bearer|Basic)\s{1,5}[\w.~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/(password|passwd|secret|token|authorization|api[_-]?key|cookie)(["']?\s{0,5}[:=]\s{0,5}["']?)[^\s"',;}]+/gi, '$1$2[redacted]')
    .replace(/\b(?:sk|pk|rk|ghp|gho|github_pat|xox[abp])[-_][\w-]{12,}/g, '[token]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
    .slice(0, limit);
}

// Random-looking path parts are often secret links. When in doubt they are hidden.
const opaque = (part) => {
  if (part.length < 12 || /\.[a-z0-9]{2,5}$/i.test(part)) return part.length >= 40;
  if (/[a-z]/.test(part) && /[A-Z]/.test(part)) return true;
  if (/^[a-z0-9]+([-_][a-z0-9]+)+$/.test(part) && !/\d[a-z]+\d/.test(part)) return false;
  return part.length >= 16 && (/\d/.test(part) || part.length >= 24);
};

/** The path as asked for, without its query and with token-like parts hidden. */
export function safePath(url) {
  let path = String(url || '/').split(/[?#]/)[0];
  try { path = decodeURIComponent(path); } catch { /* keep it encoded */ }
  // eslint-disable-next-line no-control-regex
  path = path.replace(/[\u0000-\u001f]/g, '');
  for (const prefix of HIDE) if (path.startsWith(`${prefix}/`)) path = `${prefix}/:id${path.slice(prefix.length + 1).replace(/^[^/]*/, '')}`;
  return path.split('/').slice(0, 9)
    .map((part) => (opaque(part) || part.includes('@') ? ':id' : part.slice(0, 60))).join('/') || '/';
}

/** The path with every id replaced, for counting. */
export function routeOf(url) {
  return safePath(url).split('/')
    .map((part) => (/^\d+$/.test(part) || /^[0-9a-f-]{16,}$/i.test(part) ? ':id' : part)).join('/');
}

const isStatic = (path) => /^\/(_next\/static|_next\/image|assets|_build|static|fonts)\//.test(path)
  || /\.(js|mjs|css|map|png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|mp4|webm|txt|webmanifest)$/i.test(path);

// Thrown on purpose by frameworks, or only means that the visitor left.
const IGNORED = /^(NEXT_REDIRECT|NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT|HANGING_PROMISE)/;
const ignored = (error) => IGNORED.test(String(error?.digest ?? '')) || IGNORED.test(String(error?.message ?? ''))
  || error?.name === 'AbortError' || error?.name === 'ResponseAborted'
  || (error?.code === 'ECONNRESET' && /^aborted$/.test(error?.message ?? '')) || error?.code === 'ERR_STREAM_PREMATURE_CLOSE';

const percentile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0);

/** Keep at most 2,000 samples a window, picked evenly. */
function sample(list, value, seen) {
  if (list.length < 2000) list.push(value);
  else { const at = Math.floor(Math.random() * seen); if (at < 2000) list[at] = value; }
}

function create() {
  let win; let seen = new WeakSet(); let bytes = 0; let day = 0;
  const repeats = new Map();
  let minute = 0; let inMinute = { error: 0, request: 0, slow: 0 };
  let lastStats = 0; let cpu = process.cpuUsage(); let cpuAt = now();
  let lag;
  try { lag = monitorEventLoopDelay({ resolution: 20 }); lag.enable(); } catch { /* not available */ }
  const reset = () => { win = { at: now(), n: 0, err: 0, c4xx: 0, slow: 0, aborted: 0, stat: 0, ms: [], routes: new Map(), up: new Map(), dropped: 0, errors: 0 }; };
  reset();

  function write(event, sync = false) {
    const today = Math.floor(Date.now() / 86_400_000);
    if (today !== day) { day = today; bytes = 0; }
    if (bytes > DAY_BYTES && event.k !== 'stats' && !sync) { win.dropped++; return; }
    let line;
    try { line = `${JSON.stringify({ vitals: 1, t: new Date().toISOString(), ...event })}\n`; } catch { return; }
    bytes += line.length;
    try { if (sync) writeSync(1, line); else process.stdout.write(line); } catch { /* never disturb the app */ }
  }

  function allow(kind, limit) {
    const current = Math.floor(Date.now() / 60_000);
    if (current !== minute) { minute = current; inMinute = { error: 0, request: 0, slow: 0 }; }
    if (inMinute[kind] >= limit) { win.dropped++; return false; }
    inMinute[kind]++;
    return true;
  }

  function captureError(error, context = {}, { level = 'error', sync = false } = {}) {
    try {
      const real = error && typeof error === 'object';
      if (real) { if (seen.has(error) || ignored(error)) return; seen.add(error); }
      win.errors++;
      const rawName = String(real ? error.name || 'Error' : 'Error').slice(0, 200);
      const rawMsg = String((real ? error.message : error) ?? '').slice(0, 2000);
      const rawStack = real && typeof error.stack === 'string' ? error.stack.slice(0, 8000) : undefined;
      // The same error is written five times a window, then only counted. Both limits come before any
      // clean-up of the text, so a flood of errors costs next to nothing.
      const id = `${rawName}|${rawMsg.slice(0, 400).replace(/\d+/g, '#').slice(0, 200)}|${rawStack?.match(/\n[ \t]{1,20}at [^\n]{0,300}/)?.[0] ?? ''}`;
      const entry = repeats.get(id) ?? { n: 0, name: rawName, msg: rawMsg.slice(0, 300) };
      entry.n++;
      if (repeats.size < 500 || repeats.has(id)) repeats.set(id, entry);
      if (!sync && (entry.n > 5 || !allow('error', 60))) return;
      const name = scrub(rawName, 100);
      const msg = scrub(rawMsg, 1000);
      const stack = rawStack === undefined ? undefined : scrub(rawStack, 4000);
      const cause = real && error.cause ? scrub(error.cause?.message ?? error.cause, 500) : undefined;
      const { where, route, method, status, ms, handled = true, ...rest } = context;
      const ctx = Object.fromEntries(Object.entries(rest).slice(0, 10).map(([k, v]) => [scrub(k, 40), scrub(v, 200)]));
      write({ k: 'error', level, name, msg, code: real && error.code ? scrub(error.code, 60) : undefined, digest: real ? error.digest : undefined,
        cause, stack, where, route: route && safePath(route), method, status, ms: ms === undefined ? undefined : round(ms), handled,
        ctx: Object.keys(ctx).length ? ctx : undefined }, sync);
    } catch { /* never disturb the app */ }
  }

  function recordRequest({ method, url, status, ms, ttfb, aborted = false, probe = false, stream = false }) {
    try {
      const path = safePath(url);
      stream ||= LONG_POLL.some((p) => path === p || path.startsWith(`${p}/`));
      if (status >= 500 && !aborted) {
        win.err++;
        if (allow('request', 60)) write({ k: 'request', method, route: path, status, ms: round(ms) });
      } else if (ms >= SLOW && !stream && !aborted && !probe) {
        win.slow++;
        if (allow('slow', 30)) write({ k: 'request', method, route: path, status, ms: round(ms), ttfb: ttfb === undefined ? undefined : round(ttfb), slow: true });
      }
      if (probe) return;
      if (isStatic(path)) { win.stat++; return; }
      win.n++;
      if (aborted) win.aborted++;
      else if (status >= 400 && status < 500) win.c4xx++;
      if (stream || aborted) return;
      sample(win.ms, ms, win.n);
      let route = routeOf(url);
      if (!win.routes.has(route) && win.routes.size >= 400) route = `/${route.split('/')[1]}/*`;
      const entry = win.routes.get(route) ?? { n: 0, err: 0, ms: [] };
      entry.n++; if (status >= 500) entry.err++;
      if (entry.ms.length < 300) entry.ms.push(ms); else entry.ms[Math.floor(Math.random() * 300)] = ms;
      win.routes.set(route, entry);
    } catch { /* never disturb the app */ }
  }

  function recordUpstream(host, ms, failed) {
    try {
      const name = win.up.has(host) || win.up.size < 40 ? host : 'other';
      const entry = win.up.get(name) ?? { n: 0, err: 0, ms: [] };
      entry.n++; if (failed) entry.err++;
      if (entry.ms.length < 300) entry.ms.push(ms);
      win.up.set(name, entry);
      if (ms >= UPSTREAM_SLOW && allow('slow', 30)) write({ k: 'slow', what: 'upstream', name: host, ms: round(ms), failed: failed || undefined });
    } catch { /* never disturb the app */ }
  }

  function recordSlow(what, name, ms, ctx) {
    try {
      if (allow('slow', 30)) write({ k: 'slow', what, name: scrub(name, 300), ms: round(ms), ctx: ctx && scrub(JSON.stringify(ctx), 300) });
    } catch { /* never disturb the app */ }
  }

  /** Run a background job: it is timed, and a failure is reported and thrown again. */
  async function job(name, run) {
    const at = now();
    try { const value = await run(); write({ k: 'job', name, ok: true, ms: round(now() - at) }); return value; } catch (error) {
      captureError(error, { where: 'job', job: name });
      write({ k: 'job', name, ok: false, ms: round(now() - at) });
      throw error;
    }
  }

  // /brands/a, /brands/b, ... become /brands/* once there are many of them.
  function topRoutes() {
    const parents = new Map();
    for (const route of win.routes.keys()) { const p = route.slice(0, route.lastIndexOf('/')); parents.set(p, (parents.get(p) ?? 0) + 1); }
    const merged = new Map();
    for (const [route, entry] of win.routes) {
      const p = route.slice(0, route.lastIndexOf('/'));
      const name = p && parents.get(p) > 5 ? `${p}/*` : route;
      const into = merged.get(name) ?? { n: 0, err: 0, ms: [] };
      into.n += entry.n; into.err += entry.err; into.ms.push(...entry.ms);
      merged.set(name, into);
    }
    const rows = [...merged].map(([r, e]) => { const s = e.ms.sort((a, b) => a - b); return { r, n: e.n, err: e.err, p50: round(percentile(s, 0.5)), p95: round(percentile(s, 0.95)) }; });
    const pick = new Set([...rows].sort((a, b) => b.n - a.n).slice(0, 6));
    for (const row of [...rows].sort((a, b) => b.n * b.p95 - a.n * a.p95).slice(0, 4)) pick.add(row);
    for (const row of rows.filter((r) => r.err).sort((a, b) => b.err - a.err).slice(0, 3)) pick.add(row);
    return [...pick];
  }

  function flush(sync = false) {
    try {
      const at = now();
      const busy = win.n + win.stat + win.errors + win.err + win.up.size + win.dropped > 0;
      if (!busy && at - lastStats < 3_600_000 - 1000 && lastStats) { reset(); lag?.reset(); return; }
      lastStats = at;
      const sorted = win.ms.sort((a, b) => a - b);
      const used = process.cpuUsage(cpu); const elapsed = at - cpuAt;
      cpu = process.cpuUsage(); cpuAt = at;
      const memory = process.memoryUsage();
      const again = [...repeats.values()].filter((e) => e.n > 5).sort((a, b) => b.n - a.n).slice(0, 5)
        .map((e) => ({ id: `${scrub(e.name, 100)}: ${scrub(e.msg, 300).replace(/\d+/g, '#')}`.slice(0, 160), n: e.n }));
      write({ k: 'stats', win_s: round((at - win.at) / 1000), n: win.n, err: win.err, c4xx: win.c4xx, slow: win.slow, aborted: win.aborted, static: win.stat,
        errors: win.errors, p50: round(percentile(sorted, 0.5)), p95: round(percentile(sorted, 0.95)), p99: round(percentile(sorted, 0.99)), max: round(sorted.at(-1) ?? 0),
        rss_mb: round(memory.rss / 1048576), heap_mb: round(memory.heapUsed / 1048576), mem_limit_mb: memoryLimit(), cpu_pct: Math.round(((used.user + used.system) / 1000 / elapsed) * 1000) / 10,
        lag_p99_ms: lag ? Math.max(0, round(lag.percentile(99) / 1e6 - 20)) : undefined, lag_max_ms: lag ? Math.max(0, round(lag.max / 1e6 - 20)) : undefined,
        up_s: round(process.uptime()), routes: topRoutes(),
        upstream: [...win.up].map(([host, e]) => ({ host, n: e.n, err: e.err, p95: round(percentile(e.ms.sort((a, b) => a - b), 0.95)) })).sort((a, b) => b.n - a.n).slice(0, 8),
        repeats: again.length ? again : undefined, dropped: win.dropped || undefined }, sync);
      lag?.reset(); repeats.clear(); seen = new WeakSet(); reset();
    } catch { reset(); }
  }
  return { captureError, recordRequest, recordUpstream, recordSlow, job, flush, write };
}

let limit;
function memoryLimit() {
  if (limit === undefined) {
    try { limit = Number(readFileSync('/sys/fs/cgroup/memory.max', 'utf8')) / 1048576 || null; } catch { limit = null; }
    if (limit) limit = round(limit);
  }
  return limit ?? undefined;
}

/** Headers given straight to writeHead (an object, pairs or a flat list) cannot be read back later. */
function contentType(headers) {
  if (!headers || typeof headers !== 'object') return undefined;
  const pairs = !Array.isArray(headers) ? Object.entries(headers)
    : Array.isArray(headers[0]) ? headers : headers.flatMap((name, i) => (i % 2 ? [] : [[name, headers[i + 1]]]));
  return pairs.find(([name]) => String(name).toLowerCase() === 'content-type')?.[1];
}

function install(api) {
  // Every HTTP server in this process, whichever framework opened it.
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, req, res, ...rest) {
    if (event === 'request' && res && !res[KEY]) {
      try {
        res[KEY] = true;
        const at = now(); let ttfb; let done = false; let sent;
        const url = req.url; const method = req.method;
        const probe = !req.headers['x-forwarded-for'] && /^(::1|127\.|::ffff:127\.)/.test(req.socket?.remoteAddress ?? '');
        const writeHead = res.writeHead;
        res.writeHead = function (...args) { ttfb ??= now() - at; sent ??= contentType(args.at(-1)); return writeHead.apply(this, args); };
        const end = (aborted) => {
          if (done) return; done = true;
          const type = String(sent ?? res.getHeader?.('content-type') ?? '');
          api.recordRequest({ method, url, status: res.statusCode, ms: now() - at, ttfb, aborted, probe, stream: type.startsWith('text/event-stream') });
        };
        res.once('finish', () => end(false));
        res.once('close', () => end(!res.writableFinished));
      } catch { /* serve the request anyway */ }
    }
    return emit.call(this, event, req, res, ...rest);
  };

  // Frameworks catch errors and print them, so read them on the way out.
  const print = console.error;
  console.error = function (...args) {
    try {
      for (const arg of args) {
        const found = arg instanceof Error ? arg : [arg?.error, arg?.err].find((v) => v instanceof Error)
          ?? (arg && typeof arg === 'object' && typeof arg.stack === 'string' && typeof arg.message === 'string' ? arg : null);
        if (found) { const label = args.find((v) => typeof v === 'string' && /\w/.test(v)); api.captureError(found, { where: 'console', note: label && label !== found.message ? label.slice(0, 120) : '' }); break; }
      }
    } catch { /* print it anyway */ }
    return print.apply(this, args);
  };

  // Only observes: the process still crashes or carries on exactly as before.
  process.on('uncaughtExceptionMonitor', (error, origin) => { api.captureError(error, { where: origin, handled: false }, { level: 'fatal', sync: true }); });
  const watchRejections = () => { if (process.listenerCount('unhandledRejection') > 0) process.on('unhandledRejection', (reason) => api.captureError(reason, { where: 'unhandledRejection', handled: false })); };
  setTimeout(watchRejections, 5000).unref();

  // Outgoing calls: host names only, because paths can hold keys.
  const started = new WeakMap();
  const undiciHost = (request) => { try { return new URL(request.origin).host; } catch { return 'unknown'; } };
  const local = (host) => /^(127\.|localhost|\[?::1)/.test(host);
  const finish = (key, host, failed) => { const at = started.get(key); if (at === undefined) return; started.delete(key); if (!local(host)) api.recordUpstream(host, now() - at, failed); };
  diagnostics.subscribe('undici:request:create', ({ request }) => { started.set(request, now()); });
  diagnostics.subscribe('undici:request:headers', ({ request, response }) => finish(request, undiciHost(request), response.statusCode >= 500));
  diagnostics.subscribe('undici:request:error', ({ request }) => finish(request, undiciHost(request), true));
  diagnostics.subscribe('http.client.request.start', ({ request }) => { started.set(request, now()); });
  diagnostics.subscribe('http.client.response.finish', ({ request, response }) => finish(request, String(request.getHeader?.('host') ?? 'unknown'), response.statusCode >= 500));
  diagnostics.subscribe('http.client.request.error', ({ request }) => finish(request, String(request.getHeader?.('host') ?? 'unknown'), true));

  setInterval(() => api.flush(), WINDOW).unref();
  process.on('exit', () => api.flush(true));
  api.write({ k: 'start', runtime: `node ${process.versions.node}`, pid: process.pid, release: env.VITALS_RELEASE || env.GIT_SHA || undefined });
}

const off = { captureError() {}, recordRequest() {}, recordUpstream() {}, recordSlow() {}, job: (_, run) => run(), flush() {}, write() {} };
const api = globalThis[KEY] ?? (globalThis[KEY] = env.VITALS === 'off' ? off : create());
if (api !== off && !api.installed) { api.installed = true; try { install(api); } catch { /* the app matters more */ } }

export const { captureError, recordSlow, job } = api;
export default api;
