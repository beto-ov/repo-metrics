import { useState } from 'react'
import { useFilters } from '../../context/FilterContext'
import type { MetricsData } from '../../types/metrics'
import { DateRangePicker } from '../filters/DateRangePicker'
import { PersonSelector } from '../filters/PersonSelector'
import { RepoSelector } from '../filters/RepoSelector'

export function FilterBar({
  data,
  onOpenAISummary,
}: {
  data: MetricsData
  onOpenAISummary?: () => void
}) {
  const { hasFilters, impactMode, setImpactMode, resetFilters } = useFilters()
  const [copied, setCopied] = useState(false)

  function copyLink() {
    if (typeof window === 'undefined' || !navigator.clipboard) return
    void navigator.clipboard.writeText(window.location.href).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    })
  }

  return (
    <div className="filter-bar">
      <div className="filter-bar-inner">
        <RepoSelector repos={data.repos} />
        <PersonSelector people={data.people} />
        <DateRangePicker earliest={data.data_range.earliest_date} latest={data.data_range.latest_date} />
        <div className="impact-mode-control" role="group" aria-label="Impact mode">
          <span>Impact</span>
          <button type="button" title="Product and source changes, excluding generated files, artifacts, and reversals" aria-pressed={impactMode === 'engineering'} className={impactMode === 'engineering' ? 'active' : ''} onClick={() => setImpactMode('engineering')}>Engineering impact</button>
          <button type="button" title="All additions and deletions reported by Git" aria-pressed={impactMode === 'raw'} className={impactMode === 'raw' ? 'active' : ''} onClick={() => setImpactMode('raw')}>Raw Git churn</button>
        </div>
        {onOpenAISummary && (
          <button
            type="button"
            className="ai-summary-trigger"
            onClick={onOpenAISummary}
            title="Generate an on-demand AI summary of high-level topics by member or initiative"
          >
            <span aria-hidden="true">✦</span>
            AI summary
          </button>
        )}
        <button type="button" className="copy-link-button" onClick={copyLink} title="Copy a shareable link with the active filters">
          {copied ? 'Link copied' : 'Share view'}
        </button>
        {hasFilters && (
          <button type="button" className="reset-filters" onClick={resetFilters}>
            Reset filters
          </button>
        )}
      </div>
    </div>
  )
}
