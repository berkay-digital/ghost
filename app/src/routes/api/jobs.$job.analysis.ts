import { createReadStream } from "node:fs"
import { Readable } from "node:stream"
import { createFileRoute } from "@tanstack/react-router"
import { analysisInfo } from "@/server/storage"

export const Route = createFileRoute("/api/jobs/$job/analysis")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const info = await analysisInfo(params.job)
        if (!info) return new Response("This analysis has expired. Upload the demo again.", { status: 404, headers: { "cache-control": "private, no-store", "x-robots-tag": "noindex" } })
        const stream = createReadStream(info.path)
        stream.on("error", () => {})
        return new Response(Readable.toWeb(stream) as ReadableStream, {
          headers: {
            "content-type": "application/json",
            "content-length": String(info.size),
            "cache-control": "private, no-store",
            "x-robots-tag": "noindex",
          },
        })
      },
    },
  },
})
