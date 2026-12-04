// Site-wide links and copy used in more than one place.
export const SITE = {
  name: "GHOST",
  url: "https://ghost.berkay.digital",
  ogImage: "https://ghost.berkay.digital/og.png",
  ogImageAlt: "GHOST Counter-Strike 2 match reader showing Mirage as glowing line art with CT and T player wisps and 1 to 3 second ghost paths.",
  twitterCreator: "@berkay_digital",
  description: "GHOST replays a Counter-Strike 2 match on a top-down map and calls what happens next: the round winner, the bomb site, the next death and the next grenade.",
  /** Set to the repository URL once the source is public; GitHub links stay hidden until then. */
  github: null as string | null,
  dataset: "https://huggingface.co/datasets/ArnieRamesh/CounterStrike-Dataset",
  datasetPage: "https://arnieramesh.com/counterstrike/",
  datasetName: "CounterStrike-1K",
  datasetLicense: "CC BY-NC 4.0",
  datasetLicenseUrl: "https://creativecommons.org/licenses/by-nc/4.0/",
} as const

export const NAV = [
  { to: "/matches", label: "Matches" },
  { to: "/how-it-works", label: "How it works" },
  { to: "/model", label: "Model" },
] as const

/** Page <title>, canonical link, Open Graph, and Twitter Card metadata for a route. */
export function seo(title: string | null, description: string = SITE.description, path?: string) {
  const full = title ? `${title} · GHOST` : "GHOST · Counter-Strike 2 match reader"
  const canonical = path ? `${SITE.url}${path}` : undefined
  return {
    meta: [
      { title: full },
      { name: "description", content: description },
      { property: "og:title", content: full },
      { property: "og:description", content: description },
      ...(canonical ? [{ property: "og:url", content: canonical }] : []),
      { property: "og:image", content: SITE.ogImage },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:alt", content: SITE.ogImageAlt },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: full },
      { name: "twitter:description", content: description },
      { name: "twitter:image", content: SITE.ogImage },
      { name: "twitter:image:alt", content: SITE.ogImageAlt },
      { name: "twitter:creator", content: SITE.twitterCreator },
    ],
    ...(canonical ? { links: [{ rel: "canonical", href: canonical }] } : {}),
  }
}
