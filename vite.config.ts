import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const BUILD_VERSION = process.env.VITE_BUILD_VERSION || new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)

function emitVersionJson(): Plugin {
  return {
    name: 'emit-version-json',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version: BUILD_VERSION }, null, 2) + '\n',
      })
    },
  }
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/launcher/',
  define: {
    __APP_VERSION__: JSON.stringify(BUILD_VERSION),
  },
  plugins: [react(), tailwindcss(), emitVersionJson()],
  server: {
    allowedHosts: ['hd2lab.duckdns.org'],
  },
  preview: {
    allowedHosts: ['hd2lab.duckdns.org'],
  },
})
