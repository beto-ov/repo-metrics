import { useMemo, useState } from 'react'
import { Bar, CartesianGrid, ComposedChart, LabelList, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { ActivityRow, CommitRecord, DateRange, ImpactMode, MetricsData, PeriodSelection } from '../../types/metrics'
import { formatCompact, formatDate, formatMonthLabel, formatNumber, formatWeekLabel } from '../../utils/formatters'
import {
  buildTimeline,
  periodSelectionForBucket,
  type BucketRow,
  type StackSeries,
  type TimelineGranularity,
  type TimelineGrouping,
  type TimelineMetric,
} from '../../utils/timeline'
import { ChartContainer } from '../shared/ChartContainer'

const METRICS: { key: TimelineMetric; label: string; title: string; noun: string; singular: string }[] = [
  { key: 'commits', label: 'Commits', title: 'Commits', noun: 'commits', singular: 'commit' },
  { key: 'prs', label: 'PRs', title: 'Pull requests', noun: 'PRs', singular: 'PR' },
  { key: 'lines', label: 'Lines', title: 'Lines modified', noun: 'lines', singular: 'line' },
]

const GRANULARITIES: { key: TimelineGranularity; label: string; noun: string; singular: string; maxBarSize: number }[] = [
  { key: 'day', label: 'Day', noun: 'days', singular: 'day', maxBarSize: 32 },
  { key: 'week', label: 'Week', noun: 'weeks', singular: 'week', maxBarSize: 44 },
  { key: 'month', label: 'Month', noun: 'months', singular: 'month', maxBarSize: 56 },
]

const GROUPINGS: { key: TimelineGrouping; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'people', label: 'By member' },
  { key: 'repos', label: 'By repo' },
]

function formatAxisTick(period: string, granularity: TimelineGranularity): string {
  if (granularity === 'month') return formatMonthLabel(period)
  return formatWeekLabel(period)
}

function formatTooltipPeriod(period: string, granularity: TimelineGranularity): string {
  if (granularity === 'day') return formatDate(period)
  if (granularity === 'week') return `Week of ${formatDate(period)}`
  return formatMonthLabel(period, true)
}

interface TooltipProps {
  active?: boolean
  payload?: { payload?: BucketRow }[]
  metric: TimelineMetric
  granularity: TimelineGranularity
  grouping: TimelineGrouping
  series: StackSeries[]
  showTrend: boolean
  rollingWindow: number
}

function TimelineTooltip({ active, payload, metric, granularity, grouping, series, showTrend, rollingWindow }: TooltipProps) {
  const row = active ? payload?.[0]?.payload : undefined
  if (!row) return null
  const metricInfo = METRICS.find(item => item.key === metric) ?? METRICS[0]
  const granInfo = GRANULARITIES.find(item => item.key === granularity) ?? GRANULARITIES[0]
  const unit = row.actual_total === 1 ? metricInfo.singular : metricInfo.noun

  const groupBreakdown = grouping !== 'all'
    ? series
      .map(item => ({ ...item, value: row.groupValues[item.id] ?? 0 }))
      .filter(item => item.value > 0)
      .sort((left, right) => right.value - left.value)
    : []

  return (
    <div className="timeline-tooltip">
      <div className="timeline-tooltip-head">
        <strong>{formatTooltipPeriod(row.period, granularity)}</strong>
        <span>
          {formatNumber(row.actual_total)} {unit}
          {row.capped ? ' · capped on axis' : ''}
        </span>
        {showTrend && (
          <span className="timeline-tooltip-trend">
            {rollingWindow}-{granInfo.singular} avg:{' '}
            {metric === 'lines'
              ? formatCompact(Math.round(row.rolling_avg))
              : row.rolling_avg.toLocaleString('en', { maximumFractionDigits: 1 })}
          </span>
        )}
      </div>

      {grouping === 'all' && metric === 'lines' && row.actual_total > 0 && (
        <ul className="timeline-tooltip-list">
          <li>
            <i className="legend-added" />
            <span>Added</span>
            <strong>{formatNumber(row.actual_added)}</strong>
          </li>
          <li>
            <i className="legend-updated" />
            <span>Updated*</span>
            <strong>{formatNumber(row.actual_updated)}</strong>
          </li>
          <li>
            <i className="legend-deleted" />
            <span>Deleted</span>
            <strong>{formatNumber(row.actual_deleted)}</strong>
          </li>
        </ul>
      )}

      {grouping !== 'all' && groupBreakdown.length > 0 && (
        <ul className="timeline-tooltip-list">
          {groupBreakdown.map(item => {
            const share = row.actual_total > 0 ? (item.value / row.actual_total) * 100 : 0
            return (
              <li key={item.id}>
                <i style={{ background: item.color }} />
                <span>{item.name}</span>
                <strong>{formatNumber(item.value)}</strong>
                <small>{share.toFixed(0)}%</small>
              </li>
            )
          })}
        </ul>
      )}

      {row.actual_total > 0 && <p className="timeline-tooltip-hint">Click bar to inspect this {granInfo.singular}</p>}
    </div>
  )
}

interface Props {
  activity: ActivityRow[]
  commits: CommitRecord[]
  data: MetricsData
  dateRange: DateRange
  impactMode: ImpactMode
  onSelectPeriod?: (period: PeriodSelection) => void
}

export function ActivityTimeline({ activity, commits, data, dateRange, impactMode, onSelectPeriod }: Props) {
  const [metric, setMetric] = useState<TimelineMetric>('commits')
  const [granularity, setGranularity] = useState<TimelineGranularity>('day')
  const [grouping, setGrouping] = useState<TimelineGrouping>('all')
  const [showTrend, setShowTrend] = useState(true)

  const timeline = useMemo(
    () => buildTimeline(activity, commits, data, dateRange, metric, granularity, grouping),
    [activity, commits, data, dateRange, metric, granularity, grouping],
  )

  const metricInfo = METRICS.find(item => item.key === metric) ?? METRICS[0]
  const granularityInfo = GRANULARITIES.find(item => item.key === granularity) ?? GRANULARITIES[0]
  const modeLabel = impactMode === 'engineering' ? 'Engineering impact' : 'Raw Git churn'
  const stackLabel = grouping === 'people' ? 'stacked by team member' : grouping === 'repos' ? 'stacked by repository' : ''

  const description = metric === 'lines'
    ? `${modeLabel}. ${grouping === 'all' ? 'Mutually exclusive added, estimated updated, and deleted lines' : `Modified lines ${stackLabel}`} per ${granularityInfo.singular}, preserving idle periods.`
    : metric === 'prs'
      ? `Merged pull requests per ${granularityInfo.singular}${stackLabel ? `, ${stackLabel}` : ''}. Click any bar to drill into that ${granularityInfo.singular}.`
      : `Commit volume per ${granularityInfo.singular}${stackLabel ? `, ${stackLabel}` : ''}. Click any bar to drill into that ${granularityInfo.singular}.`

  function handleChartClick(state: { activeLabel?: string | number } | null) {
    if (!onSelectPeriod || !state?.activeLabel) return
    const period = String(state.activeLabel)
    const match = timeline.buckets.find(bucket => bucket.period === period)
    if (!match || match.actual_total === 0) return
    onSelectPeriod(periodSelectionForBucket(period, granularity, dateRange))
  }

  const controls = (
    <div className="comparison-controls">
      <div className="metric-switcher" aria-label="Activity metric">
        {METRICS.map(item => (
          <button type="button" key={item.key} className={metric === item.key ? 'active' : ''} onClick={() => setMetric(item.key)}>
            {item.label}
          </button>
        ))}
      </div>
      <div className="metric-switcher" aria-label="Time bucket">
        {GRANULARITIES.map(item => (
          <button type="button" key={item.key} className={granularity === item.key ? 'active' : ''} onClick={() => setGranularity(item.key)}>
            {item.label}
          </button>
        ))}
      </div>
      <div className="metric-switcher" aria-label="Stacking mode">
        {GROUPINGS.map(item => (
          <button type="button" key={item.key} className={grouping === item.key ? 'active' : ''} onClick={() => setGrouping(item.key)}>
            {item.label}
          </button>
        ))}
      </div>
      <button
        type="button"
        className={`trend-toggle ${showTrend ? 'active' : ''}`}
        aria-pressed={showTrend}
        onClick={() => setShowTrend(value => !value)}
        title={`Overlay ${timeline.rollingWindow}-${granularityInfo.singular} trailing moving average`}
      >
        {timeline.rollingWindow}{granularityInfo.singular[0]} avg
      </button>
    </div>
  )

  const showGroupLegend = grouping !== 'all' && timeline.series.length > 0
  const showLineLegend = grouping === 'all' && metric === 'lines'

  return (
    <ChartContainer
      eyebrow="ACTIVITY & IMPACT"
      title={`${metricInfo.title} by ${granularityInfo.singular}`}
      description={description}
      action={controls}
      className="activity-timeline-panel"
    >
      <div className="timeline-meta-row">
        <dl className="daily-commits-stats">
          <div>
            <dt>Window</dt>
            <dd>{formatNumber(timeline.buckets.length)} {timeline.buckets.length === 1 ? granularityInfo.singular : granularityInfo.noun}</dd>
          </div>
          <div>
            <dt>Total {metricInfo.noun}</dt>
            <dd>{metric === 'lines' ? formatCompact(timeline.total) : formatNumber(timeline.total)}</dd>
          </div>
          <div>
            <dt>{metricInfo.label} / {granularityInfo.singular}</dt>
            <dd>
              {metric === 'lines'
                ? formatCompact(Math.round(timeline.average))
                : timeline.average.toLocaleString('en', { maximumFractionDigits: 1 })}
            </dd>
          </div>
        </dl>

        <div className="chart-legend">
          {showLineLegend && (
            <>
              <span><i className="legend-added" />Added</span>
              <span><i className="legend-updated" />Updated*</span>
              <span><i className="legend-deleted" />Deleted</span>
            </>
          )}
          {showTrend && timeline.total > 0 && (
            <span><i className="legend-trend" />{timeline.rollingWindow}-{granularityInfo.singular} avg</span>
          )}
        </div>
      </div>

      {showGroupLegend && (
        <div className="comparison-legend" aria-label={grouping === 'repos' ? 'Repositories' : 'Team members'}>
          {timeline.series.map(item => (
            <span key={item.id} title={`${item.name}: ${formatNumber(item.total)} ${metricInfo.noun}`}>
              <i style={{ background: item.color }} />
              <b>{item.name}</b>
              <small>{formatCompact(item.total)}</small>
            </span>
          ))}
        </div>
      )}

      <ResponsiveContainer width="100%" height={340}>
        <ComposedChart
          data={timeline.buckets}
          margin={{ top: 18, right: 8, left: -18, bottom: 0 }}
          onClick={handleChartClick}
          style={{ cursor: onSelectPeriod ? 'pointer' : 'default' }}
          accessibilityLayer
          aria-label={`${metricInfo.title} by ${granularityInfo.singular}`}
        >
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis
            dataKey="period"
            tickFormatter={value => formatAxisTick(String(value), granularity)}
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
            axisLine={false}
            tickLine={false}
            minTickGap={granularity === 'month' ? 18 : 24}
          />
          <YAxis
            tickFormatter={formatCompact}
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
            axisLine={false}
            tickLine={false}
            allowDecimals={false}
          />
          <Tooltip
            cursor={{ fill: 'var(--surface-soft)' }}
            content={
              <TimelineTooltip
                metric={metric}
                granularity={granularity}
                grouping={grouping}
                series={timeline.series}
                showTrend={showTrend}
                rollingWindow={timeline.rollingWindow}
              />
            }
          />

          {grouping !== 'all' ? (
            timeline.series.map((item, index) => {
              const isTop = index === timeline.series.length - 1
              return (
                <Bar
                  key={item.id}
                  dataKey={item.dataKey}
                  name={item.name}
                  stackId="groups"
                  fill={item.color}
                  maxBarSize={granularityInfo.maxBarSize}
                  radius={timeline.series.length === 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                  isAnimationActive={false}
                >
                  {isTop && timeline.hasCap && (
                    <LabelList
                      dataKey="capped_total"
                      position="top"
                      formatter={value => value ? `↑ ${formatCompact(Number(value))}` : ''}
                    />
                  )}
                </Bar>
              )
            })
          ) : metric === 'lines' ? (
            <>
              <Bar dataKey="chart_added" name="Added" stackId="impact" fill="var(--added)" maxBarSize={granularityInfo.maxBarSize} isAnimationActive={false} />
              <Bar dataKey="chart_updated" name="Updated" stackId="impact" fill="var(--updated)" maxBarSize={granularityInfo.maxBarSize} isAnimationActive={false} />
              <Bar
                dataKey="chart_deleted"
                name="Deleted"
                stackId="impact"
                fill="var(--deleted)"
                radius={[4, 4, 0, 0]}
                maxBarSize={granularityInfo.maxBarSize}
                isAnimationActive={false}
              >
                {timeline.hasCap && (
                  <LabelList
                    dataKey="capped_total"
                    position="top"
                    formatter={value => value ? `↑ ${formatCompact(Number(value))}` : ''}
                  />
                )}
              </Bar>
            </>
          ) : (
            <Bar
              dataKey="chart_total"
              name={metricInfo.title}
              fill={metric === 'prs' ? 'var(--blue)' : 'var(--accent)'}
              radius={[3, 3, 0, 0]}
              maxBarSize={granularityInfo.maxBarSize}
              isAnimationActive={false}
            />
          )}

          {showTrend && timeline.total > 0 && (
            <Line
              type="monotone"
              dataKey="chart_rolling_avg"
              name={`${timeline.rollingWindow}-${granularityInfo.singular} avg`}
              stroke="var(--text)"
              strokeWidth={2}
              strokeOpacity={0.72}
              strokeDasharray="4 3"
              dot={false}
              activeDot={{ r: 3.5 }}
              isAnimationActive={false}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>

      {timeline.total === 0 ? (
        <p className="comparison-note">
          No {metricInfo.noun} in this selection. All {formatNumber(timeline.buckets.length)} {timeline.buckets.length === 1 ? granularityInfo.singular : granularityInfo.noun} are shown.
        </p>
      ) : metric === 'lines' ? (
        <p className="chart-footnote">
          {timeline.hasCap ? `↑ Capped at the 95th-percentile scale (${formatCompact(timeline.ceiling)}); labels and tooltips show actual totals. ` : ''}
          * {data.line_metric_note}
        </p>
      ) : metric === 'prs' ? (
        <p className="chart-footnote">
          Merged pull requests recorded from commit history (<code>Merge pull request #N</code> and <code>(#N)</code> subjects).
        </p>
      ) : null}
    </ChartContainer>
  )
}
