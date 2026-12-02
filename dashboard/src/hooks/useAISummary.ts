import { useCallback, useEffect, useRef, useState } from 'react'
import type { AISummaryResponse, AISummaryScope } from '../types/aiSummary'
import { buildScopeCacheKey } from '../utils/aiSummary'

export interface UseAISummaryResult {
  result: AISummaryResponse | null
  loading: boolean
  error: string | null
  unconfigured: boolean
  generate: (scope: AISummaryScope, options?: { force?: boolean }) => Promise<void>
  restoreCached: (scope: AISummaryScope) => AISummaryResponse | null
  cancel: () => void
  reset: () => void
}

// Keep generated summaries in memory for the current browser session so closing
// and reopening the popup for the same timeframe doesn't re-spend tokens.
const sessionSummaryCache = new Map<string, AISummaryResponse>()

export function clearAISummarySessionCache(): void {
  sessionSummaryCache.clear()
}

export function useAISummary(dataGeneratedAt: string): UseAISummaryResult {
  const [result, setResult] = useState<AISummaryResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unconfigured, setUnconfigured] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      controllerRef.current?.abort()
    }
  }, [])

  const restoreCached = useCallback(
    (scope: AISummaryScope): AISummaryResponse | null => {
      const key = buildScopeCacheKey(scope, dataGeneratedAt)
      const cached = sessionSummaryCache.get(key) ?? null
      if (cached) {
        setResult(cached)
        setError(null)
        setUnconfigured(false)
      }
      return cached
    },
    [dataGeneratedAt],
  )

  const cancel = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setLoading(false)
  }, [])

  const reset = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setLoading(false)
    setError(null)
    setUnconfigured(false)
    setResult(null)
  }, [])

  const generate = useCallback(
    async (scope: AISummaryScope, options?: { force?: boolean }) => {
      const force = Boolean(options?.force)
      const cacheKey = buildScopeCacheKey(scope, dataGeneratedAt)

      if (!force) {
        const cached = sessionSummaryCache.get(cacheKey)
        if (cached) {
          setResult(cached)
          setError(null)
          setUnconfigured(false)
          return
        }
      }

      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller

      setLoading(true)
      setError(null)
      setUnconfigured(false)

      try {
        const response = await fetch('/api/ai-summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: scope.from,
            to: scope.to,
            people: scope.people,
            repos: scope.repos,
            includeAutomation: scope.includeAutomation,
            force,
          }),
          signal: controller.signal,
        })

        if (response.status === 404 || response.status === 405) {
          setUnconfigured(true)
          setError('AI summary endpoint is only available on the Cloudflare Worker (or local dev server).')
          setLoading(false)
          return
        }

        const payload = (await response.json().catch(() => null)) as
          | (AISummaryResponse & { configured?: boolean; error?: string })
          | { ok?: false; configured?: boolean; error?: string }
          | null

        if (response.status === 503 || payload?.configured === false) {
          setUnconfigured(true)
          setError(
            payload?.error
              || 'AI summaries are not configured yet. Set OPENAI_API_KEY via wrangler secret or bind Cloudflare Workers AI.',
          )
          setLoading(false)
          return
        }

        if (!response.ok || !payload || !payload.ok) {
          setError(payload?.error || `Failed to generate summary (HTTP ${response.status}).`)
          setLoading(false)
          return
        }

        sessionSummaryCache.set(cacheKey, payload)
        setResult(payload)
        setLoading(false)
      } catch (err) {
        if ((err as Error).name === 'AbortError') return
        setError((err as Error).message || 'Network error while generating AI summary.')
        setLoading(false)
      }
    },
    [dataGeneratedAt],
  )

  return {
    result,
    loading,
    error,
    unconfigured,
    generate,
    restoreCached,
    cancel,
    reset,
  }
}
