import type { NamedMetrics, RepoData } from '../../types/metrics'
import { formatContributions } from '../../utils/contributions'
import { formatCompact, formatNumber } from '../../utils/formatters'
import { ChartContainer } from '../shared/ChartContainer'

interface Props {
  data: NamedMetrics[]
  repos: Record<string, RepoData>
  selectedRepos?: string[]
  onToggleRepo?: (repoId: string) => void
}

export function RepositoryTable({ data, repos, selectedRepos = [], onToggleRepo }: Props) {
  const maxContributions = Math.max(1, ...data.map(repo => repo.contributions))
  const selectedSet = new Set(selectedRepos)
  return (
    <ChartContainer
      eyebrow="REPOSITORIES"
      title="Where the work landed"
      description={onToggleRepo ? 'Ranked by contribution points. Click any repository to filter the dashboard.' : 'Ranked by contribution points.'}
      isEmpty={data.length === 0}
      className="repository-panel"
    >
      <div className="table-scroll">
        <table className="metrics-table">
          <thead>
            <tr>
              <th>Repository</th>
              <th>Points</th>
              <th>Commits</th>
              <th>PRs</th>
              <th>Added</th>
              <th>Updated*</th>
              <th>Deleted</th>
              <th>Files</th>
            </tr>
          </thead>
          <tbody>
            {data.map(repo => {
              const isSelected = selectedSet.has(repo.id)
              return (
                <tr
                  key={repo.id}
                  className={`${onToggleRepo ? 'clickable-table-row' : ''} ${isSelected ? 'is-filtered' : ''}`}
                  onClick={() => onToggleRepo?.(repo.id)}
                  title={onToggleRepo ? (isSelected ? `Remove ${repo.name} filter` : `Filter dashboard by ${repo.name}`) : undefined}
                >
                  <td>
                    <div className="repo-name-row">
                      <span className="repo-initial">{repo.name.slice(0, 2).toUpperCase()}</span>
                      <span>
                        <strong>{repo.name}</strong>
                        <small>{repos[repo.id]?.github.owner ? `${repos[repo.id].github.owner}/${repos[repo.id].github.name}` : repo.id}</small>
                      </span>
                    </div>
                    <div className="repo-progress"><i style={{ width: `${(repo.contributions / maxContributions) * 100}%` }} /></div>
                  </td>
                  <td className="primary-number">{formatContributions(repo.contributions)}</td>
                  <td>{formatNumber(repo.commits)}</td>
                  <td>{formatNumber(repo.prs)}</td>
                  <td className="added-number">+{formatCompact(repo.lines_added)}</td>
                  <td className="updated-number">~{formatCompact(repo.updated_lines)}</td>
                  <td className="deleted-number">−{formatCompact(repo.lines_deleted)}</td>
                  <td>{formatCompact(repo.files_changed)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </ChartContainer>
  )
}
