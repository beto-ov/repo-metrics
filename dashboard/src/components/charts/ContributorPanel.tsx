import { useMemo, useState } from 'react'
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import type { NamedMetrics, Person } from '../../types/metrics'
import { personColorMap, STATIC_COLORS } from '../../utils/colors'
import { formatContributions } from '../../utils/contributions'
import { formatCompact, formatNumber } from '../../utils/formatters'
import { ChartContainer } from '../shared/ChartContainer'

type MixMetric = 'contributions' | 'commits' | 'prs' | 'changed_lines'

const METRICS: { key: MixMetric; label: string; noun: string; unit: string }[] = [
  { key: 'contributions', label: 'Points', noun: 'contribution points', unit: 'pts' },
  { key: 'commits', label: 'Commits', noun: 'commits', unit: 'commits' },
  { key: 'prs', label: 'PRs', noun: 'merged PRs', unit: 'PRs' },
  { key: 'changed_lines', label: 'Lines', noun: 'changed lines', unit: 'lines' },
]

interface Slice {
  id: string
  name: string
  value: number
  share: number
  color: string
  automation: boolean
}

function formatMixValue(value: number, metric: MixMetric): string {
  if (metric === 'contributions') return formatContributions(value)
  if (metric === 'changed_lines') return formatCompact(value)
  return formatNumber(value)
}

function DonutTooltip({ active, payload, noun }: { active?: boolean; payload?: { payload: Slice }[]; noun: string }) {
  const slice = active ? payload?.[0]?.payload : undefined
  if (!slice) return null
  return (
    <div className="share-tooltip">
      <strong>{slice.name}</strong>
      <span>{formatNumber(Math.round(slice.value))} {noun}</span>
      <span>{slice.share.toFixed(1)}% of selection</span>
    </div>
  )
}

interface Props {
  data: NamedMetrics[]
  people: Person[]
  selectedPeople?: string[]
  onTogglePerson?: (personId: string) => void
}

export function ContributorPanel({ data, people, selectedPeople = [], onTogglePerson }: Props) {
  const [metric, setMetric] = useState<MixMetric>('contributions')
  const metricInfo = METRICS.find(item => item.key === metric) ?? METRICS[0]
  const selectedSet = useMemo(() => new Set(selectedPeople), [selectedPeople])

  const { ranked, total, max, slices, peopleById, colors } = useMemo(() => {
    const byId = new Map(people.map(person => [person.id, person]))
    const palette = personColorMap(people)
    const sorted = [...data]
      .filter(person => person[metric] > 0)
      .sort((left, right) => right[metric] - left[metric])
    const sum = sorted.reduce((acc, item) => acc + item[metric], 0)
    const top = Math.max(1, sorted[0]?.[metric] ?? 0)
    const chartSlices: Slice[] = sorted.slice(0, 8).map((person, index) => ({
      id: person.id,
      name: person.name,
      value: person[metric],
      share: sum > 0 ? (person[metric] / sum) * 100 : 0,
      color: palette.get(person.id) ?? STATIC_COLORS[index % STATIC_COLORS.length],
      automation: byId.get(person.id)?.kind === 'automation',
    }))
    const rest = sorted.slice(8)
    if (rest.length > 0) {
      const restVal = rest.reduce((acc, item) => acc + item[metric], 0)
      chartSlices.push({
        id: '__other__',
        name: `${rest.length} more`,
        value: restVal,
        share: sum > 0 ? (restVal / sum) * 100 : 0,
        color: 'var(--border-strong)',
        automation: false,
      })
    }
    return { ranked: sorted, total: sum, max: top, slices: chartSlices, peopleById: byId, colors: palette }
  }, [data, people, metric])

  const action = (
    <div className="metric-switcher" role="group" aria-label="Contributor metric">
      {METRICS.map(item => (
        <button
          key={item.key}
          type="button"
          className={metric === item.key ? 'active' : ''}
          aria-pressed={metric === item.key}
          onClick={() => setMetric(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )

  return (
    <ChartContainer
      eyebrow="TEAM SHARE"
      title="Contribution mix"
      description={onTogglePerson ? 'Share and ranking by contributor. Click a person to filter the dashboard.' : 'Share and ranking by contributor.'}
      action={action}
      isEmpty={ranked.length === 0}
      className="contributor-panel"
    >
      <div className="contributor-donut-summary">
        <div className="share-donut contributor-donut">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={slices}
                dataKey="value"
                nameKey="name"
                innerRadius="60%"
                outerRadius="92%"
                paddingAngle={1.4}
                stroke="var(--surface)"
                strokeWidth={2}
                minAngle={2}
                isAnimationActive={false}
              >
                {slices.map(slice => <Cell key={slice.id} fill={slice.color} />)}
              </Pie>
              <Tooltip content={<DonutTooltip noun={metricInfo.noun} />} />
            </PieChart>
          </ResponsiveContainer>
          <div className="share-donut-center">
            <strong>{formatMixValue(total, metric)}</strong>
            <span>{metricInfo.unit}</span>
          </div>
        </div>
        {slices[0] && (
          <p className="contributor-lead">
            <strong>{slices[0].name}</strong> leads with <strong>{slices[0].share.toFixed(1)}%</strong> of {metricInfo.noun} across {ranked.length} active contributor{ranked.length === 1 ? '' : 's'}.
          </p>
        )}
      </div>

      <div className="contributor-list">
        {ranked.slice(0, 12).map((person, index) => {
          const profile = peopleById.get(person.id)
          const share = total > 0 ? (person[metric] / total) * 100 : 0
          const color = colors.get(person.id) ?? STATIC_COLORS[index % STATIC_COLORS.length]
          const isSelected = selectedSet.has(person.id)
          return (
            <button
              type="button"
              className={`contributor-row interactive-row ${isSelected ? 'is-filtered' : ''}`}
              key={person.id}
              onClick={() => onTogglePerson?.(person.id)}
              title={onTogglePerson ? (isSelected ? `Remove ${person.name} filter` : `Filter dashboard by ${person.name}`) : undefined}
            >
              <span className="rank">{String(index + 1).padStart(2, '0')}</span>
              <span
                className={`person-avatar ${profile?.kind === 'automation' ? 'automation' : ''}`}
                style={{ boxShadow: `inset 0 0 0 2px ${color}` }}
              >
                {person.name.slice(0, 2).toUpperCase()}
              </span>
              <div className="person-info">
                <div>
                  <strong>{person.name}{profile?.kind === 'automation' ? ' · bot' : ''}</strong>
                  <span>{formatNumber(person.commits)} commits · {formatNumber(person.prs)} PRs</span>
                </div>
                <div className="person-bar">
                  <i style={{ width: `${(person[metric] / max) * 100}%`, background: color }} />
                </div>
              </div>
              <span className="person-lines">
                {formatMixValue(person[metric], metric)}
                <small>{share.toFixed(1)}%</small>
              </span>
            </button>
          )
        })}
      </div>
    </ChartContainer>
  )
}
