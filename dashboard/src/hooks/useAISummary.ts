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

const STORAGE_KEY = 'ov_engineering_ai_summaries_v1'
const MAX_STORED_SUMMARIES = 12

// Keep generated summaries in memory AND mirror to localStorage so closing the
// modal or refreshing the page restores persisted digests immediately.
const sessionSummaryCache = new Map<string, AISummaryResponse>()
let storageHydrated = false

function readStoredEntries(): [string, AISummaryResponse][] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is [string, AISummaryResponse] =>
        Array.isArray(entry)
        && entry.length === 2
        && typeof entry[0] === 'string'
        && Boolean(entry[1] && typeof entry[1] === 'object' && entry[1].ok),
    )
  } catch {
    return []
  }
}

function hydrateSessionCache(): void {
  if (storageHydrated) return
  storageHydrated = true
  for (const [key, value] of readStoredEntries()) {
    if (!sessionSummaryCache.has(key)) {
      sessionSummaryCache.set(key, value)
    }
  }
}

function persistSummaryLocally(key: string, payload: AISummaryResponse): void {
  hydrateSessionCache()
  // Re-insert so the key moves to the newest position for LRU eviction.
  sessionSummaryCache.delete(key)
  sessionSummaryCache.set(key, payload)

  if (typeof window === 'undefined' || !window.localStorage) return
  const entries = [...sessionSummaryCache.entries()].slice(-MAX_STORED_SUMMARIES)
  for (let start = 0; start < entries.length; start++) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(start)))
      return
    } catch {
      // Retry with fewer entries if localStorage quota is tight.
    }
  }
}

export function clearAISummarySessionCache(): void {
  sessionSummaryCache.clear()
  storageHydrated = false
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(STORAGE_KEY)
    } catch {
      // ignore storage errors
    }
  }
}

export function useAISummary(dataGeneratedAt: string): UseAISummaryResult {
  const [result, setResult] = useState<AISummaryResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unconfigured, setUnconfigured] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)
  const restoreControllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      controllerRef.current?.abort()
      restoreControllerRef.current?.abort()
    }
  }, [])

  const restoreCached = useCallback(
    (scope: AISummaryScope): AISummaryResponse | null => {
      hydrateSessionCache()
      const key = buildScopeCacheKey(scope, dataGeneratedAt)
      const cached = sessionSummaryCache.get(key) ?? null
      if (cached) {
        restoreControllerRef.current?.abort()
        restoreControllerRef.current = null
        setResult(cached)
        setError(null)
        setUnconfigured(false)
        return cached
      }

      // Check persistent server cache (Cloudflare R2) without spending LLM tokens.
      restoreControllerRef.current?.abort()
      const controller = new AbortController()
      restoreControllerRef.current = controller

      void fetch('/api/ai-summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: scope.from,
          to: scope.to,
          people: scope.people,
          repos: scope.repos,
          includeAutomation: scope.includeAutomation,
          cacheOnly: true,
        }),
        signal: controller.signal,
      })
        .then(async response => {
          if (!response.ok || controller.signal.aborted) return
          const payload = (await response.json().catch(() => null)) as
            | (AISummaryResponse & { hit?: boolean })
            | { ok?: boolean; hit?: boolean }
            | null
          if (controller.signal.aborted || !payload || !payload.ok || payload.hit === false) return
          if (!('topics' in payload) || !Array.isArray(payload.topics)) return
          persistSummaryLocally(key, payload)
          setResult(payload)
          setError(null)
          setUnconfigured(false)
        })
        .catch(() => {
          // Best-effort cache restore; ignore abort/network errors silently.
        })

      return null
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
    restoreControllerRef.current?.abort()
    restoreControllerRef.current = null
    setLoading(false)
    setError(null)
    setUnconfigured(false)
    setResult(null)
  }, [])

  const generate = useCallback(
    async (scope: AISummaryScope, options?: { force?: boolean }) => {
      hydrateSessionCache()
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

      restoreControllerRef.current?.abort()
      restoreControllerRef.current = null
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

        persistSummaryLocally(cacheKey, payload)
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
