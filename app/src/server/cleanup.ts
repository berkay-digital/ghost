// Runs with the server from its first second, also when nobody visits: the promise to delete
// matches after 12 hours must not depend on traffic.
import { cleanJobs, HEARTBEAT_MS } from "./storage"

export default function startCleanup() {
  let busy = false
  const run = async () => {
    if (busy) return
    busy = true
    await cleanJobs().catch((e) => console.error("[ghost] cleanup failed", e))
    busy = false
  }
  void run()
  setInterval(run, HEARTBEAT_MS).unref()
}
