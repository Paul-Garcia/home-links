import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  server: {
    // En dev : ALERTMANAGER_URL=http://localhost:9093 PROMETHEUS_URL=http://localhost:9090 VIEVIA_API_URL=http://localhost:4100 VIEVIA_ADMIN_TOKEN=…
    //   ODDS_API_URL=http://localhost:3081 ODDS_ADMIN_TOKEN=… UMAMI_URL=http://localhost:3000 UMAMI_TOKEN=… npm run dev
    proxy: {
      ...(process.env.ALERTMANAGER_URL && {
        '/alertmanager': {
          target: process.env.ALERTMANAGER_URL,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/alertmanager/, ''),
        },
      }),
      ...(process.env.PROMETHEUS_URL && {
        '/prometheus': {
          target: process.env.PROMETHEUS_URL,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/prometheus/, ''),
        },
      }),
      ...(process.env.VIEVIA_API_URL && {
        '/vievia': {
          target: process.env.VIEVIA_API_URL,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/vievia/, ''),
          headers: { Authorization: `Bearer ${process.env.VIEVIA_ADMIN_TOKEN ?? ''}` },
        },
      }),
      ...(process.env.ODDS_API_URL && {
        '/odds/api/v1/feedback': {
          target: process.env.ODDS_API_URL,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/odds/, ''),
          headers: { Authorization: `Bearer ${process.env.ODDS_ADMIN_TOKEN ?? ''}` },
        },
      }),
      ...(process.env.UMAMI_URL && {
        '/umami/api/websites': {
          target: process.env.UMAMI_URL,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/umami/, ''),
          headers: { Authorization: `Bearer ${process.env.UMAMI_TOKEN ?? ''}` },
        },
      }),
    },
  },
})
