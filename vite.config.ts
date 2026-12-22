import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { isRelayTarget, relay } from './shared/relay-hosts.js'

// The app page holds API keys, so production builds only run bundled scripts.
// AI-generated code runs in preview.html, a separate sandboxed page.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob: https: http://localhost:* http://127.0.0.1:*",
  "frame-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const csp: Plugin = {
  name: 'asaf-csp',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
}

// Same relay as api/proxy.js, for `npm run dev` and `npm run preview`.
const relayPlugin: Plugin = (() => {
  const middleware = async (req: any, res: any, next: any) => {
    if (!req.url?.startsWith('/api/proxy')) return next()
    const target = new URL(req.url, 'http://localhost').searchParams.get('url') ?? ''
    if (req.headers['x-asaf-relay'] !== '1' || !isRelayTarget(target)) {
      res.statusCode = 403
      return res.end('Forbidden')
    }
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c)
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
    const out = await relay(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers, body: hasBody ? Buffer.concat(chunks) : undefined, signal: abort.signal }), target)
    res.statusCode = out.status
    out.headers.forEach((v, k) => res.setHeader(k, v))
    try {
      if (out.body) for await (const c of out.body as any) res.write(c)
    } catch {
      /* client went away */
    }
    res.end()
  }
  return {
    name: 'asaf-relay',
    configureServer: (s) => void s.middlewares.use(middleware),
    configurePreviewServer: (s) => void s.middlewares.use(middleware),
  }
})()

export default defineConfig({
  // GitHub Pages serves the browser version from a folder.
  base: process.env.ASAF_BASE || '/',
  plugins: [
    react(),
    csp,
    relayPlugin,
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      manifest: {
        name: 'Asaf',
        short_name: 'Asaf',
        description: 'Every AI in one place, with your own API keys.',
        theme_color: '#171615',
        background_color: '#171615',
        display: 'standalone',
        start_url: '.',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // The AAC encoder is only for the few browsers without one.
        globIgnores: ['aac-worker.js'],
        // The engine for offline models is large, so it is kept only once someone downloads a model.
        runtimeCaching: [{ urlPattern: /\/assets\/wllama[^/]*\.wasm$/, handler: 'CacheFirst', options: { cacheName: 'offline-engine', expiration: { maxEntries: 2 } } }],
        maximumFileSizeToCacheInBytes: 4_000_000,
        navigateFallbackDenylist: [/\/preview\.html/, /\/signed-in\.html/, /\/api\//],
      },
    }),
  ],
  resolve: { alias: { 'node:zlib': fileURLToPath(new URL('src/lib/zlib.ts', import.meta.url)) } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
})
