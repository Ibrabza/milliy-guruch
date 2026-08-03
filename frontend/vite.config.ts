import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // The '' prefix loads every variable, not only the VITE_-prefixed ones: the
  // proxy target configures the dev server and never reaches the browser.
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.VITE_API_PROXY_TARGET ?? 'http://localhost:3000'

  return {
    plugins: [react()],
    server: {
      /**
       * Forwards /api to the Express server so the browser only ever talks to
       * one origin. That keeps the session cookie first-party: no CORS
       * preflight, and no third-party-cookie blocking to work around.
       *
       * In production, serve the built assets behind the same host as the API
       * and the relative VITE_API_BASE_URL keeps working unchanged.
       */
      proxy: {
        '/api': {
          target,
          changeOrigin: true,
        },
      },
    },
  }
})
