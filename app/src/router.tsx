import { createRouter as createTanStackRouter } from '@tanstack/react-router'
import { bearTranslation } from '#/lib/translated'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  if (typeof window !== 'undefined') bearTranslation()
  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    defaultOnCatch: (error) => void window.umami?.captureException?.(error),
  })

  return router
}

declare global {
  interface Window {
    umami?: { captureException?: (error: unknown) => void }
  }
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
