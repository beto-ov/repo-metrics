import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { CommitRecord, HourlyMetrics } from '../../types/metrics'
import { getHourlyData } from '../../utils/dataTransformers'
import { formatCompact, formatNumber } from '../../utils/formatters'
import { AUTHOR_LOCAL, getTimezoneOption } from '../../utils/timezones'
import { TimezoneSelect } from '../filters/TimezoneSelect'
import { ChartContainer } from '../shared/ChartContainer'

interface HourlySlice extends HourlyMetrics {
  share: number
  peak: boolean
}

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

function HourlyTooltip({ active, payload }: { active?: boolean; payload?: { payload: HourlySlice }[] }) {
  const slot = active ? payload?.[0]?.payload : undefined
  if (!slot) return null
  return (
    <div className="share-tooltip">
      <strong>{formatHour(slot.hour)}–{formatHour((slot.hour + 1) % 24)}</strong>
      <span>{formatNumber(slot.commits)} commits · {slot.share.toFixed(1)}% of the day</span>
      <span>{formatCompact(slot.changed_lines)} lines changed</span>
    </div>
  )
}

export function HourlyActivity({ commits, commitsLoading = false }: { commits: CommitRecord[]; commitsLoading?: boolean }) {
  const [timezone, setTimezone] = useState(AUTHOR_LOCAL)
  const data = useMemo(() => getHourlyData(commits, timezone), [commits, timezone])
  const option = getTimezoneOption(timezone)
  const { slices, total, peak, activeHours } = useMemo(() => {
    const sum = data.reduce((carry, item) => carry + item.commits, 0)
    const busiest = [...data].sort((left, right) => right.commits - left.commits)[0]
    return {
      total: sum,
      peak: busiest,
      activeHours: data.filter(item => item.commits > 0).length,
      slices: data.map(item => ({
        ...item,
        share: sum > 0 ? (item.commits / sum) * 100 : 0,
        peak: busiest ? item.hour === busiest.hour && item.commits > 0 : false,
      })),
    }
  }, [data])

  const action = (
    <div className="hourly-action">
      <TimezoneSelect id="hourly-timezone" value={timezone} onChange={setTimezone} />
      {peak && peak.commits > 0 && (
        <div className="hourly-peak">
          <span>Peak hour</span>
          <strong>{formatHour(peak.hour)}</strong>
          <small>{formatNumber(peak.commits)} commits · {((peak.commits / total) * 100).toFixed(1)}% of the day</small>
        </div>
      )}
    </div>
  )

  return (
    <ChartContainer
      eyebrow="24-HOUR CADENCE"
      title="Contribution by hour"
      description={`Commit volume across the 24-hour clock, inside the current filters. ${option.zone ? `Every commit is converted to ${option.label} time (${option.detail}), so a team spread across zones shares one axis.` : 'Each commit keeps the clock its author recorded, so a traveller\u2019s hours move with them.'} ${activeHours} of 24 hours carry activity.`}
      action={action}
      isEmpty={!commitsLoading && total === 0}
      className="hourly-panel"
    >
      {commitsLoading && total === 0 ? (
        <div className="empty-state">
          <span className="empty-state-mark" aria-hidden="true">···</span>
          Loading commit timestamps…
        </div>
      ) : (
      <ResponsiveContainer width="100%" height={290}>
        <BarChart data={slices} margin={{ top: 16, right: 8, left: -24, bottom: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis
            dataKey="hour"
            tickFormatter={hour => Number(hour) % 3 === 0 ? formatHour(Number(hour)) : ''}
            tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
            axisLine={false}
            tickLine={false}
            interval={0}
          />
          <YAxis tickFormatter={formatCompact} tick={{ fontSize: 10, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} allowDecimals={false} />
          <Tooltip cursor={{ fill: 'var(--surface-soft)' }} content={<HourlyTooltip />} />
          <Bar dataKey="commits" name="Commits" radius={[5, 5, 0, 0]} maxBarSize={34} isAnimationActive={false}>
            {slices.map(slot => (
              <Cell key={slot.hour} fill={slot.peak ? 'var(--accent-bright)' : 'var(--accent)'} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      )}
    </ChartContainer>
  )
}
