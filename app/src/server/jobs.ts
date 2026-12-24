// Demo analysis jobs: store the upload, run the Python analyzer, stream its progress.
// Server-only module (imported from API routes).
//
// Runs one analysis at a time by default, with a short queue, per-IP and global rate limits,
// upload and analysis timeouts, a free-disk check, bounded CPU threads at low priority, and
// timed cleanup. Python only runs while a demo is being analyzed.
import { type ChildProcess, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFile, mkdir, readdir, rm, stat, statfs } from "node:fs/promises"
import path from "node:path"
import { clientIp } from "./ip"

export { clientIp }

export type JobEvent =
  | { stage: "queued"; position: number }
  | { stage: "header"; map: string }
  | { stage: "parsed"; rounds: number; facts: string[] }
  | { stage: "models" }
  | { stage: "done"; rounds: number }
  | { stage: "error"; message: string }

interface Job {
  id: string
  dir: string
  events: JobEvent[]
  listeners: Set<(e: JobEvent) => void>
  created: number
  finished: boolean
}

const env = (k: string, d: number) => {
  const v = Number(process.env[k])
  return Number.isFinite(v) && v > 0 ? v : d
}

const ROOT = process.env.GHOST_ROOT ?? path.resolve(process.cwd(), "..")
const PYTHON = process.env.GHOST_PYTHON ?? path.join(ROOT, ".venv/bin/python")
const JOBS_DIR = process.env.GHOST_JOBS ?? path.join(ROOT, "data/jobs")
const MODELS_DIR = process.env.GHOST_MODELS ?? path.join(ROOT, "runs/tactical")
const MAPS_DIR = process.env.GHOST_MAPS ?? path.join(ROOT, "data/tactical/maps")
const MAX_BYTES = env("GHOST_MAX_UPLOAD_MB", 600) * 1024 * 1024
const MAX_RUNNING = env("GHOST_MAX_RUNNING", 1)
const MAX_QUEUE = env("GHOST_MAX_QUEUE", 4)
const MAX_UPLOADING = env("GHOST_MAX_UPLOADING", 3) // uploads streaming in at once, all clients
const JOB_TIMEOUT_MS = env("GHOST_JOB_TIMEOUT_S", 240) * 1000
// Keep upload parts small so each request finishes well under typical proxy body and timeout limits.
export const CHUNK_BYTES = 8 * 1024 * 1024
const PART_MAX_MS = 55_000 // a part that takes longer than this is dropped (minimum ~150 KB/s)
const UPLOAD_IDLE_MS = 90_000 // an upload with no new part for this long is dropped
const UPLOAD_MAX_MS = 20 * 60_000
const MIN_FREE_BYTES = env("GHOST_MIN_FREE_GB", 3) * 1024 ** 3
const THREADS = String(env("GHOST_THREADS", 2))
const KEEP_MS = env("GHOST_KEEP_HOURS", 12) * 3600 * 1000
// Rate limits per client (IPv6 grouped by /64): upload attempts per hour, demos per hour and per day,
// plus analyses for everyone per hour (only successful ones count, so junk cannot drain it).
const STARTS_PER_HOUR = env("GHOST_STARTS_PER_HOUR", 10)
const PER_IP_HOUR = env("GHOST_UPLOADS_PER_HOUR", 4)
const PER_IP_DAY = env("GHOST_UPLOADS_PER_DAY", 12)
const GLOBAL_HOUR = env("GHOST_UPLOADS_GLOBAL_HOUR", 60)
const SSE_PER_IP = 6

// A failed background cleanup must never take the server down.
process.on("unhandledRejection", (e) => console.error("[ghost] unhandled rejection", e))

const jobs = new Map<string, Job>()
const queue: Job[] = []
const children = new Set<ChildProcess>()
let running = 0
interface Upload {
  id: string
  ip: string
  dir: string
  size: number
  received: number
  started: number
  touched: number
  busy: boolean
}
const uploads = new Map<string, Upload>()
const sseByIp = new Map<string, number>()
const hits = new Map<string, number[]>() // client -> finished upload timestamps (last 24 h)
const starts = new Map<string, number[]>() // client -> upload start timestamps (last hour)
let globalHits: number[] = [] // successful analyses (last hour)

/** Rate-limit key: the address, with IPv6 cut to its /64 (one connection usually owns a whole /64). */
function clientKey(ip: string): string {
  if (!ip.includes(":") || ip.startsWith("::ffff:")) return ip.replace(/^::ffff:/, "")
  const [head] = ip.split("%")
  const halves = head.split("::")
  const left = halves[0] ? halves[0].split(":") : []
  const right = halves.length > 1 && halves[1] ? halves[1].split(":") : []
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`
}

export class UploadError extends Error {
  constructor(message: string, readonly status = 400, readonly retryAfter?: number) {
    super(message)
  }
}

function checkRate(key: string) {
  const now = Date.now()
  const hour = now - 3600_000
  const day = now - 86_400_000
  globalHits = globalHits.filter((t) => t > hour)
  const mine = (hits.get(key) ?? []).filter((t) => t > day)
  if (mine.length) hits.set(key, mine)
  else hits.delete(key)
  const lastHour = mine.filter((t) => t > hour)
  const tries = (starts.get(key) ?? []).filter((t) => t > hour)
  if (tries.length >= STARTS_PER_HOUR) {
    const wait = Math.ceil((tries[0] + 3600_000 - now) / 1000)
    throw new UploadError(`Too many uploads started this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, 429, wait)
  }
  if (globalHits.length >= GLOBAL_HOUR) {
    throw new UploadError("GHOST is busy right now. Try again in a few minutes.", 429, 300)
  }
  if (lastHour.length >= PER_IP_HOUR) {
    const wait = Math.ceil((lastHour[0] + 3600_000 - now) / 1000)
    throw new UploadError(`You have uploaded ${PER_IP_HOUR} demos this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, 429, wait)
  }
  if (mine.length >= PER_IP_DAY) {
    const wait = Math.ceil((mine[0] + 86_400_000 - now) / 1000)
    throw new UploadError(`You have reached today's limit of ${PER_IP_DAY} demos. Try again tomorrow.`, 429, wait)
  }
}

function emit(job: Job, e: JobEvent) {
  if (job.finished) return
  job.events.push(e)
  if (e.stage === "done" || e.stage === "error") job.finished = true
  for (const l of job.listeners) l(e)
  if (job.finished) job.listeners.clear()
}

function remove(p: string) {
  rm(p, { recursive: true, force: true }).catch((e) => console.error("[ghost] could not delete", p, e))
}

function dropUpload(u: Upload) {
  uploads.delete(u.id)
  remove(u.dir)
}

/** Only this site may upload: browsers send Sec-Fetch-Site and Origin on these requests. */
function sameOrigin(request: Request) {
  const site = request.headers.get("sec-fetch-site")
  if (site && site !== "same-origin" && site !== "none") throw new UploadError("Uploads only come from this site.", 403)
  const origin = request.headers.get("origin")
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host")
  if (origin && host) {
    let originHost: string
    try {
      originHost = new URL(origin).host
    } catch {
      throw new UploadError("Uploads only come from this site.", 403)
    }
    if (originHost !== host.split(",")[0].trim()) throw new UploadError("Uploads only come from this site.", 403)
  }
}

/** Begin a chunked upload of `size` bytes. Limits are checked here, before any data arrives. */
export async function startUpload(request: Request, size: number): Promise<{ upload: string; chunk: number }> {
  sameOrigin(request)
  const ip = clientKey(clientIp(request))
  const mb = Math.round(MAX_BYTES / 1024 ** 2)
  if (!Number.isInteger(size) || size < 1024) throw new UploadError("That file is too small to be a demo.")
  if (size > MAX_BYTES) throw new UploadError(`That demo is over ${mb} MB.`, 413)
  checkRate(ip)
  if (queue.length >= MAX_QUEUE) throw new UploadError("A few demos are ahead of yours. Try again in a few minutes.", 503, 120)
  // One upload per client: a new one replaces their own earlier upload unless a part is arriving right now.
  for (const u of [...uploads.values()]) {
    if (u.ip !== ip) continue
    if (u.busy) throw new UploadError("Your previous upload is still going.", 429, 30)
    dropUpload(u)
  }
  const active = [...uploads.values()]
  if (active.length >= MAX_UPLOADING) throw new UploadError("Several uploads are in progress. Try again in a minute.", 503, 60)
  // Reserve the slot and count the attempt now, before any await, so parallel requests cannot slip past.
  const id = randomUUID()
  const dir = path.join(JOBS_DIR, id)
  const now = Date.now()
  const u: Upload = { id, ip, dir, size, received: 0, started: now, touched: now, busy: true }
  uploads.set(id, u)
  if (starts.size > 10_000) {
    const cutoff = now - 3600_000
    for (const [k, ts] of starts) {
      const keep = ts.filter((t) => t > cutoff)
      if (keep.length) starts.set(k, keep)
      else starts.delete(k)
    }
  }
  starts.set(ip, [...(starts.get(ip) ?? []).filter((t) => t > now - 3600_000), now])
  try {
    const fs = await statfs(JOBS_DIR).catch(() => null)
    const reserved = [...uploads.values()].reduce((n, x) => n + x.size, 0) + queue.length * MAX_BYTES
    if (fs && fs.bavail * fs.bsize < MIN_FREE_BYTES + reserved) {
      throw new UploadError("GHOST is out of room right now. Try again later.", 503, 600)
    }
    await mkdir(dir, { recursive: true })
  } catch (e) {
    dropUpload(u)
    throw e
  }
  u.busy = false
  return { upload: id, chunk: CHUNK_BYTES }
}

/** Append one chunk. Chunks must arrive in order, from the same client, at the expected offset. */
export async function putChunk(request: Request, id: string, offset: number): Promise<{ received: number }> {
  sameOrigin(request)
  if (!UUID.test(id)) throw new UploadError("This upload has expired. Start again.", 404)
  const u = uploads.get(id)
  if (!u || u.ip !== clientKey(clientIp(request))) throw new UploadError("This upload has expired. Start again.", 404)
  if (u.busy) throw new UploadError("Send one part at a time.", 409)
  if (offset !== u.received) throw new UploadError("Parts arrived out of order. Start again.", 409)
  u.busy = true
  try {
    const declared = Number(request.headers.get("content-length"))
    if (Number.isFinite(declared) && declared > CHUNK_BYTES) throw new UploadError("That part is too big.", 413)
    // Read the body with a hard cap so a client cannot send more than it claimed.
    const reader = request.body?.getReader()
    if (!reader) throw new UploadError("No data received.")
    const parts: Uint8Array[] = []
    let n = 0
    let late = false
    const deadline = setTimeout(() => {
      late = true
      void reader.cancel().catch(() => {})
    }, PART_MAX_MS)
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        n += value.length
        if (n > CHUNK_BYTES || u.received + n > u.size) {
          void reader.cancel().catch(() => {})
          throw new UploadError("That part is too big.", 413)
        }
        parts.push(value)
      }
    } finally {
      clearTimeout(deadline)
    }
    if (late) throw new UploadError("The connection is too slow to upload a demo. Try again on a faster one.", 408)
    if (!n) throw new UploadError("No data received.")
    const buf = Buffer.concat(parts, n)
    // Refuse anything that is not a CS2 demo before the rest of it is sent.
    if (u.received === 0 && !buf.subarray(0, 8).toString("latin1").startsWith("PBDEMS2")) {
      dropUpload(u)
      throw new UploadError("That file is not a CS2 demo.")
    }
    await appendFile(path.join(u.dir, "match.dem"), buf)
    u.received += n
    u.touched = Date.now()
    return { received: u.received }
  } catch (e) {
    dropUpload(u)
    if (!(e instanceof UploadError)) console.error("[ghost] upload part failed", e)
    throw e instanceof UploadError ? e : new UploadError("The upload did not finish. Try again.")
  } finally {
    u.busy = false
  }
}

/** All parts are in: check the file and queue it for analysis. */
export async function finishUpload(request: Request, id: string): Promise<string> {
  sameOrigin(request)
  if (!UUID.test(id)) throw new UploadError("This upload has expired. Start again.", 404)
  const u = uploads.get(id)
  const ip = clientKey(clientIp(request))
  if (!u || u.ip !== ip) throw new UploadError("This upload has expired. Start again.", 404)
  if (u.busy || u.received !== u.size) throw new UploadError("The upload is not complete yet.", 409)
  // Claim the upload synchronously before any await so concurrent finish calls cannot double-queue it.
  u.busy = true
  uploads.delete(id)
  const s = await stat(path.join(u.dir, "match.dem")).catch(() => null)
  if (!s || s.size !== u.size) {
    remove(u.dir)
    throw new UploadError("The upload did not finish. Try again.")
  }
  if (queue.length >= MAX_QUEUE) {
    remove(u.dir)
    throw new UploadError("A few demos are ahead of yours. Try again in a few minutes.", 503, 120)
  }
  const now = Date.now()
  hits.set(ip, [...(hits.get(ip) ?? []), now])
  const job: Job = { id, dir: u.dir, events: [], listeners: new Set(), created: now, finished: false }
  jobs.set(id, job)
  queue.push(job)
  emit(job, { stage: "queued", position: queue.length + running - MAX_RUNNING })
  pump()
  return id
}

function pump() {
  while (running < MAX_RUNNING && queue.length) {
    const job = queue.shift()!
    running++
    run(job).finally(() => {
      running--
      pump()
    })
  }
}

function run(job: Job): Promise<void> {
  return new Promise((resolve) => {
    const out = path.join(job.dir, "analysis.json")
    // Low priority and bounded threads to keep request handling responsive during analysis.
    const child = spawn(
      "nice",
      ["-n", "10", PYTHON, "-m", "ghost.tactical.analyze", "--demo", path.join(job.dir, "match.dem"), "--out", out,
        "--models", MODELS_DIR, "--maps", MAPS_DIR],
      {
        cwd: ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          HOME: process.env.HOME ?? "/tmp",
          PYTHONUNBUFFERED: "1",
          MALLOC_ARENA_MAX: "2",
          GHOST_ANALYZER_MEMORY_GB: process.env.GHOST_ANALYZER_MEMORY_GB ?? "2.5",
          OMP_NUM_THREADS: THREADS,
          OPENBLAS_NUM_THREADS: THREADS,
          MKL_NUM_THREADS: THREADS,
          RAYON_NUM_THREADS: THREADS,
          POLARS_MAX_THREADS: THREADS,
        },
      },
    )
    children.add(child)
    const timer = setTimeout(() => {
      if (!job.finished) console.error("[ghost] analysis failed", new Error("Analyzer timed out"))
      emit(job, { stage: "error", message: "This demo took too long to read." })
      child.kill("SIGKILL")
    }, JOB_TIMEOUT_MS)
    let buf = ""
    let errTail = ""
    child.stdout.on("data", (d: Buffer) => {
      buf = (buf + d.toString()).slice(-65536)
      let i: number
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line.startsWith("{")) continue
        try {
          const e = JSON.parse(line) as JobEvent
          if (e.stage === "parsed") remove(path.join(job.dir, "match.dem"))
          if (e.stage === "done") globalHits.push(Date.now())
          emit(job, e)
        } catch {
          // not a progress line
        }
      }
    })
    child.stderr.on("data", (d: Buffer) => {
      errTail = (errTail + d.toString()).slice(-4000)
    })
    const finish = (code: number | null) => {
      children.delete(child)
      clearTimeout(timer)
      remove(path.join(job.dir, "match.dem"))
      if (!job.finished) {
        if (code !== 0) {
          console.error(`[ghost] job ${job.id} failed (${code}):\n${errTail}`)
          console.error("[ghost] analysis failed", new Error(`Analyzer exited with code ${code}`))
        }
        emit(job, code === 0 ? { stage: "done", rounds: 0 } : { stage: "error", message: "Something went wrong while reading this demo." })
      }
      resolve()
    }
    child.on("error", (e) => {
      console.error("[ghost] analyzer error", e)
      finish(1)
    })
    child.on("close", finish)
  })
}

/** Follow a job's progress. Returns null for unknown jobs or when the client has too many streams open. */
export function subscribe(id: string, addr: string, fn: (e: JobEvent) => void): { stop: () => void } | null | "busy" {
  const ip = clientKey(addr)
  const job = jobs.get(id)
  if (!job) return null
  if ((sseByIp.get(ip) ?? 0) >= SSE_PER_IP) return "busy"
  for (const e of job.events) fn(e)
  if (job.finished) return { stop: () => {} }
  sseByIp.set(ip, (sseByIp.get(ip) ?? 0) + 1)
  job.listeners.add(fn)
  let stopped = false
  return {
    stop: () => {
      if (stopped) return
      stopped = true
      job.listeners.delete(fn)
      const n = (sseByIp.get(ip) ?? 1) - 1
      if (n > 0) sseByIp.set(ip, n)
      else sseByIp.delete(ip)
    },
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export async function analysisInfo(id: string): Promise<{ path: string; size: number } | null> {
  if (!UUID.test(id)) return null
  const p = path.join(JOBS_DIR, id, "analysis.json")
  try {
    const s = await stat(p)
    return Date.now() - s.mtimeMs < KEEP_MS ? { path: p, size: s.size } : null
  } catch {
    return null
  }
}

export async function analysisPath(id: string): Promise<string | null> {
  return (await analysisInfo(id))?.path ?? null
}

// Delete old jobs and their files, including any left on disk from before a restart.
async function sweep() {
  const now = Date.now()
  for (const u of uploads.values()) {
    if (!u.busy && (now - u.touched > UPLOAD_IDLE_MS || now - u.started > UPLOAD_MAX_MS)) dropUpload(u)
  }
  for (const [id, job] of jobs) {
    if (job.finished && now - job.created > KEEP_MS) jobs.delete(id)
  }
  for (const [m, span] of [[hits, 86_400_000], [starts, 3600_000]] as const) {
    for (const [k, ts] of m) {
      const keep = ts.filter((t) => t > now - span)
      if (keep.length) m.set(k, keep)
      else m.delete(k)
    }
  }
  const names = await readdir(JOBS_DIR).catch(() => [] as string[])
  for (const name of names) {
    if (!UUID.test(name) || uploads.has(name) || (jobs.get(name) && !jobs.get(name)!.finished)) continue
    const dir = path.join(JOBS_DIR, name)
    const s = await stat(dir).catch(() => null)
    if (s && now - s.mtimeMs > KEEP_MS) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

// After a restart nothing in memory refers to the files on disk: remove every raw demo and every
// folder without a finished analysis. Finished analyses stay until they expire.
async function startupCleanup() {
  await mkdir(JOBS_DIR, { recursive: true })
  for (const name of await readdir(JOBS_DIR).catch(() => [] as string[])) {
    if (!UUID.test(name)) continue
    const dir = path.join(JOBS_DIR, name)
    const done = await stat(path.join(dir, "analysis.json")).then(() => true, () => false)
    if (done) await rm(path.join(dir, "match.dem"), { force: true }).catch(() => {})
    else await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
startupCleanup()
  .then(sweep)
  .catch((e) => console.error("[ghost] cleanup failed", e))
setInterval(() => sweep().catch((e) => console.error("[ghost] sweep failed", e)), 30_000).unref()

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => {
    for (const c of children) c.kill("SIGKILL")
    process.exit(0)
  })
}
