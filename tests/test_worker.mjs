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

const SAMPLE_SUMMARY_META = {
  generated_at: '2026-12-01T12:00:00Z',
  people: [
    { id: 'beto', name: 'Beto', kind: 'human' },
    { id: 'enrico', name: 'Enrico', kind: 'human' },
    { id: 'alexis', name: 'Alexis', kind: 'human' },
    { id: 'automation', name: 'Automation', kind: 'automation' },
  ],
  repos: {
    'ov-cms': { display_name: 'CMS' },
    'ov-capture-backend': { display_name: 'Capture Backend' },
    'ov-control-center': { display_name: 'Control Center' },
  },
}

const SAMPLE_COMMIT_LOG = [
  {
    sha: 'aaaa111111111111111111111111111111111111',
    date: '2026-12-01',
    timestamp: '2026-12-01T10:00:00Z',
    repo: 'ov-cms',
    person: 'beto',
    subject: 'feat(studio): add Change Review Inbox tab',
    type: 'feature',
    merge: false,
    lines_added: 400,
    updated_lines: 50,
    lines_deleted: 10,
    changed_lines: 460,
    impact: { engineering: { changed_lines: 460 } },
  },
  {
    sha: 'aaaa222222222222222222222222222222222222',
    date: '2026-12-01',
    timestamp: '2026-12-01T10:05:00Z',
    repo: 'ov-cms',
    person: 'beto',
    subject: 'feat(studio): add Change Review Inbox tab',
    type: 'feature',
    merge: false,
    lines_added: 40,
    updated_lines: 0,
    lines_deleted: 0,
    changed_lines: 40,
    impact: { engineering: { changed_lines: 40 } },
  },
  {
    sha: 'bbbb111111111111111111111111111111111111',
    date: '2026-11-28',
    timestamp: '2026-11-28T09:00:00Z',
    repo: 'ov-capture-backend',
    person: 'enrico',
    subject: 'feat(billing): modular credits Polar catalog (OV-1836)',
    type: 'feature',
    merge: false,
    lines_added: 220,
    updated_lines: 30,
    lines_deleted: 15,
    changed_lines: 265,
    impact: { engineering: { changed_lines: 265 } },
  },
  {
    sha: 'bbbb222222222222222222222222222222222222',
    date: '2026-11-28',
    timestamp: '2026-11-28T09:30:00Z',
    repo: 'ov-control-center',
    person: 'enrico',
    subject: 'chore(ledger): record OV-1836 PRs',
    type: 'chore',
    merge: false,
    lines_added: 5,
    updated_lines: 0,
    lines_deleted: 0,
    changed_lines: 5,
    impact: { engineering: { changed_lines: 5 } },
  },
  {
    sha: 'cccc111111111111111111111111111111111111',
    date: '2026-11-29',
    timestamp: '2026-11-29T12:00:00Z',
    repo: 'ov-capture-backend',
    person: 'automation',
    subject: 'chore: automated sync',
    type: 'chore',
    merge: false,
    lines_added: 10,
    updated_lines: 0,
    lines_deleted: 0,
    changed_lines: 10,
    impact: { engineering: { changed_lines: 10 } },
  },
]

function mockSummaryAssetsEnv(overrides = {}) {
  return {
    ASSETS: {
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/metrics-summary.json') {
          return new Response(JSON.stringify(SAMPLE_SUMMARY_META), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (url.pathname === '/commit-log.json') {
          return new Response(JSON.stringify(SAMPLE_COMMIT_LOG), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
      },
    },
    ...overrides,
  }
}

test('GET /api/ai-summary/status reflects provider configuration', async () => {
  const unconfiguredRes = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary/status'),
    mockSummaryAssetsEnv(),
  )
  assert.equal(unconfiguredRes.status, 200)
  assert.deepEqual(await unconfiguredRes.json(), {
    configured: false,
    provider: null,
    model: null,
    has_fallback: false,
  })

  const openaiAndFallbackRes = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary/status'),
    mockSummaryAssetsEnv({
      OPENAI_API_KEY: 'sk-test',
      AI: { run: async () => ({ response: '{}' }) },
    }),
  )
  assert.deepEqual(await openaiAndFallbackRes.json(), {
    configured: true,
    provider: 'openai',
    model: 'gpt-6.1-terra',
    has_fallback: true,
  })
})

test('POST /api/ai-summary validates origin, config, and dates', async () => {
  const crossOrigin = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-11-25', to: '2026-12-01' }),
    }),
    mockSummaryAssetsEnv({ OPENAI_API_KEY: 'sk-test' }),
  )
  assert.equal(crossOrigin.status, 403)

  const unconfigured = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-11-25', to: '2026-12-01' }),
    }),
    mockSummaryAssetsEnv(),
  )
  assert.equal(unconfigured.status, 503)

  const badDates = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-12-05', to: '2026-12-01' }),
    }),
    mockSummaryAssetsEnv({ OPENAI_API_KEY: 'sk-test' }),
  )
  assert.equal(badDates.status, 400)
})

test('POST /api/ai-summary synthesizes topics via OpenAI, deduplicates commits, and grounds SHAs', async () => {
  let capturedOpenAIBody = null
  const fakeFetch = async (url, init) => {
    assert.match(String(url), /\/chat\/completions$/)
    capturedOpenAIBody = JSON.parse(init.body)
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                headline: 'Team shipped Template Studio review inbox and Polar modular credits.',
                topics: [
                  {
                    id: 'topic-1',
                    title: 'Template Studio Change Inbox',
                    summary: 'Added a change review inbox tab to CMS.',
                    category: 'feature',
                    contributors: [
                      { person: 'beto', role: 'Built the Change Review Inbox tab in CMS' },
                      { person: 'ghost-user', role: 'Should be stripped' },
                    ],
                    details: [
                      {
                        label: 'Added CMS Change Review Inbox tab',
                        person: 'beto',
                        repos: ['ov-cms'],
                        commit_ids: ['c1', 'c999'],
                      },
                    ],
                  },
                  {
                    id: 'topic-2',
                    title: 'Modular Credits Billing',
                    summary: 'Integrated modular credits with the Polar catalog.',
                    category: 'feature',
                    contributors: [{ person: 'enrico', role: 'Added Polar modular credit catalog support' }],
                    details: [
                      {
                        label: 'Connected modular credits to Polar catalog (OV-1836)',
                        person: 'enrico',
                        repos: ['ov-capture-backend'],
                        commit_ids: ['c2'],
                      },
                    ],
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const res = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-11-25', to: '2026-12-01', people: [], repos: [] }),
    }),
    mockSummaryAssetsEnv({ OPENAI_API_KEY: 'sk-test' }),
    fakeFetch,
  )

  assert.equal(res.status, 200)
  const payload = await res.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.provider, 'openai')
  assert.equal(payload.fallback_used, false)
  // Automation commit excluded by default; ledger commit filtered out of prompt noise
  assert.equal(payload.stats.total_commits, 4)
  assert.equal(payload.stats.filtered_noise, 1)
  assert.equal(payload.stats.unique_items, 2)
  assert.equal(payload.topics.length, 2)

  // Deduplicated subject for beto hydrates back BOTH underlying SHAs and strips hallucinated person/commit IDs
  const studioTopic = payload.topics.find(t => t.title === 'Template Studio Change Inbox')
  assert.ok(studioTopic)
  assert.equal(studioTopic.commit_count, 2)
  assert.equal(studioTopic.contributors.length, 1)
  assert.equal(studioTopic.contributors[0].person, 'beto')
  assert.deepEqual(
    studioTopic.commits.map(c => c.sha).sort(),
    ['aaaa111111111111111111111111111111111111', 'aaaa222222222222222222222222222222222222'],
  )

  // Contribution points are computed with 1 + sqrt(engineering changed_lines) across stats, people, topics, contributors, details, and commits
  const betoExpectedPts = Math.round(((1 + Math.sqrt(460)) + (1 + Math.sqrt(40))) * 10) / 10
  const enricoSignalExpectedPts = Math.round((1 + Math.sqrt(265)) * 10) / 10
  const enricoLedgerPts = 1 + Math.sqrt(5)
  const totalExpectedPts = Math.round(((1 + Math.sqrt(460)) + (1 + Math.sqrt(40)) + (1 + Math.sqrt(265)) + enricoLedgerPts) * 10) / 10
  assert.equal(studioTopic.points, betoExpectedPts)
  assert.equal(studioTopic.contributors[0].points, betoExpectedPts)
  assert.equal(studioTopic.details[0].points, betoExpectedPts)
  assert.equal(payload.stats.total_points, totalExpectedPts)
  assert.equal(payload.stats.signal_points, Math.round((betoExpectedPts + enricoSignalExpectedPts) * 10) / 10)
  const betoStat = payload.stats.people.find(p => p.id === 'beto')
  assert.equal(betoStat.total_points, betoExpectedPts)
  assert.equal(betoStat.signal_points, betoExpectedPts)
  assert.equal(payload.topics[0].title, 'Template Studio Change Inbox')
  assert.ok(studioTopic.commits.every(c => typeof c.points === 'number' && c.points > 0))
  assert.match(capturedOpenAIBody.messages[1].content, /\d+pt/)

  assert.equal(capturedOpenAIBody.model, 'gpt-6.1-terra')
  assert.equal(capturedOpenAIBody.max_completion_tokens, 5000)
  assert.equal(capturedOpenAIBody.reasoning_effort, 'low')
  assert.equal('temperature' in capturedOpenAIBody, false)
  assert.equal('max_tokens' in capturedOpenAIBody, false)
})

test('POST /api/ai-summary falls back to Cloudflare Workers AI when OpenAI fails', async () => {
  const failingOpenAI = async () => new Response('{"error":{"message":"rate limit"}}', { status: 429 })
  let workersAiCalled = false
  const fakeEnv = mockSummaryAssetsEnv({
    OPENAI_API_KEY: 'sk-test',
    AI: {
      async run(model) {
        workersAiCalled = true
        assert.match(model, /llama/)
        return {
          response: '```json\n{"headline":"Fallback digest.","topics":[{"id":"t1","title":"CMS Studio","summary":"Built inbox.","category":"feature","contributors":[{"person":"beto","role":"Shipped inbox"}],"details":[{"label":"Added inbox","person":"beto","repos":["ov-cms"],"commit_ids":["c1"]}]}]}\n```',
        }
      },
    },
  })

  const res = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-12-01', to: '2026-12-01', people: ['beto'] }),
    }),
    fakeEnv,
    failingOpenAI,
  )

  assert.equal(res.status, 200)
  assert.equal(workersAiCalled, true)
  const payload = await res.json()
  assert.equal(payload.provider, 'workers_ai')
  assert.equal(payload.fallback_used, true)
  assert.equal(payload.topics.length, 1)
  assert.equal(payload.topics[0].commit_count, 2)
})

test('POST /api/ai-summary skips LLM call when no commits match range', async () => {
  let called = false
  const res = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2025-01-01', to: '2025-01-07' }),
    }),
    mockSummaryAssetsEnv({ OPENAI_API_KEY: 'sk-test' }),
    async () => {
      called = true
      return new Response('{}', { status: 200 })
    },
  )

  assert.equal(res.status, 200)
  assert.equal(called, false)
  const payload = await res.json()
  assert.equal(payload.stats.total_commits, 0)
  assert.equal(payload.stats.total_points, 0)
  assert.deepEqual(payload.topics, [])
})

function mockR2Bucket(initialEntries = {}) {
  const store = new Map()
  let version = 1
  for (const [key, value] of Object.entries(initialEntries)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    store.set(key, {
      text,
      httpEtag: `"r2-etag-${version++}"`,
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    })
  }
  const calls = { get: 0, head: 0, put: 0 }
  return {
    store,
    calls,
    async head(key) {
      calls.head += 1
      const entry = store.get(key)
      if (!entry) return null
      return {
        key,
        size: Buffer.byteLength(entry.text),
        httpEtag: entry.httpEtag,
        httpMetadata: entry.httpMetadata,
      }
    },
    async get(key) {
      calls.get += 1
      const entry = store.get(key)
      if (!entry) return null
      return {
        key,
        size: Buffer.byteLength(entry.text),
        httpEtag: entry.httpEtag,
        httpMetadata: entry.httpMetadata,
        body: entry.text,
        async text() {
          return entry.text
        },
        async json() {
          return JSON.parse(entry.text)
        },
      }
    },
    async put(key, value, options = {}) {
      calls.put += 1
      const text = typeof value === 'string'
        ? value
        : value instanceof ArrayBuffer
          ? new TextDecoder().decode(value)
          : ArrayBuffer.isView(value)
            ? new TextDecoder().decode(value)
            : String(value)
      const httpEtag = `"r2-etag-${version++}"`
      store.set(key, {
        text,
        httpEtag,
        httpMetadata: options.httpMetadata ?? { contentType: 'application/json; charset=utf-8' },
        customMetadata: options.customMetadata ?? {},
      })
      return { key, httpEtag }
    },
  }
}

test('Static metrics endpoints serve fresh R2 objects first with ETag/304 and fallback to ASSETS', async () => {
  const bucket = mockR2Bucket({
    'metrics-summary.json': { generated_at: '2026-12-04T05:00:00Z', repo_count: 19 },
  })
  const env = mockAssetsEnv({ METRICS_BUCKET: bucket })

  const r2Res = await handleRequest(
    new Request('https://engineering.onevisa.ai/metrics-summary.json'),
    env,
  )
  assert.equal(r2Res.status, 200)
  assert.equal(r2Res.headers.get('X-Data-Source'), 'r2')
  assert.equal(r2Res.headers.get('Cache-Control'), 'no-cache')
  assert.equal(r2Res.headers.get('X-Frame-Options'), 'DENY')
  const etag = r2Res.headers.get('ETag')
  assert.ok(etag)
  assert.equal((await r2Res.json()).generated_at, '2026-12-04T05:00:00Z')

  // Conditional GET returns 304 using HEAD without re-streaming body
  const getsBefore = bucket.calls.get
  const notModified = await handleRequest(
    new Request('https://engineering.onevisa.ai/metrics-summary.json', {
      headers: { 'If-None-Match': etag },
    }),
    env,
  )
  assert.equal(notModified.status, 304)
  assert.equal(notModified.headers.get('ETag'), etag)
  assert.equal(bucket.calls.get, getsBefore)

  // Missing key in R2 falls back cleanly to static ASSETS
  const fallbackRes = await handleRequest(
    new Request('https://engineering.onevisa.ai/metrics.json'),
    env,
  )
  assert.equal(fallbackRes.status, 200)
  assert.equal(fallbackRes.headers.get('X-Data-Source'), null)
  assert.equal(fallbackRes.headers.get('Cache-Control'), 'no-cache')
})

test('POST /api/ai-summary persists digests in R2, supports cacheOnly lookups, and updates on force', async () => {
  const freshSummaryMeta = { ...SAMPLE_SUMMARY_META, generated_at: '2026-12-04T05:00:00Z' }
  const bucket = mockR2Bucket({
    'metrics-summary.json': freshSummaryMeta,
    'commit-log.json': SAMPLE_COMMIT_LOG,
  })
  const env = mockSummaryAssetsEnv({
    OPENAI_API_KEY: 'sk-test',
    METRICS_BUCKET: bucket,
  })

  // cacheOnly miss returns ok:true, hit:false without calling LLM
  let llmCalls = 0
  const fakeOpenAI = async () => {
    llmCalls += 1
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                headline: `Digest run #${llmCalls}`,
                topics: [
                  {
                    id: 'topic-1',
                    title: 'Template Studio Change Inbox',
                    summary: 'Added a change review inbox tab to CMS.',
                    category: 'feature',
                    contributors: [{ person: 'beto', role: 'Built inbox tab' }],
                    details: [
                      {
                        label: 'Added CMS Change Review Inbox tab',
                        person: 'beto',
                        repos: ['ov-cms'],
                        commit_ids: ['c1'],
                      },
                    ],
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const missRes = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-12-01', to: '2026-12-01', people: ['beto'], cacheOnly: true }),
    }),
    env,
    fakeOpenAI,
  )
  assert.equal(missRes.status, 200)
  assert.deepEqual(await missRes.json(), { ok: true, hit: false, cached: false })
  assert.equal(llmCalls, 0)

  // First generation invokes LLM once and persists to R2
  const genRes = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-12-01', to: '2026-12-01', people: ['beto'] }),
    }),
    env,
    fakeOpenAI,
  )
  assert.equal(genRes.status, 200)
  const genBody = await genRes.json()
  assert.equal(genBody.headline, 'Digest run #1')
  assert.equal(genBody.persisted, true)
  assert.equal(llmCalls, 1)
  assert.equal(bucket.calls.put, 1)

  // Subsequent cacheOnly lookup (e.g. after browser refresh) restores from R2 with zero LLM calls
  const hitRes = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-12-01', to: '2026-12-01', people: ['beto'], cacheOnly: true }),
    }),
    env,
    fakeOpenAI,
  )
  assert.equal(hitRes.status, 200)
  const hitBody = await hitRes.json()
  assert.equal(hitBody.ok, true)
  assert.equal(hitBody.hit, true)
  assert.equal(hitBody.cached, true)
  assert.equal(hitBody.persisted, true)
  assert.equal(hitBody.headline, 'Digest run #1')
  assert.equal(llmCalls, 1)

  // Regenerating with force:true overwrites the R2 entry
  const regenRes = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-12-01', to: '2026-12-01', people: ['beto'], force: true }),
    }),
    env,
    fakeOpenAI,
  )
  assert.equal(regenRes.status, 200)
  assert.equal((await regenRes.json()).headline, 'Digest run #2')
  assert.equal(llmCalls, 2)

  // Next cacheOnly read sees the regenerated digest
  const hitAfterRegen = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/ai-summary', {
      method: 'POST',
      headers: { Origin: 'https://engineering.onevisa.ai', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-12-01', to: '2026-12-01', people: ['beto'], cacheOnly: true }),
    }),
    env,
    fakeOpenAI,
  )
  assert.equal((await hitAfterRegen.json()).headline, 'Digest run #2')
  assert.equal(llmCalls, 2)
})

test('PUT /api/metrics/:name validates bearer token, filename, and writes JSON into R2', async () => {
  const bucket = mockR2Bucket()
  const env = mockAssetsEnv({
    METRICS_BUCKET: bucket,
    METRICS_PUBLISH_TOKEN: 'publish-secret-123',
  })

  const unauthorized = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/metrics/metrics-summary.json', {
      method: 'PUT',
      headers: { Authorization: 'Bearer wrong-token' },
      body: '{"generated_at":"2026-12-04T06:00:00Z"}',
    }),
    env,
  )
  assert.equal(unauthorized.status, 401)

  const badKey = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/metrics/index.html', {
      method: 'PUT',
      headers: { Authorization: 'Bearer publish-secret-123' },
      body: '{}',
    }),
    env,
  )
  assert.equal(badKey.status, 400)

  const okPut = await handleRequest(
    new Request('https://engineering.onevisa.ai/api/metrics/metrics-summary.json', {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer publish-secret-123',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ generated_at: '2026-12-04T06:00:00Z', repo_count: 19 }),
    }),
    env,
  )
  assert.equal(okPut.status, 200)
  const putJson = await okPut.json()
  assert.equal(putJson.ok, true)
  assert.equal(putJson.key, 'metrics-summary.json')
  assert.ok(putJson.etag)

  const fetched = await handleRequest(
    new Request('https://engineering.onevisa.ai/metrics-summary.json'),
    env,
  )
  assert.equal(fetched.status, 200)
  assert.equal(fetched.headers.get('X-Data-Source'), 'r2')
  assert.equal((await fetched.json()).generated_at, '2026-12-04T06:00:00Z')
})
