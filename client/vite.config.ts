import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'LOCALFORGE_')
  const apiPort = process.env.LOCALFORGE_API_PORT || env.LOCALFORGE_API_PORT || '4317'
  const proxy = {
    '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false },
  }
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      open: process.env.LOCALFORGE_OPEN === '1',
      proxy,
    },
    preview: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
    build: { target: 'es2022' },
  }
})
