import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  server: {
    // En dev : ALERTMANAGER_URL=http://localhost:9093 npm run dev
    proxy: process.env.ALERTMANAGER_URL
      ? {
          '/alertmanager': {
            target: process.env.ALERTMANAGER_URL,
            changeOrigin: true,
            rewrite: (path) => path.replace(/^\/alertmanager/, ''),
          },
        }
      : undefined,
  },
})
