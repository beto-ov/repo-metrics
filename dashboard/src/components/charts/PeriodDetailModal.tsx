import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useFilters } from '../../context/FilterContext'
import type { AISummaryInitialScope } from '../../types/aiSummary'
import type {
  FilterState,
  ImpactCategory,
  ImpactMode,
  MetricsData,
  PeriodSelection,
  RawCommitRecord,
} from '../../types/metrics'
import { CONTRIBUTION_FORMULA, formatContributions } from '../../utils/contributions'
import {
  addMetrics,
  emptyActivityMetrics,
  fillDailyRange,
  getContributorTotals,
  getDailyMetrics,
  getFilteredActivity,
  getFilteredCommits,
  getHourlyData,
  getRepoTotals,
} from '../../utils/dataTransformers'
import { daysBetween, parseISODate } from '../../utils/dateUtils'
import { formatCompact, formatDate, formatNumber } from '../../utils/formatters'
import { getChurnAnomaly } from '../../utils/impact'
import {
  buildDailyContributionsByMember,
  type DailyContributionStackRow,
  type StackSeries,
} from '../../utils/timeline'
import { AUTHOR_LOCAL, getTimezoneOption } from '../../utils/timezones'
import { PersonSelector } from '../filters/PersonSelector'
import { RepoSelector } from '../filters/RepoSelector'
import { TimezoneSelect } from '../filters/TimezoneSelect'
import { ContributorShareCompact, RepositoryShareCompact } from './ContributorShare'

const COMMIT_PAGE_SIZE = 120

const tooltipStyle = {
  background: 'var(--surface-raised)',
  border: '1px solid var(--border)',
  borderRadius: 12,
  color: 'var(--text)',
}

const TYPE_LABELS = {
  feature: 'Feature',
  fix: 'Fix',
  refactor: 'Refactor',
  test: 'Test',
  docs: 'Docs',
  chore: 'Chore / CI',
  other: 'Other',
}

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

function formatCommitTime(timestamp: string): string {
  const match = timestamp.match(/T(\d{2}):(\d{2})/)
  return match ? `${match[1]}:${match[2]}` : '—'
}

function commitUrl(commit: RawCommitRecord, data: MetricsData): string | null {
  const github = data.repos[commit.repo]?.github
  return github?.owner && github?.name
    ? `https://github.com/${github.owner}/${github.name}/commit/${commit.sha}`
    : null
}

const IMPACT_CATEGORIES: { key: ImpactCategory; label: string; className: string }[] = [
  { key: 'engineering', label: 'Engineering', className: 'engineering' },
  { key: 'generated', label: 'Generated', className: 'generated' },
  { key: 'artifact', label: 'Artifacts', className: 'artifact' },
  { key: 'reversal', label: 'Reversals', className: 'reversal' },
]

interface TimelineCommit extends RawCommitRecord { contribution: number }
interface TimelineEvent { commits: TimelineCommit[]; paired: boolean }

function groupTimelineEvents(commits: TimelineCommit[]): TimelineEvent[] {
  const bySha = new Map(commits.map(commit => [commit.sha, commit]))
  const seen = new Set<string>()
  const events: TimelineEvent[] = []
  for (const commit of commits) {
    if (seen.has(commit.sha)) continue
    const pair = commit.reversal_pair_sha ? bySha.get(commit.reversal_pair_sha) : undefined
    if (pair && !seen.has(pair.sha)) {
      seen.add(commit.sha); seen.add(pair.sha)
      events.push({ commits: [commit, pair].sort((a, b) => b.timestamp.localeCompare(a.timestamp)), paired: true })
    } else {
      seen.add(commit.sha)
      events.push({ commits: [commit], paired: false })
    }
  }
  return events.sort((left, right) => right.commits[0].timestamp.localeCompare(left.commits[0].timestamp))
}

function sameSelection(left: string[], right: string[]): boolean {
  return left.length === right.length && [...left].sort().join() === [...right].sort().join()
}

function periodTitle(period: PeriodSelection): string {
  if (period.from === period.to) return formatDate(period.from, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const sameYear = period.from.slice(0, 4) === period.to.slice(0, 4)
  const from = formatDate(period.from, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
  return `${from} – ${formatDate(period.to, { month: 'short', day: 'numeric', year: 'numeric' })}`
}

type PeriodTrendGrouping = 'all' | 'members'

interface PeriodTrendTooltipProps {
  active?: boolean
  payload?: { payload?: DailyContributionStackRow }[]
  grouping: PeriodTrendGrouping
  series: StackSeries[]
}

function PeriodTrendTooltip({ active, payload, grouping, series }: PeriodTrendTooltipProps) {
  const row = active ? payload?.[0]?.payload : undefined
  if (!row) return null

  const memberBreakdown = grouping === 'members'
    ? series
      .map(item => ({ ...item, value: row.memberValues[item.id] ?? 0 }))
      .filter(item => item.value > 0)
      .sort((left, right) => right.value - left.value)
    : []

  return (
    <div className="timeline-tooltip">
      <div className="timeline-tooltip-head">
        <strong>{formatDate(row.date, { weekday: 'short', month: 'short', day: 'numeric' })}</strong>
        <span>
          {formatContributions(row.contributions)} pts · {formatNumber(row.commits)} {row.commits === 1 ? 'commit' : 'commits'}
        </span>
      </div>

      {grouping === 'members' && memberBreakdown.length > 0 && (
        <ul className="timeline-tooltip-list">
          {memberBreakdown.map(item => {
            const share = row.contributions > 0 ? (item.value / row.contributions) * 100 : 0
            return (
              <li key={item.id}>
                <i style={{ background: item.color }} />
                <span>{item.name}</span>
                <strong>{formatContributions(item.value)}</strong>
                <small>{share.toFixed(0)}%</small>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function PeriodDetailModal({
  period,
  data,
  impactMode: initialImpactMode,
  onClose,
  onOpenAISummary,
}: {
  period: PeriodSelection
  data: MetricsData
  impactMode: ImpactMode
  onClose: () => void
  onOpenAISummary?: (scope: AISummaryInitialScope) => void
}) {
  const dashboard = useFilters()
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  // The popup carries its own copy of the dashboard filters, so a period can be
  // sliced by repository or person without disturbing the page behind it.
  const [selectedRepos, setSelectedRepos] = useState<string[]>(dashboard.selectedRepos)
  const [selectedPeople, setSelectedPeople] = useState<string[]>(dashboard.selectedPeople)
  const [impactMode, setImpactMode] = useState<ImpactMode>(initialImpactMode)
  const [visibleCommits, setVisibleCommits] = useState(COMMIT_PAGE_SIZE)
  const [timezone, setTimezone] = useState(AUTHOR_LOCAL)
  const [trendGrouping, setTrendGrouping] = useState<PeriodTrendGrouping>('all')

  // Narrowing the scope restarts the commit timeline at the first page.
  function changeRepos(values: string[]) {
    setSelectedRepos(values)
    setVisibleCommits(COMMIT_PAGE_SIZE)
  }

  function changePeople(values: string[]) {
    setSelectedPeople(values)
    setVisibleCommits(COMMIT_PAGE_SIZE)
  }

  function changeImpactMode(mode: ImpactMode) {
    setImpactMode(mode)
    setVisibleCommits(COMMIT_PAGE_SIZE)
  }

  const dayCount = daysBetween(parseISODate(period.from), parseISODate(period.to)) + 1
  const isSingleDay = period.from === period.to
  const scopeChanged = !sameSelection(selectedRepos, dashboard.selectedRepos)
    || !sameSelection(selectedPeople, dashboard.selectedPeople)
    || impactMode !== dashboard.impactMode

  const filters: FilterState = useMemo(() => ({
    selectedRepos,
    selectedPeople,
    dateRange: { from: parseISODate(period.from), to: parseISODate(period.to) },
    impactMode,
  }), [impactMode, period.from, period.to, selectedPeople, selectedRepos])

  const details = useMemo(() => {
    const rows = getFilteredActivity(data, filters)
    const commits = getFilteredCommits(data, filters)
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))
    const totals = emptyActivityMetrics()
    for (const row of rows) addMetrics(totals, row)
    const daily = fillDailyRange(getDailyMetrics(rows), filters.dateRange.from, filters.dateRange.to)
    const dailyByMember = buildDailyContributionsByMember(rows, data, filters.dateRange.from, filters.dateRange.to)
    const hourly = getHourlyData(commits, timezone)
    const activeHours = hourly.filter(item => item.commits > 0).length
    const peakHour = [...hourly].sort((left, right) => right.commits - left.commits)[0]
    const peakDay = [...daily].sort((left, right) => right.contributions - left.contributions)[0]
    const categories = IMPACT_CATEGORIES.map(category => ({ ...category, value: totals.impact[category.key].changed_lines }))
    return {
      commits,
      events: groupTimelineEvents(commits),
      totals,
      daily,
      dailyByMember,
      repositories: getRepoTotals(rows, data),
      contributors: getContributorTotals(rows, data),
      hourly,
      activeHours,
      peakHour,
      peakDay,
      categories,
      anomaly: getChurnAnomaly(totals.impact),
    }
  }, [data, filters, timezone])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        // An open filter dropdown owns Escape first; the popup stays put.
        if (dialogRef.current?.querySelector('.filter-popover')) return
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )]
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    // Capture phase, so the popup inspects the DOM before a filter dropdown
    // has had the chance to close itself on the same Escape.
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus()
    }
  }, [onClose])

  const hasActivity = details.totals.commits > 0
  const activeDays = details.daily.filter(day => day.commits > 0).length
  const impactCopy = impactMode === 'engineering' ? 'adjusted source impact' : 'unfiltered Git churn'

  function applyToDashboard() {
    dashboard.setDateRange({ from: parseISODate(period.from), to: parseISODate(period.to) })
    dashboard.setSelectedRepos(selectedRepos)
    dashboard.setSelectedPeople(selectedPeople)
    dashboard.setImpactMode(impactMode)
    onClose()
  }

  return createPortal(
    <div
      className="day-modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="day-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="period-modal-title"
        aria-describedby="period-modal-description"
      >
        <header className="day-modal-header">
          <div>
            <p className="eyebrow">{isSingleDay ? 'DAY IN ENGINEERING' : 'PERIOD IN ENGINEERING'}</p>
            <h2 id="period-modal-title">{periodTitle(period)}</h2>
            <p id="period-modal-description">
              {formatNumber(dayCount)} {dayCount === 1 ? 'day' : 'days'} · {formatNumber(activeDays)} with activity.
              {' '}Filter this period without changing the dashboard behind it.
            </p>
          </div>
          <button ref={closeButtonRef} type="button" className="day-modal-close" onClick={onClose} aria-label="Close period details">
            <span aria-hidden="true">×</span>
          </button>
        </header>

        <div className="period-filter-bar">
          <RepoSelector repos={data.repos} selected={selectedRepos} onChange={changeRepos} />
          <PersonSelector people={data.people} selected={selectedPeople} onChange={changePeople} />
          <div className="impact-mode-control" role="group" aria-label="Impact mode">
            <span>Impact</span>
            <button type="button" aria-pressed={impactMode === 'engineering'} className={impactMode === 'engineering' ? 'active' : ''} onClick={() => changeImpactMode('engineering')}>Engineering</button>
            <button type="button" aria-pressed={impactMode === 'raw'} className={impactMode === 'raw' ? 'active' : ''} onClick={() => changeImpactMode('raw')}>Raw churn</button>
          </div>
          {scopeChanged && (
            <button
              type="button"
              className="period-filter-reset"
              onClick={() => {
                changeRepos(dashboard.selectedRepos)
                changePeople(dashboard.selectedPeople)
                changeImpactMode(dashboard.impactMode)
              }}
            >
              Match dashboard
            </button>
          )}
          {onOpenAISummary && hasActivity && (
            <button
              type="button"
              className="period-ai-trigger"
              onClick={() =>
                onOpenAISummary({
                  from: period.from,
                  to: period.to,
                  people: selectedPeople,
                  repos: selectedRepos,
                  preset: 'custom',
                })
              }
            >
              <span aria-hidden="true">✦</span>
              AI summary
            </button>
          )}
          <button type="button" className="period-apply" onClick={applyToDashboard}>Apply period to dashboard</button>
        </div>

        {!hasActivity ? (
          <div className="day-modal-empty">
            <span aria-hidden="true">○</span>
            <h3>No recorded contributions</h3>
            <p>Nothing matched the selected scope in this period.</p>
          </div>
        ) : (
          <div className="day-modal-content">
            {details.anomaly.isAnomaly && <aside className="day-anomaly-banner"><strong>Repository churn anomaly</strong><span>{details.anomaly.excludedPercent.toFixed(0)}% excluded · {formatCompact(details.anomaly.engineering)} engineering impact · {formatCompact(details.anomaly.raw)} raw churn</span></aside>}

            <section className="day-summary-grid period-summary-grid" aria-label="Period totals">
              <article className="period-headline">
                <span>Contributions</span>
                <strong>{formatContributions(details.totals.contributions)}</strong>
                <small>{CONTRIBUTION_FORMULA}</small>
              </article>
              <article><span>Commits</span><strong>{formatNumber(details.totals.commits)}</strong><small>{formatNumber(details.totals.merge_commits)} merges</small></article>
              <article><span>Lines changed</span><strong>{formatCompact(details.totals.changed_lines)}</strong><small>{impactCopy}</small></article>
              <article><span>Repositories</span><strong>{formatNumber(details.repositories.length)}</strong><small>contributed to</small></article>
              <article><span>Contributors</span><strong>{formatNumber(details.contributors.length)}</strong><small>people and automation</small></article>
              <article><span>Files touched</span><strong>{formatNumber(details.totals.files_changed)}</strong><small>across all commits</small></article>
              <article><span>Active days</span><strong>{formatNumber(activeDays)}</strong><small>of {formatNumber(dayCount)} in the period</small></article>
              <article>
                <span>Busiest day</span>
                <strong>{details.peakDay ? formatDate(details.peakDay.date, { month: 'short', day: 'numeric' }) : '—'}</strong>
                <small>{details.peakDay ? `${formatContributions(details.peakDay.contributions)} points` : 'No activity'}</small>
              </article>
            </section>

            <section className="day-category-breakdown" aria-label="Impact category breakdown">
              <div><span>IMPACT BREAKDOWN</span><h3>What made up the churn</h3></div>
              <div className="day-category-bar">{details.categories.map(category => category.value > 0 && <i key={category.key} className={category.className} style={{ width: `${(category.value / Math.max(1, details.anomaly.raw)) * 100}%` }} />)}</div>
              <div className="day-category-list">{details.categories.map(category => <span key={category.key}><i className={category.className} />{category.label} <strong>{formatCompact(category.value)}</strong></span>)}</div>
            </section>

            {!isSingleDay && (
              <section className="day-timeline-panel" aria-labelledby="period-trend-title">
                <div className="day-section-heading">
                  <div>
                    <span>PERIOD TREND</span>
                    <h3 id="period-trend-title">How the period unfolded</h3>
                    <p>
                      {trendGrouping === 'members'
                        ? 'Stacked bars show contribution points per day by member; the line shows total commits.'
                        : 'Bars show contribution points per day; the line shows commits.'}
                    </p>
                  </div>
                  <div className="period-trend-controls">
                    <div className="metric-switcher" role="group" aria-label="Period contributions grouping">
                      <button
                        type="button"
                        aria-pressed={trendGrouping === 'all'}
                        className={trendGrouping === 'all' ? 'active' : ''}
                        onClick={() => setTrendGrouping('all')}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        aria-pressed={trendGrouping === 'members'}
                        className={trendGrouping === 'members' ? 'active' : ''}
                        onClick={() => setTrendGrouping('members')}
                      >
                        By member
                      </button>
                    </div>
                    <div className="day-timeline-legend" aria-label="Trend legend">
                      {trendGrouping === 'all' && <span><i className="legend-lines" />Contributions</span>}
                      <span>
                        <i className={trendGrouping === 'members' ? 'legend-trend' : 'legend-commits'} />
                        Commits
                      </span>
                    </div>
                  </div>
                </div>
                {trendGrouping === 'members' && details.dailyByMember.series.length > 0 && (
                  <div className="comparison-legend period-member-legend" aria-label="Contributing members">
                    {details.dailyByMember.series.map(item => {
                      const share = details.dailyByMember.totalContributions > 0
                        ? Math.round((item.total / details.dailyByMember.totalContributions) * 100)
                        : 0
                      return (
                        <span key={item.id} title={`${item.name}: ${formatContributions(item.total)} pts (${share}%)`}>
                          <i style={{ background: item.color }} />
                          <b>{item.name}</b>
                          <small>{formatContributions(item.total)} pts · {share}%</small>
                        </span>
                      )
                    })}
                  </div>
                )}
                <ResponsiveContainer width="100%" height={260}>
                  <ComposedChart
                    data={details.dailyByMember.days}
                    margin={{ top: 12, right: 6, left: -24, bottom: 0 }}
                    accessibilityLayer
                  >
                    <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                    <XAxis
                      dataKey="date"
                      tickFormatter={value => formatDate(String(value), { month: 'short', day: 'numeric' })}
                      tick={{ fontSize: 9, fill: 'var(--text-muted)' }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={24}
                    />
                    <YAxis yAxisId="points" tickFormatter={value => formatContributions(Number(value))} tick={{ fontSize: 9, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
                    <YAxis yAxisId="commits" orientation="right" allowDecimals={false} tick={{ fontSize: 9, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      cursor={{ fill: 'var(--surface-soft)' }}
                      content={
                        <PeriodTrendTooltip
                          grouping={trendGrouping}
                          series={details.dailyByMember.series}
                        />
                      }
                    />
                    {trendGrouping === 'members' ? (
                      details.dailyByMember.series.map(item => (
                        <Bar
                          key={item.id}
                          yAxisId="points"
                          dataKey={item.dataKey}
                          name={item.name}
                          stackId="contributions"
                          fill={item.color}
                          radius={details.dailyByMember.series.length === 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                          maxBarSize={26}
                          isAnimationActive={false}
                        />
                      ))
                    ) : (
                      <Bar
                        yAxisId="points"
                        dataKey="contributions"
                        name="Contributions"
                        fill="var(--updated)"
                        radius={[3, 3, 0, 0]}
                        maxBarSize={26}
                        isAnimationActive={false}
                      />
                    )}
                    <Line
                      yAxisId="commits"
                      type="monotone"
                      dataKey="commits"
                      name="Commits"
                      stroke={trendGrouping === 'members' ? 'var(--text)' : 'var(--accent)'}
                      strokeOpacity={trendGrouping === 'members' ? 0.78 : 1}
                      strokeWidth={2.2}
                      dot={false}
                      activeDot={{ r: 3 }}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </section>
            )}

            <section className="day-timeline-panel" aria-labelledby="period-hours-title">
              <div className="day-section-heading">
                <div>
                  <span>TIME OF DAY</span>
                  <h3 id="period-hours-title">When the work happened</h3>
                  <p>Bars show commits; the line shows {impactMode === 'engineering' ? 'adjusted engineering impact' : 'raw Git churn'}. {getTimezoneOption(timezone).zone ? `Hours are converted to ${getTimezoneOption(timezone).label} time.` : 'Hours follow each commit\u2019s recorded local clock.'}</p>
                </div>
                <div className="day-timeline-legend" aria-label="Timeline legend">
                  <TimezoneSelect id="period-timezone" value={timezone} onChange={setTimezone} />
                  <span><i className="legend-commits" />Commits</span>
                  <span><i className="legend-lines" />Lines changed</span>
                </div>
              </div>
              <div className="day-timeline-summary">
                <span><strong>{details.activeHours}</strong> active hours</span>
                <span><strong>{formatHour(details.peakHour.hour)}</strong> peak · {formatNumber(details.peakHour.commits)} commits</span>
              </div>
              <ResponsiveContainer width="100%" height={240}>
                <ComposedChart data={details.hourly} margin={{ top: 12, right: 6, left: -24, bottom: 0 }} accessibilityLayer>
                  <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                  <XAxis
                    dataKey="hour"
                    tickFormatter={hour => Number(hour) % 3 === 0 ? formatHour(Number(hour)) : ''}
                    tick={{ fontSize: 9, fill: 'var(--text-muted)' }}
                    axisLine={false}
                    tickLine={false}
                    interval={0}
                  />
                  <YAxis yAxisId="commits" allowDecimals={false} tick={{ fontSize: 9, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="lines" orientation="right" tickFormatter={formatCompact} tick={{ fontSize: 9, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    labelFormatter={hour => `${formatHour(Number(hour))}–${formatHour(Number(hour) + 1)}`}
                    formatter={(value, name) => [formatNumber(Number(value ?? 0)), String(name)]}
                  />
                  <Bar yAxisId="commits" dataKey="commits" name="Commits" fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={24} />
                  <Line yAxisId="lines" type="monotone" dataKey="changed_lines" name="Lines changed" stroke="var(--updated)" strokeWidth={2.2} dot={false} activeDot={{ r: 3 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </section>

            <div className="day-detail-grid">
              <section className="day-repo-impact" aria-labelledby="period-repos-title">
                <div className="day-section-heading compact">
                  <div>
                    <span>REPOSITORY IMPACT</span>
                    <h3 id="period-repos-title">Where the effort went</h3>
                    <p>Share of contribution points by repository across this period.</p>
                  </div>
                </div>
                <RepositoryShareCompact data={details.repositories} repos={data.repos} />
                <div className="day-table-scroll">
                  <table>
                    <thead><tr><th>Repository</th><th>Contributions</th><th>Commits</th><th>Added</th><th>Updated*</th><th>Deleted</th><th>Changed</th></tr></thead>
                    <tbody>
                      {details.repositories.map(repo => (
                        <tr key={repo.id}>
                          <td><strong>{repo.name}</strong><small>{repo.id}</small></td>
                          <td><strong>{formatContributions(repo.contributions)}</strong></td>
                          <td>{formatNumber(repo.commits)}</td>
                          <td className="added-number">+{formatCompact(repo.lines_added)}</td>
                          <td className="updated-number">~{formatCompact(repo.updated_lines)}</td>
                          <td className="deleted-number">−{formatCompact(repo.lines_deleted)}</td>
                          <td>{formatCompact(repo.changed_lines)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="day-contributors" aria-labelledby="period-contributors-title">
                <div className="day-section-heading compact">
                  <div>
                    <span>CONTRIBUTORS</span>
                    <h3 id="period-contributors-title">Who contributed</h3>
                  </div>
                </div>
                <ContributorShareCompact data={details.contributors} people={data.people} metric="contributions" />
                <div className="day-contributor-list">
                  {details.contributors.map((person, index) => (
                    <article key={person.id}>
                      <span>{String(index + 1).padStart(2, '0')}</span>
                      <div><strong>{person.name}</strong><small>{formatContributions(person.contributions)} pts · {formatNumber(person.commits)} commits · {formatCompact(person.changed_lines)} lines</small></div>
                    </article>
                  ))}
                </div>
              </section>
            </div>

            <section className="day-commits" aria-labelledby="period-commits-title">
              <div className="day-section-heading compact">
                <div>
                  <span>COMMIT TIMELINE</span>
                  <h3 id="period-commits-title">{formatNumber(details.events.length)} events from {formatNumber(details.commits.length)} underlying commits, newest first</h3>
                </div>
              </div>
              <div className="day-commit-list">
                {details.events.slice(0, visibleCommits).map(event => {
                  const commit = event.commits[0]
                  const person = data.people.find(item => item.id === commit.person)
                  const repo = data.repos[commit.repo]
                  const url = commitUrl(commit, data)
                  const eventPoints = event.commits.reduce((total, item) => total + item.contribution, 0)
                  const rawImpact = event.commits.reduce((total, item) => total + getChurnAnomaly(item.impact).raw, 0)
                  const engineeringImpact = event.commits.reduce((total, item) => total + (item.impact.engineering?.changed_lines ?? 0), 0)
                  const tags = new Set<ImpactCategory>()
                  for (const item of event.commits) for (const category of IMPACT_CATEGORIES) if (item.impact[category.key]?.changed_lines > 0 && category.key !== 'engineering') tags.add(category.key)
                  return (
                    <article className="day-commit-row" key={event.commits.map(item => item.sha).join('-')}>
                      <time dateTime={commit.timestamp}>
                        {!isSingleDay && <em>{formatDate(commit.date, { month: 'short', day: 'numeric' })}</em>}
                        {event.paired ? `${formatCommitTime(event.commits[event.commits.length - 1].timestamp)}–${formatCommitTime(commit.timestamp)}` : formatCommitTime(commit.timestamp)}
                      </time>
                      <div className="day-commit-main">
                        <strong>{event.paired ? event.commits.map(item => item.subject).join(' ↔ ') : commit.subject}</strong>
                        <p>
                          <span>{person?.name ?? commit.person}</span>
                          <i aria-hidden="true">/</i>
                          <span>{repo?.display_name ?? commit.repo}</span>
                          <i aria-hidden="true">/</i>
                          {url ? <a href={url} target="_blank" rel="noreferrer">{commit.sha.slice(0, 7)} ↗</a> : <code>{commit.sha.slice(0, 7)}</code>}
                        </p>
                      </div>
                      <div className="day-commit-tags">
                        <span className={`commit-type type-${commit.type}`}>{TYPE_LABELS[commit.type]}</span>
                        {commit.merge && <span>Merge</span>}
                        {event.paired && <span>Paired reversal</span>}
                        {[...tags].map(tag => <span key={tag}>{IMPACT_CATEGORIES.find(category => category.key === tag)?.label}</span>)}
                      </div>
                      <div className="day-commit-impact">
                        <strong>{formatContributions(eventPoints)}</strong>
                        <small>
                          {event.paired ? <><span>Eng {formatCompact(engineeringImpact)}</span><span>Raw {formatCompact(rawImpact)}</span></> : <><span className="added-number">+{formatCompact(commit.lines_added)}</span><span className="updated-number">~{formatCompact(commit.updated_lines)}</span><span className="deleted-number">−{formatCompact(commit.lines_deleted)}</span></>}
                        </small>
                      </div>
                    </article>
                  )
                })}
              </div>
              {details.events.length > visibleCommits && (
                <button type="button" className="day-commit-more" onClick={() => setVisibleCommits(count => count + COMMIT_PAGE_SIZE)}>
                  Show {formatNumber(Math.min(COMMIT_PAGE_SIZE, details.events.length - visibleCommits))} more · {formatNumber(details.events.length - visibleCommits)} remaining
                </button>
              )}
            </section>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
