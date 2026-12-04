import { createFileRoute } from "@tanstack/react-router"
import { finishUpload } from "@/server/jobs"
import { errorResponse, json } from "@/server/http"

/** All parts sent: queue the demo for analysis. Returns {job}. */
export const Route = createFileRoute("/api/uploads/$id/finish")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          return json({ job: await finishUpload(request, params.id) })
        } catch (e) {
          return errorResponse(e)
        }
      },
    },
  },
})
