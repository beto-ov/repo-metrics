import assert from 'node:assert/strict'
import test from 'node:test'
import { handleRequest } from '../sites/worker.js'

function mockAssetsEnv(overrides = {}) {
  return {
    ASSETS: {
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/metrics-summary.json') {
          return new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
      },
    },
    ...overrides,
  }
}

test('GET /api/refresh/status reports unconfigured when token is absent', async () => {
  const res = await handleRequest(new Request('https://engineering.onevisa.ai/api/refresh/status'), mockAssetsEnv())
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(await res.json(), { configured: false, active: false, run: null })
})

test('POST /api/refresh rejects cross-origin requests with 403', async () => {
  const req = new Request('https://engineering.onevisa.ai/api/refresh', {
    method: 'POST',
    headers: { Origin: 'https://evil.example' },
  })
  const res = await handleRequest(req, mockAssetsEnv({ GITHUB_REFRESH_TOKEN: 'tok' }))
  assert.equal(res.status, 403)
})

test('POST /api/refresh returns 503 when token is not configured', async () => {
  const req = new Request('https://engineering.onevisa.ai/api/refresh', {
    method: 'POST',
    headers: { Origin: 'https://engineering.onevisa.ai' },
  })
  const res = await handleRequest(req, mockAssetsEnv())
  assert.equal(res.status, 503)
  const body = await res.json()
  assert.equal(body.configured, false)
})

test('POST /api/refresh deduplicates when a run is already in progress', async () => {
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' })
    return new Response(
      JSON.stringify({
        workflow_runs: [
          {
            id: 42,
            status: 'in_progress',
            conclusion: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            html_url: 'https://github.com/beto-ov/repo-metrics/actions/runs/42',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const req = new Request('https://engineering.onevisa.ai/api/refresh', {
    method: 'POST',
    headers: { Origin: 'https://engineering.onevisa.ai' },
  })
  const res = await handleRequest(req, mockAssetsEnv({ GITHUB_REFRESH_TOKEN: 'tok' }), fakeFetch)
  assert.equal(res.status, 202)
  const body = await res.json()
  assert.equal(body.state, 'already_running')
  assert.equal(body.run.id, 42)
  assert.equal(calls.length, 1)
})

test('POST /api/refresh respects cooldown after a recent successful run', async () => {
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' })
    return new Response(
      JSON.stringify({
        workflow_runs: [
          {
            id: 77,
            status: 'completed',
            conclusion: 'success',
            created_at: new Date(Date.now() - 30_000).toISOString(),
            updated_at: new Date(Date.now() - 15_000).toISOString(),
            html_url: 'https://github.com/beto-ov/repo-metrics/actions/runs/77',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const req = new Request('https://engineering.onevisa.ai/api/refresh', {
    method: 'POST',
    headers: { Origin: 'https://engineering.onevisa.ai' },
  })
  const res = await handleRequest(req, mockAssetsEnv({ GITHUB_REFRESH_TOKEN: 'tok' }), fakeFetch)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.state, 'recently_refreshed')
  assert.ok(body.retry_after_seconds > 0)
  assert.equal(calls.length, 1)
})

test('POST /api/refresh dispatches workflow when idle and past cooldown', async () => {
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body })
    if (calls.length === 1) {
      return new Response(
        JSON.stringify({
          workflow_runs: [
            {
              id: 10,
              status: 'completed',
              conclusion: 'success',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:02:00Z',
              html_url: 'https://github.com/beto-ov/repo-metrics/actions/runs/10',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response(null, { status: 204 })
  }

  const req = new Request('https://engineering.onevisa.ai/api/refresh', {
    method: 'POST',
    headers: { Origin: 'https://engineering.onevisa.ai' },
  })
  const res = await handleRequest(req, mockAssetsEnv({ GITHUB_REFRESH_TOKEN: 'tok' }), fakeFetch)
  assert.equal(res.status, 202)
  const body = await res.json()
  assert.equal(body.state, 'dispatched')
  assert.equal(body.previous_run_id, 10)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].method, 'POST')
  assert.match(calls[1].url, /actions\/workflows\/refresh-cloudflare\.yml\/dispatches$/)
  assert.deepEqual(JSON.parse(calls[1].body), { ref: 'main' })
})

test('Static metrics requests still receive security and cache headers', async () => {
  const res = await handleRequest(
    new Request('https://engineering.onevisa.ai/metrics-summary.json?t=123'),
    mockAssetsEnv(),
  )
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('Cache-Control'), 'no-cache')
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY')
})
