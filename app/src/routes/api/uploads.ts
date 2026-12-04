import { createFileRoute } from "@tanstack/react-router"
import { startUpload, UploadError } from "@/server/jobs"
import { errorResponse, json } from "@/server/http"

const MAX_INIT_BYTES = 1024

async function readSmallText(request: Request): Promise<string> {
  const declared = Number(request.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > MAX_INIT_BYTES) throw new UploadError("Bad request.", 413)
  const reader = request.body?.getReader()
  if (!reader) throw new UploadError("Bad request.")
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_INIT_BYTES) {
      void reader.cancel().catch(() => {})
      throw new UploadError("Bad request.", 413)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, total).toString("utf8")
}

/** Start a chunked upload: body {"size": bytes}. Returns {upload, chunk}. */
export const Route = createFileRoute("/api/uploads")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const text = await readSmallText(request)
          let size = Number.NaN
          try {
            size = Number(JSON.parse(text)?.size)
          } catch {
            throw new UploadError("Bad request.")
          }
          return json(await startUpload(request, size))
        } catch (e) {
          return errorResponse(e)
        }
      },
    },
  },
})
