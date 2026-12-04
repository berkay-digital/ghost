import { UploadError } from "./jobs"

export function errorResponse(e: unknown): Response {
  const err = e instanceof UploadError ? e : new UploadError("Upload failed. Try again.", 500)
  if (!(e instanceof UploadError)) console.error("[ghost] upload error:", e)
  const headers: Record<string, string> = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
  if (err.retryAfter) headers["retry-after"] = String(err.retryAfter)
  return new Response(err.message, { status: err.status, headers })
}

export const json = (body: unknown) => Response.json(body, { headers: { "cache-control": "no-store" } })
