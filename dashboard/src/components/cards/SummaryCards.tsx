import type { SummaryStats } from '../../types/metrics'
import { formatContributions } from '../../utils/contributions'
import { formatCompact, formatDate, formatNumber } from '../../utils/formatters'
import { MetricCard } from './MetricCard'

export function SummaryCards({ stats }: { stats: SummaryStats | null }) {
  if (!stats) return null
  const prDetail = stats.prs > 0
    ? `${stats.commits_per_pr.toLocaleString('en', { maximumFractionDigits: 1 })} commits / PR`
    : 'No merged PRs in range'
  return (
    <section className="metrics-grid" aria-label="Selected activity summary">
      <MetricCard label="Contributions" value={formatContributions(stats.contributions)} detail={`${formatContributions(stats.contributions_per_active_day)} per active day`} accent="mint" />
      <MetricCard label="Commits" value={formatNumber(stats.commits)} detail={`${formatNumber(stats.merge_commits)} merge commits`} accent="blue" />
      <MetricCard label="Merged PRs" value={formatNumber(stats.prs)} detail={prDetail} accent="amber" />
      <MetricCard label="Changed lines" value={formatCompact(stats.changed_lines)} detail={`+${formatCompact(stats.lines_added)} / ~${formatCompact(stats.updated_lines)} / −${formatCompact(stats.lines_deleted)}`} accent="coral" />
      <MetricCard label="Active days" value={formatNumber(stats.active_days)} detail={`${stats.activity_rate.toFixed(0)}% of selected days`} />
      <MetricCard label="Contributors" value={stats.contributors} detail={`Longest streak · ${stats.longest_streak}d`} />
      <MetricCard label="Top repository" value={stats.top_repo} detail="By contribution points" />
      <MetricCard
        label="Busiest day"
        value={stats.busiest_day ? formatDate(stats.busiest_day.date, { month: 'short', day: 'numeric' }) : '—'}
        detail={stats.busiest_day ? `${stats.busiest_day.commits} commits` : 'No activity'}
      />
    </section>
  )
}
