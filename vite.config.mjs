import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const assets = new Map([
  ['build/engine/doom.mjs', 'text/javascript'],
  ['build/engine/doom.wasm', 'application/wasm'],
  ['wad/doom1.wad', 'application/octet-stream'],
])

export default defineConfig({
  root: 'web',
  publicDir: false,
  server: { fs: { allow: [resolve('web')] } },
  build: { outDir: '../dist', emptyOutDir: true },
  plugins: [{
    name: 'local-game-files',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url.slice(1).split('?')[0]
        if (!assets.has(path)) return next()
        try {
          res.setHeader('Content-Type', assets.get(path))
          res.end(readFileSync(path))
        } catch {
          res.writeHead(404).end()
        }
      })
    },
    generateBundle() {
      for (const fileName of assets.keys()) {
        if (fileName.startsWith('build/')) {
          this.emitFile({ type: 'asset', fileName, source: readFileSync(fileName) })
        }
      }
    },
  }],
})
