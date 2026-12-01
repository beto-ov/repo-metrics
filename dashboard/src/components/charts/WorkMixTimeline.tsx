import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { ActivityRow, CommitType, DateRange } from '../../types/metrics'
import { formatCompact, formatDate, formatMonthLabel, formatNumber, formatWeekLabel } from '../../utils/formatters'
import { buildWorkMix, type MixBucket, type MixGranularity, type MixScale } from '../../utils/timeline'
import { ChartContainer } from '../shared/ChartContainer'

interface IntentConfig {
  key: CommitType
  label: string
  color: string
}

const INTENTS: IntentConfig[] = [
  { key: 'feature', label: 'Features', color: 'var(--accent)' },
  { key: 'fix', label: 'Fixes', color: 'var(--deleted)' },
  { key: 'refactor', label: 'Refactors', color: 'var(--updated)' },
  { key: 'test', label: 'Tests', color: 'var(--blue)' },
  { key: 'docs', label: 'Docs', color: '#8b77d6' },
  { key: 'chore', label: 'Chores / CI', color: '#6f8b82' },
  { key: 'other', label: 'Other', color: 'var(--border-strong)' },
]

function WorkMixTooltip({ active, payload, granularity }: { active?: boolean; payload?: { payload?: MixBucket }[]; granularity: MixGranularity }) {
  const row = active ? payload?.[0]?.payload : undefined
  if (!row) return null
  const label = granularity === 'month' ? formatMonthLabel(row.period, true) : `Week of ${formatDate(row.period)}`
  const activeIntents = INTENTS.filter(item => row.counts[item.key] > 0)

  return (
    <div className="timeline-tooltip">
      <div className="timeline-tooltip-head">
        <strong>{label}</strong>
        <span>{formatNumber(row.total)} commits</span>
      </div>
      {activeIntents.length > 0 && (
        <ul className="timeline-tooltip-list">
          {activeIntents.map(intent => {
            const count = row.counts[intent.key]
            const pct = row.total > 0 ? (count / row.total) * 100 : 0
            return (
              <li key={intent.key}>
                <i style={{ background: intent.color }} />
                <span>{intent.label}</span>
                <strong>{formatNumber(count)}</strong>
                <small>{pct.toFixed(0)}%</small>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function WorkMixTimeline({ rows, dateRange }: { rows: ActivityRow[]; dateRange: DateRange }) {
  const [granularity, setGranularity] = useState<MixGranularity>('week')
  const [scale, setScale] = useState<MixScale>('percent')

  const { buckets, overall, grandTotal } = useMemo(
    () => buildWorkMix(rows, dateRange, granularity, scale),
    [rows, dateRange, granularity, scale],
  )

  const featurePct = grandTotal > 0 ? (overall.feature / grandTotal) * 100 : 0
  const fixPct = grandTotal > 0 ? (overall.fix / grandTotal) * 100 : 0
  const refactorTestPct = grandTotal > 0 ? ((overall.refactor + overall.test) / grandTotal) * 100 : 0

  const controls = (
    <div className="comparison-controls">
      <div className="metric-switcher" aria-label="Work mix period">
        <button type="button" className={granularity === 'week' ? 'active' : ''} onClick={() => setGranularity('week')}>Week</button>
        <button type="button" className={granularity === 'month' ? 'active' : ''} onClick={() => setGranularity('month')}>Month</button>
      </div>
      <div className="metric-switcher" aria-label="Work mix scale">
        <button type="button" className={scale === 'percent' ? 'active' : ''} onClick={() => setScale('percent')}>% share</button>
        <button type="button" className={scale === 'count' ? 'active' : ''} onClick={() => setScale('count')}>Count</button>
      </div>
    </div>
  )

  return (
    <ChartContainer
      eyebrow="WORK MIX OVER TIME"
      title="Feature vs. fix balance"
      description="How commit intent evolves over time. Watch whether bug fixes or chores are crowding out feature work."
      action={controls}
      isEmpty={grandTotal === 0}
      className="work-mix-panel"
    >
      <div className="timeline-meta-row">
        <dl className="daily-commits-stats">
          <div><dt>Features</dt><dd>{featurePct.toFixed(1)}%</dd></div>
          <div><dt>Fixes</dt><dd>{fixPct.toFixed(1)}%</dd></div>
          <div><dt>Refactor + Test</dt><dd>{refactorTestPct.toFixed(1)}%</dd></div>
        </dl>
        <div className="chart-legend">
          {INTENTS.map(intent => (
            <span key={intent.key}>
              <i style={{ background: intent.color }} />
              {intent.label}
            </span>
          ))}
        </div>
      </div>

      <ResponsiveContainer width="100%" height={290}>
        <BarChart data={buckets} margin={{ top: 12, right: 8, left: -18, bottom: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis
            dataKey="period"
            tickFormatter={value => granularity === 'month' ? formatMonthLabel(String(value)) : formatWeekLabel(String(value))}
            tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
            axisLine={false}
            tickLine={false}
            minTickGap={granularity === 'month' ? 18 : 24}
          />
          <YAxis
            domain={scale === 'percent' ? [0, 100] : ['auto', 'auto']}
            tickFormatter={value => scale === 'percent' ? `${value}%` : formatCompact(Number(value))}
            tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
            axisLine={false}
            tickLine={false}
            allowDecimals={false}
          />
          <Tooltip cursor={{ fill: 'var(--surface-soft)' }} content={<WorkMixTooltip granularity={granularity} />} />
          {INTENTS.map(intent => (
            <Bar
              key={intent.key}
              dataKey={`plot_${intent.key}`}
              name={intent.label}
              stackId="intent"
              fill={intent.color}
              maxBarSize={granularity === 'month' ? 56 : 40}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartContainer>
  )
}
