// The jobs folder on disk: where matches live, how long they stay, and the clean-up.
// The folder can be shared by two running servers (the old and the new one during an update), so
// nothing here may rely on what this process remembers. The files alone decide:
//   - a finished match (analysis.json) stays until its own age passes the limit;
//   - a folder without one belongs to a running upload or analysis. Its server refreshes the
//     folder's time every 30 seconds, so a folder with an old time belongs to nobody any more.
import { mkdir, readdir, rm, stat, utimes } from "node:fs/promises"
import path from "node:path"

export const env = (k: string, d: number) => {
  const v = Number(process.env[k])
  return Number.isFinite(v) && v > 0 ? v : d
}

export const ROOT = process.env.GHOST_ROOT ?? path.resolve(process.cwd(), "..")
export const JOBS_DIR = process.env.GHOST_JOBS ?? path.join(ROOT, "data/jobs")
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const HEARTBEAT_MS = 30_000
export const KEEP_MS = env("GHOST_KEEP_HOURS", 12) * 3600 * 1000
const ABANDONED_MS = 10 * HEARTBEAT_MS

const modified = (p: string) => stat(p).then((s) => s.mtimeMs, () => null)

/** A finished match that has not expired yet. */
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

/** Mark a folder as in use, so no clean-up takes it. */
export async function keepAlive(dir: string) {
  const now = new Date()
  await utimes(dir, now, now).catch(() => {}) // already gone
}

/** Delete expired matches, and what uploads and analyses left behind when their server stopped. */
export async function cleanJobs() {
  await mkdir(JOBS_DIR, { recursive: true })
  for (const name of await readdir(JOBS_DIR)) {
    if (!UUID.test(name)) continue
    const dir = path.join(JOBS_DIR, name)
    const touched = await modified(dir)
    // Looked at after the folder's time: an analysis that finishes in between is seen here.
    const finished = await modified(path.join(dir, "analysis.json"))
    if (finished != null) {
      if (Date.now() - finished > KEEP_MS) await rm(dir, { recursive: true, force: true }).catch(report)
      else await rm(path.join(dir, "match.dem"), { force: true }).catch(report)
    } else if (touched != null && Date.now() - touched > ABANDONED_MS) {
      await rm(dir, { recursive: true, force: true }).catch(report)
    }
  }
}

const report = (e: unknown) => console.error("[ghost] cleanup failed", e)
