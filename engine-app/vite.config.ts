import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { resolve } from 'node:path'

/**
 * Two build targets:
 *  - the editor SPA (default, `vite build`)
 *  - the standalone game player used by exported builds (`vite build --mode player`)
 *
 * The player build is intentionally separate so an export only ships the
 * runtime, never the editor.
 */
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
    headers: {
      // Enables SharedArrayBuffer where the browser allows it (worker perf).
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
    // The prebuilt standalone player lives in `public/player-dist`, which Vite
    // serves statically. (It used to be proxied back through this same server for
    // 2.5 MB per export, which also broke whenever the dev server restarted.)
    //
    // The AI orchestrator runs as its own local process (`npm run ai:server`,
    // port 8790) because it holds the provider API keys. The browser only ever
    // calls same-origin `/api/ai/*`, which is proxied here.
    proxy: {
      // Share docs and the `/edit/<id>` instructions page live on the AI server
      // (it owns the token check and the JSON store). Same-origin from the
      // browser's point of view, so a copied edit link works on this host.
      // The NEXO Local Bridge (Blender). Same-origin from the browser's point of
      // view, so the session token never crosses a CORS boundary — and when the
      // bridge is not running the panel gets a clean connection error instead of
      // a CORS mystery. The bridge itself still binds to loopback only.
      '/api/bridge': {
        target: `http://127.0.0.1:${process.env.NEXO_BRIDGE_PORT ?? '8787'}`,
        changeOrigin: true,
        // Command calls can run for minutes (a real EEVEE render); do not cut the
        // proxied request off early.
        timeout: 900_000,
        proxyTimeout: 900_000,
      },
      '/api/share': {
        target: `http://127.0.0.1:${process.env.NEXO_AI_PORT ?? '8790'}`,
        changeOrigin: true,
      },
      '/edit': {
        target: `http://127.0.0.1:${process.env.NEXO_AI_PORT ?? '8790'}`,
        changeOrigin: true,
      },
      '/api/ai': {
        target: `http://127.0.0.1:${process.env.NEXO_AI_PORT ?? '8790'}`,
        changeOrigin: true,
        // Planning + codegen can take 20-60 s on the free tiers.
        timeout: 240_000,
        proxyTimeout: 240_000,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true,
    proxy: {
      '/api/share': { target: `http://127.0.0.1:${process.env.NEXO_AI_PORT ?? '8790'}`, changeOrigin: true },
      '/edit': { target: `http://127.0.0.1:${process.env.NEXO_AI_PORT ?? '8790'}`, changeOrigin: true },
      '/api/ai': { target: `http://127.0.0.1:${process.env.NEXO_AI_PORT ?? '8790'}`, changeOrigin: true },
    },
  },
  build:
    mode === 'player'
      ? {
          outDir: 'dist-player',
          emptyOutDir: true,
          sourcemap: false,
          assetsInlineLimit: 4096,
          rollupOptions: {
            input: resolve(import.meta.dirname, 'player/index.html'),
            output: {
              entryFileNames: 'player.js',
              chunkFileNames: 'player-[name].js',
              assetFileNames: 'player.[ext]',
              inlineDynamicImports: true,
            },
          },
        }
      : {
          outDir: 'dist',
          sourcemap: false,
          chunkSizeWarningLimit: 2400,
          rollupOptions: {
            output: {
              // Single vendor chunk keeps Babylon's circular internal imports safe.
              manualChunks(id: string) {
                if (id.includes('node_modules/@babylonjs')) return 'babylon';
                if (id.includes('node_modules')) return 'vendor';
                return undefined;
              },
            },
          },
        },
}))
