import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

const page = (path) => fileURLToPath(new URL(path, import.meta.url))

// The API normally runs on 3001. API_PORT lets a second copy of the app (a
// preview on another port, a test run) point at its own API instead.
const apiTarget = `http://localhost:${process.env.API_PORT || 3001}`

export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      '/replicate': {
        target: apiTarget,
        changeOrigin: true
      },
      '/openai': {
        target: apiTarget,
        changeOrigin: true
      },
      '/api': {
        target: apiTarget,
        changeOrigin: true
      },
      // Shared-design pages and their images (/s/<12-char id>) are rendered by
      // the server. A regex key, so it can't swallow /src/… module requests.
      '^/s/[A-Za-z0-9]{12}(/|$)': {
        target: apiTarget,
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: 'dist',
    // The app, plus the two policy pages served at /privacy/ and /terms/.
    rollupOptions: {
      input: {
        main: page('./index.html'),
        privacy: page('./privacy/index.html'),
        terms: page('./terms/index.html')
      }
    },
    commonjsOptions: {
      include: [/node_modules/]
    }
  }
}) 