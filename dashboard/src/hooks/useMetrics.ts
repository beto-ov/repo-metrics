import { useCallback, useEffect, useRef, useState } from 'react'
import type { MetricsData, RawCommitRecord } from '../types/metrics'

interface UseMetricsResult {
  data: MetricsData | null
  loading: boolean
  commitsLoading: boolean
  error: string | null
  reload: () => Promise<MetricsData | null>
}

// Progressive load: fetch the small pre-aggregated summary (~130 KB gz) for
// immediate first paint, then hydrate the full commit log in the background
// for the 24-hour clock and period drilldown modals. Falls back transparently
// to monolithic metrics.json when summary files are absent.
export function useMetrics(): UseMetricsResult {
  const [data, setData] = useState<MetricsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [commitsLoading, setCommitsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const reloadControllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const base = import.meta.env.BASE_URL || '/'

    async function load() {
      try {
        const summaryResponse = await fetch(`${base}metrics-summary.json`, {
          cache: 'no-cache',
          signal: controller.signal,
        })

        if (summaryResponse.ok) {
          const summary = (await summaryResponse.json()) as MetricsData
          setData(summary)
          setLoading(false)

          try {
            const commitsResponse = await fetch(`${base}commit-log.json`, {
              cache: 'no-cache',
              signal: controller.signal,
            })
            if (commitsResponse.ok) {
              const commitLog = (await commitsResponse.json()) as RawCommitRecord[]
              setData(current => (current ? { ...current, commit_log: commitLog } : current))
            }
          } catch (commitError) {
            if ((commitError as Error).name !== 'AbortError') {
              // Non-fatal: summary charts stay fully functional without the drilldown log.
            }
          } finally {
            setCommitsLoading(false)
          }
          return
        }

        const fullResponse = await fetch(`${base}metrics.json`, {
          cache: 'no-cache',
          signal: controller.signal,
        })
        if (!fullResponse.ok) throw new Error(`HTTP ${fullResponse.status}`)
        const full = (await fullResponse.json()) as MetricsData
        setData(full)
        setLoading(false)
        setCommitsLoading(false)
      } catch (err) {
        if ((err as Error).name === 'AbortError') return
        setError((err as Error).message)
        setLoading(false)
        setCommitsLoading(false)
      }
    }

    void load()
    return () => {
      controller.abort()
      reloadControllerRef.current?.abort()
    }
  }, [])

  const reload = useCallback(async (): Promise<MetricsData | null> => {
    reloadControllerRef.current?.abort()
    const controller = new AbortController()
    reloadControllerRef.current = controller

    const base = import.meta.env.BASE_URL || '/'
    const bust = `?t=${Date.now()}`

    try {
      const [summaryResponse, commitsResponse] = await Promise.all([
        fetch(`${base}metrics-summary.json${bust}`, {
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch(`${base}commit-log.json${bust}`, {
          cache: 'no-store',
          signal: controller.signal,
        }).catch(() => null),
      ])

      if (summaryResponse.ok) {
        const summary = (await summaryResponse.json()) as MetricsData
        let commitLog: RawCommitRecord[] = summary.commit_log ?? []
        if (commitsResponse && commitsResponse.ok) {
          commitLog = (await commitsResponse.json()) as RawCommitRecord[]
        }
        const merged: MetricsData = { ...summary, commit_log: commitLog }
        setData(merged)
        setCommitsLoading(false)
        setError(null)
        return merged
      }

      const fullResponse = await fetch(`${base}metrics.json${bust}`, {
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!fullResponse.ok) throw new Error(`HTTP ${fullResponse.status}`)
      const full = (await fullResponse.json()) as MetricsData
      setData(full)
      setCommitsLoading(false)
      setError(null)
      return full
    } catch (err) {
      if ((err as Error).name === 'AbortError') return null
      throw err
    }
  }, [])

  return { data, loading, commitsLoading, error, reload }
}
