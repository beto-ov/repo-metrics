import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function localWorkerApiPlugin(): Plugin {
  return {
    name: 'local-worker-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith('/api/ai-summary')) {
          next()
          return
        }

        try {
          const workerUrl = pathToFileURL(path.resolve(__dirname, '../sites/worker.js')).href
          const workerModule = (await import(/* @vite-ignore */ workerUrl)) as {
            handleRequest: (request: Request, env: Record<string, unknown>) => Promise<Response>
          }

          const chunks: Buffer[] = []
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          }
          const rawBody = chunks.length > 0 ? Buffer.concat(chunks) : undefined

          const origin = `http://${req.headers.host ?? 'localhost:5173'}`
          const headers = new Headers()
          for (const [key, value] of Object.entries(req.headers)) {
            if (typeof value === 'string') headers.set(key, value)
            else if (Array.isArray(value)) headers.set(key, value.join(', '))
          }

          const request = new Request(new URL(req.url, origin), {
            method: req.method ?? 'GET',
            headers,
            body: req.method === 'GET' || req.method === 'HEAD' ? undefined : rawBody,
          })

          const publicDir = path.resolve(__dirname, 'public')
          const env = {
            OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? '',
            OPENAI_SUMMARY_MODEL: process.env.OPENAI_SUMMARY_MODEL ?? 'gpt-6.1-terra',
            OPENAI_BASE_URL: process.env.OPENAI_BASE_URL ?? '',
            ASSETS: {
              async fetch(assetRequest: Request) {
                const assetUrl = new URL(assetRequest.url)
                const safePath = path.normalize(assetUrl.pathname).replace(/^(\.\.[/\\])+/, '')
                const fullPath = path.join(publicDir, safePath)
                try {
                  const data = await fs.readFile(fullPath)
                  const contentType = fullPath.endsWith('.json')
                    ? 'application/json; charset=utf-8'
                    : 'application/octet-stream'
                  return new Response(data, { status: 200, headers: { 'Content-Type': contentType } })
                } catch {
                  return new Response('Not found', { status: 404 })
                }
              },
            },
          }

          const response = await workerModule.handleRequest(request, env)
          res.statusCode = response.status
          response.headers.forEach((value, key) => res.setHeader(key, value))
          const buffer = Buffer.from(await response.arrayBuffer())
          res.end(buffer)
        } catch (err) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Local API error' }))
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localWorkerApiPlugin()],
  base: process.env.VITE_BASE_PATH ?? '/repo-metrics/',
  build: {
    outDir: '../site',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('recharts') || id.includes('d3-')) return 'charts'
          if (id.includes('react')) return 'react'
        },
      },
    },
  },
})
