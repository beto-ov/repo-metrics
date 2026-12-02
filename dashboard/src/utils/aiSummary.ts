import type {
  AISummaryCommit,
  AISummaryDetail,
  AISummaryResponse,
  AISummaryScope,
  AISummaryTopic,
  AISummaryViewMode,
} from '../types/aiSummary'
import type { MetricsData } from '../types/metrics'
import { formatDate } from './formatters'

export interface MemberTopicItem {
  topicId: string
  title: string
  summary: string
  role: string
  category: AISummaryTopic['category']
  repos: string[]
  commitCount: number
  changedLines: number
  details: AISummaryDetail[]
  commits: AISummaryCommit[]
  collaborators: string[]
}

export interface MemberTopicGroup {
  personId: string
  name: string
  totalCommits: number
  signalCommits: number
  repos: string[]
  topics: MemberTopicItem[]
}

export interface ScopePreviewMember {
  id: string
  name: string
  commits: number
  repos: number
}

export interface ScopePreview {
  totalCommits: number
  activeRepos: number
  members: ScopePreviewMember[]
}

export function buildScopeCacheKey(scope: AISummaryScope, dataGeneratedAt: string): string {
  const peopleKey = [...scope.people].sort().join(',')
  const reposKey = [...scope.repos].sort().join(',')
  return `${dataGeneratedAt}|${scope.from}|${scope.to}|${peopleKey}|${reposKey}|${scope.includeAutomation ? '1' : '0'}`
}

export function computeScopePreview(data: MetricsData, scope: AISummaryScope): ScopePreview {
  const automationIds = new Set(data.people.filter(p => p.kind === 'automation').map(p => p.id))
  const nameById = new Map(data.people.map(p => [p.id, p.name]))
  const peopleFilter = new Set(scope.people)
  const repoFilter = new Set(scope.repos)

  const repoSet = new Set<string>()
  const memberStats = new Map<string, { commits: number; repos: Set<string> }>()
  let totalCommits = 0

  for (const row of data.activity) {
    if (row.date < scope.from || row.date > scope.to) continue
    if (repoFilter.size > 0 && !repoFilter.has(row.repo)) continue
    if (peopleFilter.size > 0) {
      if (!peopleFilter.has(row.person)) continue
    } else if (!scope.includeAutomation && automationIds.has(row.person)) {
      continue
    }
    if (row.commits <= 0) continue

    totalCommits += row.commits
    repoSet.add(row.repo)
    const entry = memberStats.get(row.person) ?? { commits: 0, repos: new Set<string>() }
    entry.commits += row.commits
    entry.repos.add(row.repo)
    memberStats.set(row.person, entry)
  }

  const members: ScopePreviewMember[] = [...memberStats.entries()]
    .map(([id, stat]) => ({
      id,
      name: nameById.get(id) ?? id,
      commits: stat.commits,
      repos: stat.repos.size,
    }))
    .sort((a, b) => b.commits - a.commits)

  return {
    totalCommits,
    activeRepos: repoSet.size,
    members,
  }
}

export function groupTopicsByMember(response: AISummaryResponse, data: MetricsData): MemberTopicGroup[] {
  const nameById = new Map(data.people.map(p => [p.id, p.name]))
  const statById = new Map(response.stats.people.map(p => [p.id, p]))
  const groups = new Map<string, MemberTopicGroup>()

  for (const stat of response.stats.people) {
    groups.set(stat.id, {
      personId: stat.id,
      name: stat.name || nameById.get(stat.id) || stat.id,
      totalCommits: stat.total_commits,
      signalCommits: stat.signal_commits,
      repos: stat.repos,
      topics: [],
    })
  }

  for (const topic of response.topics) {
    for (const contributor of topic.contributors) {
      const personId = contributor.person
      let group = groups.get(personId)
      if (!group) {
        const fallbackStat = statById.get(personId)
        group = {
          personId,
          name: fallbackStat?.name || nameById.get(personId) || personId,
          totalCommits: fallbackStat?.total_commits ?? contributor.commit_count,
          signalCommits: fallbackStat?.signal_commits ?? contributor.commit_count,
          repos: fallbackStat?.repos ?? contributor.repos,
          topics: [],
        }
        groups.set(personId, group)
      }

      const memberDetails = topic.details.filter(
        detail => detail.person === personId || detail.commits.some(c => c.person === personId),
      )
      const memberCommits = topic.commits.filter(commit => commit.person === personId)
      const memberRepos = contributor.repos.length > 0
        ? contributor.repos
        : [...new Set(memberCommits.map(c => c.repo))]
      const collaborators = topic.contributors
        .filter(other => other.person !== personId)
        .map(other => other.person)

      group.topics.push({
        topicId: topic.id,
        title: topic.title,
        summary: topic.summary,
        role: contributor.role || topic.summary,
        category: topic.category,
        repos: memberRepos.length > 0 ? memberRepos : topic.repos,
        commitCount: contributor.commit_count || memberCommits.length,
        changedLines: memberCommits.reduce((sum, c) => sum + c.changed_lines, 0),
        details: memberDetails.length > 0 ? memberDetails : topic.details,
        commits: memberCommits,
        collaborators,
      })
    }
  }

  return [...groups.values()]
    .filter(group => group.topics.length > 0 || group.totalCommits > 0)
    .map(group => ({
      ...group,
      topics: group.topics.sort((a, b) => b.commitCount - a.commitCount || b.changedLines - a.changedLines),
    }))
    .sort((a, b) => b.totalCommits - a.totalCommits)
}

export function formatSummaryRange(from: string, to: string): string {
  if (from === to) return formatDate(from, { month: 'short', day: 'numeric', year: 'numeric' })
  const sameYear = from.slice(0, 4) === to.slice(0, 4)
  const fromLabel = formatDate(from, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
  const toLabel = formatDate(to, { month: 'short', day: 'numeric', year: 'numeric' })
  return `${fromLabel} – ${toLabel}`
}

export function formatSummaryMarkdown(
  response: AISummaryResponse,
  viewMode: AISummaryViewMode,
  data: MetricsData,
): string {
  const nameById = new Map(data.people.map(p => [p.id, p.name]))
  const repoLabel = (repoId: string) => data.repos[repoId]?.display_name || repoId
  const personLabel = (personId: string) => nameById.get(personId) || personId

  const lines: string[] = [
    `## Engineering Digest (${formatSummaryRange(response.scope.from, response.scope.to)})`,
    '',
    response.headline,
    '',
  ]

  if (viewMode === 'by_member') {
    const groups = groupTopicsByMember(response, data)
    for (const group of groups) {
      lines.push(`### ${group.name} (${group.totalCommits} commits)`)
      for (const topic of group.topics) {
        const repos = topic.repos.map(repoLabel).join(', ')
        lines.push(`- **${topic.title}**${repos ? ` (${repos})` : ''}: ${topic.role}`)
        for (const detail of topic.details) {
          lines.push(`  - ${detail.label}`)
        }
      }
      lines.push('')
    }
  } else {
    for (const topic of response.topics) {
      const who = topic.contributors.map(c => personLabel(c.person)).join(', ')
      const repos = topic.repos.map(repoLabel).join(', ')
      lines.push(`### ${topic.title} — ${who}`)
      lines.push(`${topic.summary}${repos ? ` *(${repos})*` : ''}`)
      for (const detail of topic.details) {
        const owner = detail.person ? `**${personLabel(detail.person)}**: ` : ''
        lines.push(`- ${owner}${detail.label}`)
      }
      lines.push('')
    }
  }

  return lines.join('\n').trim()
}
