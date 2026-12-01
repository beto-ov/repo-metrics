import { useMemo, useState } from 'react'
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import type { NamedMetrics, Person, RepoData } from '../../types/metrics'
import { personColorMap, STATIC_COLORS } from '../../utils/colors'
import { formatContributions } from '../../utils/contributions'
import { formatCompact, formatNumber } from '../../utils/formatters'
import { ChartContainer } from '../shared/ChartContainer'

type ShareMetric = 'contributions' | 'commits' | 'changed_lines'

const METRICS: { key: ShareMetric; label: string; noun: string }[] = [
  { key: 'contributions', label: 'Contributions', noun: 'contribution points' },
  { key: 'commits', label: 'Commits', noun: 'commits' },
  { key: 'changed_lines', label: 'Lines', noun: 'lines' },
]

function formatShareValue(value: number, metric: ShareMetric): string {
  return metric === 'contributions' ? formatContributions(value) : formatCompact(value)
}

const OTHERS_ID = '__others__'
const OTHERS_COLOR = 'var(--border-strong)'

interface Slice {
  id: string
  name: string
  value: number
  share: number
  color: string
  automation: boolean
}

function buildSlices(
  data: NamedMetrics[],
  palette: Map<string, string>,
  kinds: Map<string, Person['kind']>,
  metric: ShareMetric,
  maxSlices: number,
) {
  const ranked = data.filter(person => person[metric] > 0).sort((left, right) => right[metric] - left[metric])
  const total = ranked.reduce((sum, person) => sum + person[metric], 0)
  const share = (value: number) => (total > 0 ? (value / total) * 100 : 0)
  const slices: Slice[] = ranked.slice(0, maxSlices).map(person => ({
    id: person.id,
    name: person.name,
    value: person[metric],
    share: share(person[metric]),
    color: palette.get(person.id) ?? STATIC_COLORS[0],
    automation: kinds.get(person.id) === 'automation',
  }))
  const rest = ranked.slice(maxSlices)
  if (rest.length > 0) {
    const value = rest.reduce((sum, person) => sum + person[metric], 0)
    slices.push({ id: OTHERS_ID, name: `${rest.length} more`, value, share: share(value), color: OTHERS_COLOR, automation: false })
  }
  return { slices, total, contributors: ranked.length }
}

function ShareTooltip({ active, payload, noun }: { active?: boolean; payload?: { payload: Slice }[]; noun: string }) {
  const slice = active ? payload?.[0]?.payload : undefined
  if (!slice) return null
  return (
    <div className="share-tooltip">
      <strong>{slice.name}</strong>
      <span>{formatNumber(Math.round(slice.value))} {noun}</span>
      <span>{slice.share.toFixed(1)}% of the selection</span>
    </div>
  )
}

function ShareDonut({ slices, total, noun, caption, metric }: { slices: Slice[]; total: number; noun: string; caption: string; metric: ShareMetric }) {
  return (
    <div className="share-donut">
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
          >
            {slices.map(slice => <Cell key={slice.id} fill={slice.color} />)}
          </Pie>
          <Tooltip content={<ShareTooltip noun={noun} />} />
        </PieChart>
      </ResponsiveContainer>
      <div className="share-donut-center">
        <strong>{formatShareValue(total, metric)}</strong>
        <span>{caption}</span>
      </div>
    </div>
  )
}

export function ContributorShare({ data, people }: { data: NamedMetrics[]; people: Person[] }) {
  const [metric, setMetric] = useState<ShareMetric>('contributions')
  const noun = METRICS.find(item => item.key === metric)?.noun ?? 'commits'
  const { slices, total, contributors } = useMemo(
    () => buildSlices(data, personColorMap(people), new Map(people.map(person => [person.id, person.kind])), metric, 8),
    [data, people, metric],
  )
  const leader = slices[0]

  const action = (
    <div className="metric-switcher" role="group" aria-label="Share metric">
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
      eyebrow="CONTRIBUTION SHARE"
      title="Share of contribution"
      description={`How ${formatNumber(contributors)} contributors split the ${noun} inside the current filters. Aliases are rolled up into one person.`}
      action={action}
      isEmpty={total === 0}
      className="share-panel"
    >
      <div className="share-layout">
        <ShareDonut slices={slices} total={total} noun={noun} caption={noun} metric={metric} />
        <div>
          {leader && <p className="share-lead">{leader.name} leads with <strong>{leader.share.toFixed(1)}%</strong> of all {noun}.</p>}
          <ol className="share-legend">
            {slices.map(slice => (
              <li key={slice.id}>
                <i style={{ background: slice.color }} aria-hidden="true" />
                <span className="share-name">{slice.name}{slice.automation && <em>bot</em>}</span>
                <span className="share-value">
                  <strong>{slice.share.toFixed(1)}%</strong>
                  <small>{formatShareValue(slice.value, metric)}</small>
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </ChartContainer>
  )
}

export function ContributorShareCompact({ data, people, metric = 'contributions' }: { data: NamedMetrics[]; people: Person[]; metric?: ShareMetric }) {
  const noun = METRICS.find(item => item.key === metric)?.noun ?? 'commits'
  const { slices, total } = useMemo(
    () => buildSlices(data, personColorMap(people), new Map(people.map(person => [person.id, person.kind])), metric, 5),
    [data, people, metric],
  )
  if (total === 0) return null
  return (
    <div className="share-compact">
      <ShareDonut slices={slices} total={total} noun={noun} caption={noun} metric={metric} />
      <ul className="share-compact-legend">
        {slices.map(slice => (
          <li key={slice.id}>
            <i style={{ background: slice.color }} aria-hidden="true" />
            <span>{slice.name}</span>
            <strong>{slice.share.toFixed(0)}%</strong>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function RepositoryShareCompact({
  data,
  repos,
  metric = 'contributions',
}: {
  data: NamedMetrics[]
  repos: Record<string, RepoData>
  metric?: ShareMetric
}) {
  const noun = METRICS.find(item => item.key === metric)?.noun ?? 'contribution points'
  const { slices, total } = useMemo(() => {
    const order = Object.keys(repos).sort()
    const palette = new Map(order.map((id, index) => [id, STATIC_COLORS[index % STATIC_COLORS.length]]))
    return buildSlices(data, palette, new Map(), metric, 6)
  }, [data, repos, metric])
  if (total === 0) return null
  return (
    <div className="share-compact">
      <ShareDonut slices={slices} total={total} noun={noun} caption={noun} metric={metric} />
      <ul className="share-compact-legend">
        {slices.map(slice => (
          <li key={slice.id}>
            <i style={{ background: slice.color }} aria-hidden="true" />
            <span>{slice.name}</span>
            <strong>{slice.share.toFixed(0)}%</strong>
          </li>
        ))}
      </ul>
    </div>
  )
}
