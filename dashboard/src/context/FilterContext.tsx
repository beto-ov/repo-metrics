import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { DateRange, FilterState, ImpactMode } from '../types/metrics'
import { getDefaultDateRange, parseISODate, toISODate } from '../utils/dateUtils'

interface FilterContextValue extends FilterState {
  setSelectedRepos: (repos: string[]) => void
  setSelectedPeople: (people: string[]) => void
  toggleRepo: (repoId: string) => void
  togglePerson: (personId: string) => void
  setDateRange: (range: DateRange) => void
  setImpactMode: (mode: ImpactMode) => void
  resetFilters: () => void
  hasFilters: boolean
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function parseListParam(params: URLSearchParams, key: string): string[] {
  const raw = params.get(key)
  if (!raw) return []
  return [...new Set(raw.split(',').map(item => item.trim()).filter(Boolean))]
}

function parseInitialState(): FilterState {
  const fallbackRange = getDefaultDateRange()
  if (typeof window === 'undefined') {
    return { selectedRepos: [], selectedPeople: [], dateRange: fallbackRange, impactMode: 'engineering' }
  }
  const params = new URLSearchParams(window.location.search)
  const selectedRepos = parseListParam(params, 'repos')
  const selectedPeople = parseListParam(params, 'people')
  const impactParam = params.get('impact')
  const impactMode: ImpactMode = impactParam === 'raw' ? 'raw' : 'engineering'

  const fromParam = params.get('from')
  const toParam = params.get('to')
  let dateRange = fallbackRange
  if (fromParam && toParam && ISO_DATE_PATTERN.test(fromParam) && ISO_DATE_PATTERN.test(toParam)) {
    const from = parseISODate(fromParam)
    const to = parseISODate(toParam)
    if (!Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime()) && from <= to) {
      dateRange = { from, to }
    }
  }

  return { selectedRepos, selectedPeople, dateRange, impactMode }
}

export function buildFilterQuery(state: FilterState, defaultRange: DateRange = getDefaultDateRange()): string {
  const params = new URLSearchParams()
  if (state.selectedRepos.length > 0) params.set('repos', state.selectedRepos.join(','))
  if (state.selectedPeople.length > 0) params.set('people', state.selectedPeople.join(','))
  const fromIso = toISODate(state.dateRange.from)
  const toIso = toISODate(state.dateRange.to)
  if (fromIso !== toISODate(defaultRange.from) || toIso !== toISODate(defaultRange.to)) {
    params.set('from', fromIso)
    params.set('to', toIso)
  }
  if (state.impactMode !== 'engineering') params.set('impact', state.impactMode)
  const serialized = params.toString()
  return serialized ? `?${serialized}` : ''
}

const FilterContext = createContext<FilterContextValue | null>(null)

export function FilterProvider({ children }: { children: ReactNode }) {
  const [initial] = useState<FilterState>(parseInitialState)
  const [selectedRepos, setSelectedRepos] = useState<string[]>(initial.selectedRepos)
  const [selectedPeople, setSelectedPeople] = useState<string[]>(initial.selectedPeople)
  const [dateRange, setDateRange] = useState<DateRange>(initial.dateRange)
  const [impactMode, setImpactMode] = useState<ImpactMode>(initial.impactMode)

  const toggleRepo = useCallback((repoId: string) => {
    setSelectedRepos(current =>
      current.includes(repoId) ? current.filter(id => id !== repoId) : [...current, repoId],
    )
  }, [])

  const togglePerson = useCallback((personId: string) => {
    setSelectedPeople(current =>
      current.includes(personId) ? current.filter(id => id !== personId) : [...current, personId],
    )
  }, [])

  const resetFilters = useCallback(() => {
    setSelectedRepos([])
    setSelectedPeople([])
    setDateRange(getDefaultDateRange())
    setImpactMode('engineering')
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const query = buildFilterQuery({ selectedRepos, selectedPeople, dateRange, impactMode })
    const nextUrl = `${window.location.pathname}${query}${window.location.hash}`
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`
    if (nextUrl !== currentUrl) {
      window.history.replaceState(null, '', nextUrl)
    }
  }, [dateRange, impactMode, selectedPeople, selectedRepos])

  const defaultRange = useMemo(() => getDefaultDateRange(), [])
  const hasCustomDate =
    toISODate(dateRange.from) !== toISODate(defaultRange.from) ||
    toISODate(dateRange.to) !== toISODate(defaultRange.to)

  const value = useMemo(
    () => ({
      selectedRepos,
      selectedPeople,
      dateRange,
      impactMode,
      setSelectedRepos,
      setSelectedPeople,
      toggleRepo,
      togglePerson,
      setDateRange,
      setImpactMode,
      resetFilters,
      hasFilters: selectedRepos.length > 0 || selectedPeople.length > 0 || impactMode !== 'engineering' || hasCustomDate,
    }),
    [dateRange, hasCustomDate, impactMode, resetFilters, selectedPeople, selectedRepos, togglePerson, toggleRepo],
  )

  return <FilterContext.Provider value={value}>{children}</FilterContext.Provider>
}

export function useFilters(): FilterContextValue {
  const context = useContext(FilterContext)
  if (!context) throw new Error('useFilters must be used within FilterProvider')
  return context
}
