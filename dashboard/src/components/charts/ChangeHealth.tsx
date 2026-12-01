import { useMemo } from 'react'
import type { ActivityRow, ImpactCategory, SizeBucket } from '../../types/metrics'
import { formatCompact, formatNumber } from '../../utils/formatters'
import { ChartContainer } from '../shared/ChartContainer'

const BUCKET_META: { key: SizeBucket; label: string; range: string; className: string }[] = [
  { key: 'small', label: 'Small', range: '< 50 lines', className: 'size-small' },
  { key: 'medium', label: 'Medium', range: '50–249 lines', className: 'size-medium' },
  { key: 'large', label: 'Large', range: '250–999 lines', className: 'size-large' },
  { key: 'xlarge', label: 'XL', range: '1,000+ lines', className: 'size-xlarge' },
]

const IMPACT_META: { key: ImpactCategory; label: string; className: string }[] = [
  { key: 'engineering', label: 'Engineering', className: 'engineering' },
  { key: 'generated', label: 'Generated', className: 'generated' },
  { key: 'artifact', label: 'Artifacts', className: 'artifact' },
  { key: 'reversal', label: 'Reversals', className: 'reversal' },
]

export function ChangeHealth({ rows }: { rows: ActivityRow[] }) {
  const stats = useMemo(() => {
    const buckets: Record<SizeBucket, number> = { small: 0, medium: 0, large: 0, xlarge: 0 }
    const impactLines: Record<ImpactCategory, number> = { engineering: 0, generated: 0, artifact: 0, reversal: 0 }
    let commits = 0
    let reversals = 0

    for (const row of rows) {
      commits += row.commits
      reversals += row.reversals
      for (const item of BUCKET_META) buckets[item.key] += row.size_buckets?.[item.key] ?? 0
      for (const item of IMPACT_META) impactLines[item.key] += row.impact?.[item.key]?.changed_lines ?? 0
    }

    const totalBucketed = BUCKET_META.reduce((sum, item) => sum + buckets[item.key], 0)
    const totalRawLines = IMPACT_META.reduce((sum, item) => sum + impactLines[item.key], 0)
    const under250Pct = totalBucketed > 0 ? ((buckets.small + buckets.medium) / totalBucketed) * 100 : 0
    const signalPct = totalRawLines > 0 ? (impactLines.engineering / totalRawLines) * 100 : 0
    const revertRate = commits > 0 ? (reversals / commits) * 100 : 0

    return {
      buckets,
      impactLines,
      commits,
      reversals,
      totalBucketed,
      totalRawLines,
      under250Pct,
      signalPct,
      revertRate,
    }
  }, [rows])

  const maxBucket = Math.max(1, ...BUCKET_META.map(item => stats.buckets[item.key]))

  return (
    <ChartContainer
      eyebrow="CHANGE HEALTH"
      title="Batch size & churn hygiene"
      description="Tracks whether commits stay small and reviewable, and how much raw Git churn is real product code vs. generated files, artifacts, or reversals."
      isEmpty={stats.commits === 0}
      className="health-panel"
    >
      <div className="health-grid">
        <div>
          <div className="health-subheading">
            <h3>Commit size distribution</h3>
            <span><strong>{stats.under250Pct.toFixed(0)}%</strong> under 250 lines</span>
          </div>
          <div className="size-list">
            {BUCKET_META.map(bucket => {
              const count = stats.buckets[bucket.key]
              const pct = stats.totalBucketed > 0 ? (count / stats.totalBucketed) * 100 : 0
              return (
                <div className="size-row" key={bucket.key}>
                  <span className="size-label">
                    <b>{bucket.label}</b>
                    <small>{bucket.range}</small>
                  </span>
                  <div className="size-track">
                    <i className={bucket.className} style={{ width: `${(count / maxBucket) * 100}%` }} />
                  </div>
                  <strong className="size-count">
                    {formatNumber(count)}
                    <small>{pct.toFixed(1)}%</small>
                  </strong>
                </div>
              )
            })}
          </div>
        </div>

        <div>
          <div className="health-subheading">
            <h3>Churn hygiene & reversals</h3>
            <span><strong>{stats.signalPct.toFixed(1)}%</strong> engineering signal</span>
          </div>
          <div className="day-category-bar health-category-bar" aria-label="Changed lines by category">
            {IMPACT_META.map(item => {
              const lines = stats.impactLines[item.key]
              const pct = stats.totalRawLines > 0 ? (lines / stats.totalRawLines) * 100 : 0
              return pct > 0 ? (
                <i
                  key={item.key}
                  className={item.className}
                  style={{ width: `${pct}%` }}
                  title={`${item.label}: ${formatCompact(lines)} lines (${pct.toFixed(1)}%)`}
                />
              ) : null
            })}
          </div>
          <div className="health-impact-list">
            {IMPACT_META.map(item => {
              const lines = stats.impactLines[item.key]
              const pct = stats.totalRawLines > 0 ? (lines / stats.totalRawLines) * 100 : 0
              return (
                <div className="health-impact-row" key={item.key}>
                  <span><i className={`dot-${item.className}`} />{item.label}</span>
                  <strong>{formatCompact(lines)}</strong>
                  <small>{pct.toFixed(1)}%</small>
                </div>
              )
            })}
          </div>
          <div className="health-revert-strip">
            <span>Reversal commits</span>
            <strong>{formatNumber(stats.reversals)}</strong>
            <small>{stats.revertRate.toFixed(2)}% of {formatNumber(stats.commits)} commits</small>
          </div>
        </div>
      </div>
    </ChartContainer>
  )
}
