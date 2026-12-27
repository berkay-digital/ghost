import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

// The page asks for its data files with this fingerprint, so a new version of the site does not read a
// copy that a browser or CDN kept from the version before.
const hash = createHash('sha256')
for (const dir of ['samples', 'maps', 'models'].map((name) => `${import.meta.dirname}/public/${name}`)) {
  for (const file of readdirSync(dir).sort()) hash.update(file).update(readFileSync(`${dir}/${file}`))
}
const dataVersion = hash.digest('hex').slice(0, 10)

const cacheData = { headers: { 'cache-control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400' } }

const config = defineConfig({
  define: { 'import.meta.env.DATA_VERSION': JSON.stringify(dataVersion) },
  resolve: { tsconfigPaths: true },
  plugins: [
    nitro({
      rollupConfig: { external: [/^@sentry\//] },
      plugins: ['./src/server/cleanup.ts', './src/server/shutdown.ts'],
      // Match files are 5 to 7 MB of JSON; compressed once here, they are sent as about 0.9 MB.
      // Brotli would save another quarter, but takes minutes of build time instead of seconds.
      compressPublicAssets: { gzip: true },
      // Public files only. /api/jobs/* holds uploaded matches and must never be cached.
      routeRules: { '/samples/**': cacheData, '/maps/**': cacheData, '/models/**': cacheData },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config
