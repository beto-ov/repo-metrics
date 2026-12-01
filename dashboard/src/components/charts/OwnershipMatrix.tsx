import { useMemo, useState } from 'react'
import type { ActivityRow, MetricsData } from '../../types/metrics'
import { personColorMap, STATIC_COLORS } from '../../utils/colors'
import { formatContributions } from '../../utils/contributions'
import { formatCompact, formatNumber } from '../../utils/formatters'
import { ChartContainer } from '../shared/ChartContainer'

type MatrixMetric = 'contributions' | 'commits' | 'prs'

const METRICS: { key: MatrixMetric; label: string; noun: string }[] = [
  { key: 'contributions', label: 'Points', noun: 'contribution points' },
  { key: 'commits', label: 'Commits', noun: 'commits' },
  { key: 'prs', label: 'PRs', noun: 'merged PRs' },
]

interface Props {
  rows: ActivityRow[]
  data: MetricsData
  selectedRepos?: string[]
  selectedPeople?: string[]
  onToggleRepo?: (repoId: string) => void
  onTogglePerson?: (personId: string) => void
}

function formatCellValue(value: number, metric: MatrixMetric): string {
  if (value <= 0) return '—'
  if (metric === 'contributions') return formatContributions(value)
  if (value >= 1000) return formatCompact(value)
  return formatNumber(value)
}

export function OwnershipMatrix({
  rows,
  data,
  selectedRepos = [],
  selectedPeople = [],
  onToggleRepo,
  onTogglePerson,
}: Props) {
  const [metric, setMetric] = useState<MatrixMetric>('contributions')
  const selectedRepoSet = useMemo(() => new Set(selectedRepos), [selectedRepos])
  const selectedPersonSet = useMemo(() => new Set(selectedPeople), [selectedPeople])

  const matrix = useMemo(() => {
    const repoTotals = new Map<string, number>()
    const personTotals = new Map<string, number>()
    const cells = new Map<string, number>()

    for (const row of rows) {
      const value = row[metric]
      if (value <= 0) continue
      repoTotals.set(row.repo, (repoTotals.get(row.repo) ?? 0) + value)
      personTotals.set(row.person, (personTotals.get(row.person) ?? 0) + value)
      const key = `${row.repo}\u0000${row.person}`
      cells.set(key, (cells.get(key) ?? 0) + value)
    }

    const peopleById = new Map(data.people.map(person => [person.id, person]))
    const colors = personColorMap(data.people)

    const columns = [...personTotals.entries()]
      .sort(([, left], [, right]) => right - left)
      .slice(0, 8)
      .map(([id, total], index) => ({
        id,
        name: peopleById.get(id)?.name ?? id,
        isBot: peopleById.get(id)?.kind === 'automation',
        color: colors.get(id) ?? STATIC_COLORS[index % STATIC_COLORS.length],
        total,
      }))

    const repoRows = [...repoTotals.entries()]
      .sort(([, left], [, right]) => right - left)
      .map(([repoId, total]) => {
        const values = columns.map(col => cells.get(`${repoId}\u0000${col.id}`) ?? 0)
        // Bus-factor concentration based on human contributors where available.
        let topShare = 0
        let activeContributors = 0
        for (const [personId] of personTotals.entries()) {
          const val = cells.get(`${repoId}\u0000${personId}`) ?? 0
          if (val <= 0) continue
          activeContributors += 1
          const share = total > 0 ? (val / total) * 100 : 0
          if (share > topShare) topShare = share
        }
        const risk: 'sole' | 'concentrated' | 'shared' =
          topShare >= 80 ? 'sole' : topShare >= 60 ? 'concentrated' : 'shared'
        return {
          id: repoId,
          name: data.repos[repoId]?.display_name ?? repoId,
          total,
          values,
          topShare,
          activeContributors,
          risk,
        }
      })

    const soleOwnedCount = repoRows.filter(repo => repo.risk === 'sole').length
    return { columns, repoRows, soleOwnedCount }
  }, [rows, data, metric])

  const action = (
    <div className="metric-switcher" role="group" aria-label="Ownership metric">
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
      eyebrow="OWNERSHIP & BUS FACTOR"
      title="Product ownership matrix"
      description={`Who contributes where across active repositories. Cells are shaded by each contributor's share of that repository. ${matrix.soleOwnedCount > 0 ? `${matrix.soleOwnedCount} of ${matrix.repoRows.length} repos have ≥80% concentration in one contributor.` : ''}`}
      action={action}
      isEmpty={matrix.repoRows.length === 0 || matrix.columns.length === 0}
      className="ownership-panel"
    >
      <div className="table-scroll">
        <table className="ownership-table">
          <thead>
            <tr>
              <th>Repository</th>
              {matrix.columns.map(col => {
                const isSelected = selectedPersonSet.has(col.id)
                return (
                  <th key={col.id}>
                    <button
                      type="button"
                      className={`ownership-col-btn ${isSelected ? 'is-filtered' : ''}`}
                      onClick={() => onTogglePerson?.(col.id)}
                      title={`Filter by ${col.name}`}
                    >
                      <i style={{ background: col.color }} aria-hidden="true" />
                      <span>{col.name}</span>
                    </button>
                  </th>
                )
              })}
              <th>Concentration</th>
            </tr>
          </thead>
          <tbody>
            {matrix.repoRows.map(repo => {
              const isSelected = selectedRepoSet.has(repo.id)
              return (
                <tr key={repo.id} className={isSelected ? 'is-filtered' : ''}>
                  <td>
                    <button
                      type="button"
                      className="ownership-row-btn"
                      onClick={() => onToggleRepo?.(repo.id)}
                      title={`Filter by ${repo.name}`}
                    >
                      <strong>{repo.name}</strong>
                      <small>{formatCellValue(repo.total, metric)}</small>
                    </button>
                  </td>
                  {repo.values.map((value, colIndex) => {
                    const col = matrix.columns[colIndex]
                    const share = repo.total > 0 ? (value / repo.total) * 100 : 0
                    const intensity = value > 0 ? Math.min(82, Math.max(12, Math.round(share * 0.85))) : 0
                    return (
                      <td
                        key={col.id}
                        className={`ownership-cell ${value > 0 ? 'has-value' : 'is-empty'}`}
                        style={value > 0 ? { background: `color-mix(in srgb, ${col.color} ${intensity}%, var(--surface-soft))` } : undefined}
                        title={value > 0 ? `${col.name} in ${repo.name}: ${formatNumber(Math.round(value))} (${share.toFixed(1)}%)` : `${col.name}: no activity in ${repo.name}`}
                      >
                        <span className={share >= 55 ? 'cell-strong' : ''}>{formatCellValue(value, metric)}</span>
                        {value > 0 && <small>{share.toFixed(0)}%</small>}
                      </td>
                    )
                  })}
                  <td className="ownership-risk-cell">
                    <span className={`risk-badge risk-${repo.risk}`}>
                      {repo.risk === 'sole' ? 'Sole ≥80%' : repo.risk === 'concentrated' ? 'Lead 60%+' : `Shared (${repo.activeContributors})`}
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </ChartContainer>
  )
}
