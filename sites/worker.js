const SECURITY_HEADERS = {
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
}

const METRICS_JSON_PATHS = new Set(['/metrics.json', '/metrics-summary.json', '/commit-log.json'])
const ACTIVE_RUN_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested'])
const DEFAULT_REPO = 'beto-ov/repo-metrics'
const DEFAULT_WORKFLOW = 'refresh-cloudflare.yml'
const DEFAULT_REF = 'main'
const DEFAULT_COOLDOWN_SECONDS = 120

function withHeaders(response, pathname) {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value)
  if (METRICS_JSON_PATHS.has(pathname)) headers.set('Cache-Control', 'no-cache')
  else if (pathname.startsWith('/assets/')) headers.set('Cache-Control', 'public, max-age=31536000, immutable')
  else headers.set('Cache-Control', 'no-cache')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders,
  })
  return new Response(JSON.stringify(body), { status, headers })
}

function getRefreshConfig(env) {
  const token = String(env?.GITHUB_REFRESH_TOKEN ?? '').trim()
  const repo = String(env?.GITHUB_REFRESH_REPO ?? DEFAULT_REPO).trim() || DEFAULT_REPO
  const workflow = String(env?.GITHUB_REFRESH_WORKFLOW ?? DEFAULT_WORKFLOW).trim() || DEFAULT_WORKFLOW
  const ref = String(env?.GITHUB_REFRESH_REF ?? DEFAULT_REF).trim() || DEFAULT_REF
  const parsedCooldown = Number.parseInt(String(env?.REFRESH_COOLDOWN_SECONDS ?? DEFAULT_COOLDOWN_SECONDS), 10)
  const cooldownSeconds = Number.isFinite(parsedCooldown) && parsedCooldown >= 0 ? parsedCooldown : DEFAULT_COOLDOWN_SECONDS
  return { token, repo, workflow, ref, cooldownSeconds }
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'onevisa-engineering-pulse',
  }
}

function summarizeRun(run) {
  if (!run) return null
  return {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion ?? null,
    created_at: run.created_at,
    updated_at: run.updated_at,
    html_url: run.html_url,
  }
}

async function fetchLatestRun(config, fetchImpl = fetch) {
  const url = `https://api.github.com/repos/${config.repo}/actions/workflows/${encodeURIComponent(config.workflow)}/runs?per_page=1`
  const response = await fetchImpl(url, { headers: githubHeaders(config.token) })
  if (!response.ok) {
    return { error: `GitHub status check failed (HTTP ${response.status})`, status: response.status, run: null }
  }
  const payload = await response.json()
  const latest = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs[0] ?? null : null
  return { error: null, status: 200, run: latest }
}

function isSameOriginRequest(request, url) {
  const origin = request.headers.get('Origin')
  if (origin) return origin === url.origin
  const referer = request.headers.get('Referer')
  if (referer) {
    try {
      return new URL(referer).origin === url.origin
    } catch {
      return false
    }
  }
  return true
}

async function handleRefreshStatus(request, env, fetchImpl = fetch) {
  if (request.method !== 'GET') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'GET' })
  }
  const config = getRefreshConfig(env)
  if (!config.token) {
    return jsonResponse({ configured: false, active: false, run: null })
  }
  try {
    const latest = await fetchLatestRun(config, fetchImpl)
    if (latest.error) {
      return jsonResponse({ configured: true, active: false, run: null, error: latest.error }, 502)
    }
    const run = summarizeRun(latest.run)
    return jsonResponse({
      configured: true,
      active: Boolean(run && ACTIVE_RUN_STATUSES.has(run.status)),
      run,
    })
  } catch {
    return jsonResponse({ configured: true, active: false, run: null, error: 'Failed to reach GitHub Actions.' }, 502)
  }
}

async function handleRefreshTrigger(request, url, env, fetchImpl = fetch) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'POST' })
  }
  if (!isSameOriginRequest(request, url)) {
    return jsonResponse({ ok: false, error: 'Cross-origin refresh requests are not allowed.' }, 403)
  }

  const config = getRefreshConfig(env)
  if (!config.token) {
    return jsonResponse({
      ok: false,
      configured: false,
      error: 'Refresh trigger is not configured on this worker.',
    }, 503)
  }

  try {
    const latest = await fetchLatestRun(config, fetchImpl)
    if (latest.error) {
      return jsonResponse({ ok: false, configured: true, error: latest.error }, 502)
    }

    const latestRun = summarizeRun(latest.run)
    if (latestRun && ACTIVE_RUN_STATUSES.has(latestRun.status)) {
      return jsonResponse({
        ok: true,
        configured: true,
        state: 'already_running',
        run: latestRun,
      }, 202)
    }

    if (latestRun && latestRun.conclusion === 'success' && config.cooldownSeconds > 0) {
      const finishedAt = Date.parse(latestRun.updated_at || latestRun.created_at)
      if (Number.isFinite(finishedAt)) {
        const elapsedSeconds = Math.floor((Date.now() - finishedAt) / 1000)
        if (elapsedSeconds >= 0 && elapsedSeconds < config.cooldownSeconds) {
          return jsonResponse({
            ok: true,
            configured: true,
            state: 'recently_refreshed',
            retry_after_seconds: config.cooldownSeconds - elapsedSeconds,
            run: latestRun,
          }, 200)
        }
      }
    }

    const dispatchUrl = `https://api.github.com/repos/${config.repo}/actions/workflows/${encodeURIComponent(config.workflow)}/dispatches`
    const dispatchResponse = await fetchImpl(dispatchUrl, {
      method: 'POST',
      headers: {
        ...githubHeaders(config.token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: config.ref }),
    })

    if (!dispatchResponse.ok) {
      return jsonResponse({
        ok: false,
        configured: true,
        error: `GitHub workflow dispatch failed (HTTP ${dispatchResponse.status}).`,
      }, 502)
    }

    return jsonResponse({
      ok: true,
      configured: true,
      state: 'dispatched',
      dispatched_at: new Date().toISOString(),
      previous_run_id: latestRun?.id ?? null,
    }, 202)
  } catch {
    return jsonResponse({ ok: false, configured: true, error: 'Failed to trigger refresh workflow.' }, 502)
  }
}

export async function handleRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url)
  if (url.pathname === '/api/refresh/status') {
    return handleRefreshStatus(request, env, fetchImpl)
  }
  if (url.pathname === '/api/refresh') {
    return handleRefreshTrigger(request, url, env, fetchImpl)
  }

  const pathname = url.pathname === '/' ? '/index.html' : url.pathname
  const assetUrl = new URL(pathname, request.url)
  let response = await env.ASSETS.fetch(new Request(assetUrl, request))

  if (response.status === 404 && request.method === 'GET' && request.headers.get('accept')?.includes('text/html')) {
    response = await env.ASSETS.fetch(new Request(new URL('/index.html', request.url), request))
    return withHeaders(response, '/index.html')
  }

  return withHeaders(response, pathname)
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env)
  },
}
