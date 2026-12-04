import { HeadContent, Scripts, createRootRoute } from "@tanstack/react-router"
import { Atmosphere } from "@/components/site/Atmosphere"
import { NotFound } from "@/components/site/NotFound"
import { SITE } from "@/lib/site"

import appCss from "../styles.css?url"

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "GHOST · Counter-Strike 2 match reader" },
      { name: "description", content: SITE.description },
      { name: "theme-color", content: "#06191f" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "GHOST" },
      { property: "og:locale", content: "en_US" },
      { property: "og:url", content: SITE.url },
      { property: "og:image", content: SITE.ogImage },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:alt", content: SITE.ogImageAlt },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: SITE.ogImage },
      { name: "twitter:image:alt", content: SITE.ogImageAlt },
      { name: "twitter:creator", content: SITE.twitterCreator },
    ],
    links: [
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "icon", href: "/icon-512.png", type: "image/png", sizes: "512x512" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
      { rel: "preload", href: "/fonts/serif.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous" },
      { rel: "preload", href: "/fonts/sans.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  shellComponent: RootDocument,
  notFoundComponent: NotFound,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <Atmosphere />
        {children}
        <Scripts />
      </body>
    </html>
  )
}
