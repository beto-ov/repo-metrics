import { useCallback, useEffect, useRef, useState } from 'react'
import type { MetricsData } from '../types/metrics'

export type RefreshPhase =
  | 'idle'
  | 'dispatching'
  | 'queued'
  | 'building'
  | 'reloading'
  | 'updated'
  | 'up_to_date'
  | 'error'

interface WorkflowRunSummary {
  id: number
  status: string
  conclusion: string | null
  created_at: string
  updated_at: string
  html_url: string
}

interface RefreshTriggerResponse {
  ok: boolean
  configured?: boolean
  state?: 'dispatched' | 'already_running' | 'recently_refreshed'
  retry_after_seconds?: number
  previous_run_id?: number | null
  run?: WorkflowRunSummary | null
  error?: string
}

interface RefreshStatusResponse {
  configured: boolean
  active: boolean
  run: WorkflowRunSummary | null
  error?: string
}

export interface UseDataRefreshResult {
  phase: RefreshPhase
  isRefreshing: boolean
  statusLabel: string | null
  detailMessage: string | null
  runUrl: string | null
  triggerRefresh: () => Promise<void>
}

const POLL_INTERVAL_MS = 5_000
const MAX_POLL_ATTEMPTS = 120 // up to 10 minutes
const RELOAD_RETRY_MS = 3_000
const MAX_RELOAD_ATTEMPTS = 6
const TRANSIENT_STATUS_MS = 4_500
const NEW_RUN_WAIT_MS = 35_000

const ACTIVE_PHASE_SET = new Set<RefreshPhase>(['dispatching', 'queued', 'building', 'reloading'])

const STATUS_LABELS: Record<RefreshPhase, string | null> = {
  idle: null,
  dispatching: 'Starting…',
  queued: 'Queued…',
  building: 'Rebuilding…',
  reloading: 'Reloading…',
  updated: 'Updated',
  up_to_date: 'Up to date',
  error: 'Refresh failed',
}

function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve(false)
      return
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    function onAbort() {
      window.clearTimeout(timer)
      resolve(false)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function useDataRefresh(
  currentGeneratedAt: string,
  reload: () => Promise<MetricsData | null>,
): UseDataRefreshResult {
  const [phase, setPhase] = useState<RefreshPhase>('idle')
  const [detailMessage, setDetailMessage] = useState<string | null>(null)
  const [runUrl, setRunUrl] = useState<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const resetTimerRef = useRef<number | null>(null)

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
  }, [])

  const scheduleIdleReset = useCallback(() => {
    clearResetTimer()
    resetTimerRef.current = window.setTimeout(() => {
      setPhase('idle')
      setDetailMessage(null)
      setRunUrl(null)
      resetTimerRef.current = null
    }, TRANSIENT_STATUS_MS)
  }, [clearResetTimer])

  useEffect(() => {
    return () => {
      controllerRef.current?.abort()
      clearResetTimer()
    }
  }, [clearResetTimer])

  const reloadUntilFresh = useCallback(
    async (previousGeneratedAt: string, signal: AbortSignal): Promise<'updated' | 'unchanged'> => {
      for (let attempt = 0; attempt < MAX_RELOAD_ATTEMPTS; attempt++) {
        if (signal.aborted) return 'unchanged'
        const fresh = await reload()
        if (fresh && fresh.generated_at !== previousGeneratedAt) {
          return 'updated'
        }
        if (attempt < MAX_RELOAD_ATTEMPTS - 1) {
          const ok = await sleep(RELOAD_RETRY_MS, signal)
          if (!ok) return 'unchanged'
        }
      }
      return 'unchanged'
    },
    [reload],
  )

  const triggerRefresh = useCallback(async () => {
    if (ACTIVE_PHASE_SET.has(phase)) return

    clearResetTimer()
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const { signal } = controller

    const previousGeneratedAt = currentGeneratedAt
    setPhase('dispatching')
    setDetailMessage('Triggering data refresh…')
    setRunUrl(null)

    try {
      const response = await fetch('/api/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
      })

      // Local Vite dev, GitHub Pages, or Worker without GITHUB_REFRESH_TOKEN:
      // gracefully fall back to cache-busted JSON reload.
      if (response.status === 404 || response.status === 405 || response.status === 503) {
        setPhase('reloading')
        const fresh = await reload()
        if (signal.aborted) return
        if (fresh && fresh.generated_at !== previousGeneratedAt) {
          setPhase('updated')
          setDetailMessage('Loaded the latest published snapshot.')
        } else {
          setPhase('up_to_date')
          setDetailMessage(
            response.status === 503
              ? 'Worker refresh trigger is not configured yet; reloaded the latest published snapshot.'
              : 'Reloaded the latest published snapshot.',
          )
        }
        scheduleIdleReset()
        return
      }

      const payload = (await response.json().catch(() => null)) as RefreshTriggerResponse | null
      if (!response.ok || !payload?.ok) {
        setPhase('error')
        setDetailMessage(payload?.error || `Refresh request failed (HTTP ${response.status}).`)
        return
      }

      if (payload.state === 'recently_refreshed') {
        setPhase('reloading')
        if (payload.run?.html_url) setRunUrl(payload.run.html_url)
        const fresh = await reload()
        if (signal.aborted) return
        if (fresh && fresh.generated_at !== previousGeneratedAt) {
          setPhase('updated')
          setDetailMessage('Loaded freshly published metrics.')
        } else {
          setPhase('up_to_date')
          const wait = payload.retry_after_seconds
          setDetailMessage(
            wait ? `Data was just refreshed. Next rebuild available in ~${wait}s.` : 'Data is already up to date.',
          )
        }
        scheduleIdleReset()
        return
      }

      let trackedRunId: number | null = payload.run?.id ?? null
      const previousRunId: number | null = payload.previous_run_id ?? null
      if (payload.run?.html_url) setRunUrl(payload.run.html_url)
      setPhase(payload.run?.status === 'in_progress' ? 'building' : 'queued')
      setDetailMessage(
        payload.state === 'already_running'
          ? 'A refresh workflow is already running. Waiting for deployment…'
          : 'Rebuild dispatched via GitHub Actions. Waiting for deployment…',
      )

      const startedAt = Date.now()

      for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
        const waited = await sleep(POLL_INTERVAL_MS, signal)
        if (!waited) return

        const statusResponse = await fetch('/api/refresh/status', {
          cache: 'no-store',
          signal,
        })
        if (!statusResponse.ok) continue

        const statusPayload = (await statusResponse.json().catch(() => null)) as RefreshStatusResponse | null
        const run = statusPayload?.run ?? null
        if (!run) continue

        // Wait until GitHub registers the newly dispatched run instead of reading the old completed run.
        if (trackedRunId === null) {
          if (previousRunId !== null && run.id === previousRunId) {
            if (Date.now() - startedAt < NEW_RUN_WAIT_MS) continue
          } else {
            trackedRunId = run.id
          }
        }

        if (run.html_url) setRunUrl(run.html_url)

        if (run.status === 'in_progress') {
          setPhase('building')
          setDetailMessage('Collecting commits across OneVisa repositories and deploying…')
          continue
        }

        if (run.status !== 'completed') {
          setPhase('queued')
          setDetailMessage('Refresh workflow is queued in GitHub Actions…')
          continue
        }

        if (run.conclusion === 'success') {
          setPhase('reloading')
          setDetailMessage('Deployment complete. Loading fresh metrics…')
          const result = await reloadUntilFresh(previousGeneratedAt, signal)
          if (signal.aborted) return
          setPhase(result === 'updated' ? 'updated' : 'up_to_date')
          setDetailMessage(
            result === 'updated'
              ? 'Dashboard refreshed with newly deployed metrics.'
              : 'Workflow finished and data was reloaded.',
          )
          scheduleIdleReset()
          return
        }

        setPhase('error')
        setDetailMessage(`Refresh workflow ended with status: ${run.conclusion ?? 'failed'}.`)
        return
      }

      setPhase('error')
      setDetailMessage('Timed out waiting for the refresh workflow to finish.')
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      setPhase('error')
      setDetailMessage((err as Error).message || 'Could not refresh engineering data.')
    }
  }, [clearResetTimer, currentGeneratedAt, phase, reload, reloadUntilFresh, scheduleIdleReset])

  return {
    phase,
    isRefreshing: ACTIVE_PHASE_SET.has(phase),
    statusLabel: STATUS_LABELS[phase],
    detailMessage,
    runUrl,
    triggerRefresh,
  }
}
