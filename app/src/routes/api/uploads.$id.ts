import { createFileRoute } from "@tanstack/react-router"
import { putChunk, UploadError } from "@/server/jobs"
import { errorResponse, json } from "@/server/http"

/** Send one part of an upload: PUT /api/uploads/<id>?offset=<bytes already sent>. */
export const Route = createFileRoute("/api/uploads/$id")({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const offset = Number(new URL(request.url).searchParams.get("offset"))
          if (!Number.isInteger(offset) || offset < 0) throw new UploadError("Bad request.")
          return json(await putChunk(request, params.id, offset))
        } catch (e) {
          return errorResponse(e)
        }
      },
    },
  },
})
