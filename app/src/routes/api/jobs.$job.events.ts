import { createFileRoute } from "@tanstack/react-router"
import { clientIp, subscribe } from "@/server/jobs"
import type { JobEvent } from "@/server/jobs"
import { analysisInfo } from "@/server/storage"

const MAX_STREAM_MS = 10 * 60_000

/** Server-sent progress events for one analysis job. */
export const Route = createFileRoute("/api/jobs/$job/events")({
  server: {
    handlers: {
      GET: ({ params, request }) => {
        const enc = new TextEncoder()
        let sub: { stop: () => void } | null = null
        let ping: ReturnType<typeof setInterval> | undefined
        let cap: ReturnType<typeof setTimeout> | undefined
        const cleanup = () => {
          clearInterval(ping)
          clearTimeout(cap)
          sub?.stop()
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let closed = false
            const close = () => {
              if (closed) return
              closed = true
              cleanup()
              try {
                controller.close()
              } catch {
                // already closed
              }
            }
            const send = (e: JobEvent) => {
              if (closed) return
              try {
                controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`))
              } catch {
                close()
                return
              }
              if (e.stage === "done" || e.stage === "error") close()
            }
            const r = subscribe(params.job, clientIp(request), send)
            if (r === "busy") {
              send({ stage: "error", message: "Too many open pages. Close a few and reload." })
              return
            }
            if (!r) {
              // Not in memory (for example after a restart): a finished analysis on disk is still good.
              void analysisInfo(params.job).then((done) =>
                send(done ? { stage: "done", rounds: 0 } : { stage: "error", message: "This analysis has expired. Upload the demo again." }),
              )
              return
            }
            sub = r
            if (closed) {
              cleanup()
              return
            }
            ping = setInterval(() => {
              try {
                controller.enqueue(enc.encode(": ping\n\n"))
              } catch {
                close()
              }
            }, 15000)
            cap = setTimeout(close, MAX_STREAM_MS)
            request.signal.addEventListener("abort", close, { once: true })
          },
          cancel() {
            cleanup()
          },
        })
        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-store",
            connection: "keep-alive",
            "x-accel-buffering": "no",
            "x-robots-tag": "noindex",
          },
        })
      },
    },
  },
})
