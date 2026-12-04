import { createMiddleware, createStart } from "@tanstack/react-start"

// Everything the app loads is its own: scripts, styles, fonts, data. Inline scripts and styles are
// needed for server rendering and hydration; there are no third-party origins.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ")

const securityHeaders = createMiddleware().server(async ({ next }) => {
  const result = await next()
  if (process.env.NODE_ENV === "production") {
    const h = result.response.headers
    h.set("content-security-policy", CSP)
    h.set("x-content-type-options", "nosniff")
    h.set("referrer-policy", "strict-origin-when-cross-origin")
    h.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()")
    h.set("cross-origin-opener-policy", "same-origin")
    h.set("strict-transport-security", "max-age=31536000")
  }
  return result
})

export const startInstance = createStart(() => ({
  requestMiddleware: [securityHeaders],
}))
