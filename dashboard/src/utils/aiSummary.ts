import type {
  AISummaryCommit,
  AISummaryDetail,
  AISummaryEffortScope,
  AISummaryResponse,
  AISummaryScope,
  AISummaryTopic,
  AISummaryTopicContributor,
  AISummaryViewMode,
} from '../types/aiSummary'
import type { MetricsData } from '../types/metrics'
import { activityKey, commitContribution, formatContributions, getContributionIndex } from './contributions'
import { formatDate } from './formatters'

export type EffortCircleSize = 'sm' | 'md' | 'lg'

export interface EffortCircleMetrics {
  diameter: number
  slotSize: number
  fillPercent: number
  borderPercent: number
}

export interface MemberTopicItem {
  topicId: string
  title: string
  summary: string
  role: string
  category: AISummaryTopic['category']
  repos: string[]
  commitCount: number
  changedLines: number
  points: number
  shareOfMember: number
  shareOfTeam: number
  details: AISummaryDetail[]
  commits: AISummaryCommit[]
  collaborators: string[]
}

export interface MemberTopicGroup {
  personId: string
  name: string
  totalCommits: number
  signalCommits: number
  totalPoints: number
  signalPoints: number
  attributedPoints: number
  shareOfTeam: number
  repos: string[]
  topics: MemberTopicItem[]
}

export interface ScopePreviewMember {
  id: string
  name: string
  commits: number
  points: number
  share: number
  repos: number
}

export interface ScopePreview {
  totalCommits: number
  totalPoints: number
  activeRepos: number
  members: ScopePreviewMember[]
}

const CIRCLE_SIZES: Record<EffortCircleSize, { slotSize: number; minD: number; maxD: number }> = {
  sm: { slotSize: 16, minD: 3.5, maxD: 15 },
  md: { slotSize: 18, minD: 4, maxD: 16 },
  lg: { slotSize: 22, minD: 4, maxD: 21 },
}

export function roundPoints(value: number): number {
  return Math.round(Math.max(0, Number.isFinite(value) ? value : 0) * 10) / 10
}

export function getCommitPoints(commit: AISummaryCommit): number {
  if (typeof commit.points === 'number' && Number.isFinite(commit.points)) {
    return Math.max(0, commit.points)
  }
  return roundPoints(commitContribution(commit.changed_lines))
}

export function sumCommitPoints(commits: AISummaryCommit[]): number {
  return roundPoints(commits.reduce((sum, commit) => sum + getCommitPoints(commit), 0))
}

export function getDetailPoints(detail: AISummaryDetail): number {
  if (typeof detail.points === 'number' && Number.isFinite(detail.points)) {
    return Math.max(0, detail.points)
  }
  return sumCommitPoints(detail.commits)
}

export function getTopicPoints(topic: AISummaryTopic): number {
  if (typeof topic.points === 'number' && Number.isFinite(topic.points)) {
    return Math.max(0, topic.points)
  }
  return sumCommitPoints(topic.commits)
}

export function getContributorPoints(topic: AISummaryTopic, contributor: AISummaryTopicContributor): number {
  if (typeof contributor.points === 'number' && Number.isFinite(contributor.points)) {
    return Math.max(0, contributor.points)
  }
  return sumCommitPoints(topic.commits.filter(commit => commit.person === contributor.person))
}

export function getSummaryTotalPoints(response: AISummaryResponse): number {
  if (typeof response.stats.total_points === 'number' && Number.isFinite(response.stats.total_points)) {
    return Math.max(0, response.stats.total_points)
  }
  const peopleSum = response.stats.people.reduce(
    (sum, person) => sum + (typeof person.total_points === 'number' && Number.isFinite(person.total_points) ? Math.max(0, person.total_points) : 0),
    0,
  )
  if (peopleSum > 0) return roundPoints(peopleSum)

  const seen = new Map<string, AISummaryCommit>()
  for (const topic of response.topics) {
    for (const commit of topic.commits) {
      if (!seen.has(commit.sha)) seen.set(commit.sha, commit)
    }
  }
  if (seen.size > 0) return sumCommitPoints([...seen.values()])
  return roundPoints(response.topics.reduce((sum, topic) => sum + getTopicPoints(topic), 0))
}

export function computeEffortShares(values: number[]): number[] {
  const clean = values.map(value => (Number.isFinite(value) && value > 0 ? value : 0))
  const total = clean.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return clean.map(() => 0)
  return clean.map(value => value / total)
}

export function formatEffortPercent(
  share: number,
  options?: { points?: number; hasSiblingsWithPoints?: boolean },
): string {
  const clamped = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0
  const points = options?.points
  if (clamped <= 0) return '0%'
  if (clamped < 0.005) return (points === undefined || points > 0) ? '<1%' : '0%'
  const rounded = Math.round(clamped * 100)
  if (rounded >= 100 && clamped < 1 && options?.hasSiblingsWithPoints) return '99%'
  return `${rounded}%`
}

// Area-proportional circle sizing: square-root mapping keeps perceived circle
// area aligned with effort share while staying readable down to a tiny dot.
export function effortCircleMetrics(share: number, size: EffortCircleSize = 'lg'): EffortCircleMetrics {
  const { slotSize, minD, maxD } = CIRCLE_SIZES[size]
  const clamped = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0
  if (clamped <= 0) {
    return {
      diameter: Math.max(3, Math.round((minD - 0.5) * 10) / 10),
      slotSize,
      fillPercent: 12,
      borderPercent: 30,
    }
  }
  const scale = Math.sqrt(clamped)
  return {
    diameter: Math.round((minD + (maxD - minD) * scale) * 10) / 10,
    slotSize,
    fillPercent: Math.round(20 + 52 * scale),
    borderPercent: Math.round(48 + 44 * scale),
  }
}

export function buildScopeCacheKey(scope: AISummaryScope, dataGeneratedAt: string): string {
  const peopleKey = [...scope.people].sort().join(',')
  const reposKey = [...scope.repos].sort().join(',')
  return `${dataGeneratedAt}|${scope.from}|${scope.to}|${peopleKey}|${reposKey}|${scope.includeAutomation ? '1' : '0'}`
}

export function computeScopePreview(data: MetricsData, scope: AISummaryScope): ScopePreview {
  const automationIds = new Set(data.people.filter(p => p.kind === 'automation').map(p => p.id))
  const nameById = new Map(data.people.map(p => [p.id, p.name]))
  let contributionIndex: Map<string, { engineering: number; raw: number }> | null = null
  const peopleFilter = new Set(scope.people)
  const repoFilter = new Set(scope.repos)

  const repoSet = new Set<string>()
  const memberStats = new Map<string, { commits: number; points: number; repos: Set<string> }>()
  let totalCommits = 0
  let totalPoints = 0

  for (const row of data.activity) {
    if (row.date < scope.from || row.date > scope.to) continue
    if (repoFilter.size > 0 && !repoFilter.has(row.repo)) continue
    if (peopleFilter.size > 0) {
      if (!peopleFilter.has(row.person)) continue
    } else if (!scope.includeAutomation && automationIds.has(row.person)) {
      continue
    }
    if (row.commits <= 0) continue

    let rowPoints = 0
    if (typeof row.contributions_engineering === 'number' && Number.isFinite(row.contributions_engineering)) {
      rowPoints = row.contributions_engineering
    } else {
      if (!contributionIndex) contributionIndex = getContributionIndex(data)
      rowPoints = contributionIndex.get(activityKey(row.date, row.repo, row.person))?.engineering ?? 0
    }
    totalCommits += row.commits
    totalPoints += rowPoints
    repoSet.add(row.repo)
    const entry = memberStats.get(row.person) ?? { commits: 0, points: 0, repos: new Set<string>() }
    entry.commits += row.commits
    entry.points += rowPoints
    entry.repos.add(row.repo)
    memberStats.set(row.person, entry)
  }

  const sortedEntries = [...memberStats.entries()]
    .map(([id, stat]) => ({
      id,
      name: nameById.get(id) ?? id,
      commits: stat.commits,
      points: roundPoints(stat.points),
      repos: stat.repos.size,
    }))
    .sort((a, b) => b.points - a.points || b.commits - a.commits)

  const shares = computeEffortShares(sortedEntries.map(entry => entry.points))
  const members: ScopePreviewMember[] = sortedEntries.map((entry, idx) => ({
    ...entry,
    share: shares[idx],
  }))

  return {
    totalCommits,
    totalPoints: roundPoints(totalPoints),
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
      totalPoints: typeof stat.total_points === 'number' && Number.isFinite(stat.total_points) ? stat.total_points : 0,
      signalPoints: typeof stat.signal_points === 'number' && Number.isFinite(stat.signal_points) ? stat.signal_points : 0,
      attributedPoints: 0,
      shareOfTeam: 0,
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
          totalPoints: fallbackStat?.total_points ?? 0,
          signalPoints: fallbackStat?.signal_points ?? 0,
          attributedPoints: 0,
          shareOfTeam: 0,
          repos: fallbackStat?.repos ?? contributor.repos,
          topics: [],
        }
        groups.set(personId, group)
      }

      const memberDetails = topic.details
        .filter(detail => detail.person === personId || detail.commits.some(c => c.person === personId))
        .sort((a, b) => getDetailPoints(b) - getDetailPoints(a) || b.commit_count - a.commit_count)
      const memberCommits = topic.commits.filter(commit => commit.person === personId)
      const memberRepos = contributor.repos.length > 0
        ? contributor.repos
        : [...new Set(memberCommits.map(c => c.repo))]
      const collaborators = topic.contributors
        .filter(other => other.person !== personId)
        .map(other => other.person)
      const memberPoints = getContributorPoints(topic, contributor)

      group.topics.push({
        topicId: topic.id,
        title: topic.title,
        summary: topic.summary,
        role: contributor.role || topic.summary,
        category: topic.category,
        repos: memberRepos.length > 0 ? memberRepos : topic.repos,
        commitCount: contributor.commit_count || memberCommits.length,
        changedLines: memberCommits.reduce((sum, c) => sum + c.changed_lines, 0),
        points: memberPoints,
        shareOfMember: 0,
        shareOfTeam: 0,
        details: memberDetails.length > 0 ? memberDetails : topic.details,
        commits: memberCommits,
        collaborators,
      })
    }
  }

  const activeGroups = [...groups.values()].filter(group => group.topics.length > 0 || group.totalCommits > 0)

  // Backfill totalPoints / signalPoints for legacy payloads that omitted person point totals.
  for (const group of activeGroups) {
    const attributed = roundPoints(group.topics.reduce((sum, topic) => sum + topic.points, 0))
    group.attributedPoints = attributed
    if (group.totalPoints <= 0 && attributed > 0) {
      const uniqueCommits = new Map<string, AISummaryCommit>()
      for (const topic of group.topics) {
        for (const commit of topic.commits) {
          if (!uniqueCommits.has(commit.sha)) uniqueCommits.set(commit.sha, commit)
        }
      }
      group.totalPoints = uniqueCommits.size > 0 ? sumCommitPoints([...uniqueCommits.values()]) : attributed
      if (group.signalPoints <= 0) group.signalPoints = group.totalPoints
    }
  }

  activeGroups.sort((a, b) => b.totalPoints - a.totalPoints || b.totalCommits - a.totalCommits)

  const totalTeamPoints = activeGroups.reduce((sum, group) => sum + group.totalPoints, 0)
  const teamMemberShares = computeEffortShares(activeGroups.map(group => group.totalPoints))
  const totalSummaryTopicPoints = activeGroups.reduce((sum, group) => sum + group.attributedPoints, 0)
  // Anchor global topic shares to at least totalTeamPoints so a sampled summary
  // never shows a member's topic exceeding that member's own share of the team.
  const allMembersDenominator = Math.max(totalTeamPoints, totalSummaryTopicPoints)

  return activeGroups.map((group, groupIdx) => {
    const sortedTopics = [...group.topics].sort(
      (a, b) => b.points - a.points || b.commitCount - a.commitCount || b.changedLines - a.changedLines,
    )
    const memberShares = computeEffortShares(sortedTopics.map(topic => topic.points))
    return {
      ...group,
      shareOfTeam: teamMemberShares[groupIdx],
      topics: sortedTopics.map((topic, topicIdx) => ({
        ...topic,
        shareOfMember: memberShares[topicIdx],
        shareOfTeam: allMembersDenominator > 0 ? topic.points / allMembersDenominator : 0,
      })),
    }
  })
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
  effortScope: AISummaryEffortScope = 'member',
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
    const multiMember = groups.length > 1
    const membersWithPoints = groups.filter(g => g.totalPoints > 0).length
    const useGlobalScope = effortScope === 'all' && multiMember
    const totalTeamPoints = groups.reduce((sum, g) => sum + g.totalPoints, 0)
    const totalAttributedPoints = groups.reduce((sum, g) => sum + g.attributedPoints, 0)
    const allMembersDenominator = Math.max(totalTeamPoints, totalAttributedPoints)
    const totalTopicsWithPoints = groups.reduce(
      (sum, g) => sum + g.topics.filter(t => t.points > 0).length,
      0,
    )

    for (const group of groups) {
      const metaParts: string[] = []
      if (multiMember && group.totalPoints > 0) {
        metaParts.push(
          formatEffortPercent(group.shareOfTeam, {
            points: group.totalPoints,
            hasSiblingsWithPoints: membersWithPoints > 1,
          }),
        )
      }
      if (group.totalPoints > 0) {
        metaParts.push(`${formatContributions(group.totalPoints)} pts`)
      }
      metaParts.push(`${group.totalCommits} ${group.totalCommits === 1 ? 'commit' : 'commits'}`)
      lines.push(`### ${group.name} (${metaParts.join(' · ')})`)

      const memberTopicsWithPoints = group.topics.filter(t => t.points > 0).length
      for (const topic of group.topics) {
        const repos = topic.repos.map(repoLabel).join(', ')
        const topicShare = useGlobalScope ? topic.shareOfTeam : topic.shareOfMember
        const siblingTopics = useGlobalScope ? totalTopicsWithPoints : memberTopicsWithPoints
        const effortTag = topic.points > 0
          ? ` — ${formatEffortPercent(topicShare, {
              points: topic.points,
              hasSiblingsWithPoints: siblingTopics > 1,
            })}`
          : ''
        lines.push(`- **${topic.title}**${effortTag}${repos ? ` (${repos})` : ''}: ${topic.role}`)

        const detailPoints = topic.details.map(getDetailPoints)
        const detailShares = useGlobalScope && allMembersDenominator > 0
          ? detailPoints.map(pts => Math.min(1, pts / allMembersDenominator))
          : computeEffortShares(detailPoints)
        const detailsWithPoints = detailPoints.filter(pts => pts > 0).length
        topic.details.forEach((detail, idx) => {
          const pts = detailPoints[idx]
          const detailShareStr = pts > 0
            ? ` (${formatEffortPercent(detailShares[idx], {
                points: pts,
                hasSiblingsWithPoints: useGlobalScope ? totalTopicsWithPoints > 1 || detailsWithPoints > 1 : detailsWithPoints > 1,
              })})`
            : ''
          lines.push(`  - ${detail.label}${detailShareStr}`)
        })
      }
      lines.push('')
    }
  } else {
    const topicPoints = response.topics.map(getTopicPoints)
    const topicShares = computeEffortShares(topicPoints)
    const topicsWithPoints = topicPoints.filter(pts => pts > 0).length
    response.topics.forEach((topic, idx) => {
      const who = topic.contributors.map(c => personLabel(c.person)).join(', ')
      const repos = topic.repos.map(repoLabel).join(', ')
      const pts = topicPoints[idx]
      const sharePrefix = pts > 0
        ? `${formatEffortPercent(topicShares[idx], {
            points: pts,
            hasSiblingsWithPoints: topicsWithPoints > 1,
          })} · `
        : ''
      lines.push(`### ${topic.title} — ${sharePrefix}${who}`)
      lines.push(`${topic.summary}${repos ? ` *(${repos})*` : ''}`)

      const detailPoints = topic.details.map(getDetailPoints)
      const detailShares = computeEffortShares(detailPoints)
      const detailsWithPoints = detailPoints.filter(d => d > 0).length
      topic.details.forEach((detail, detailIdx) => {
        const owner = detail.person ? `**${personLabel(detail.person)}**: ` : ''
        const dPts = detailPoints[detailIdx]
        const detailShareStr = dPts > 0
          ? ` (${formatEffortPercent(detailShares[detailIdx], {
              points: dPts,
              hasSiblingsWithPoints: detailsWithPoints > 1,
            })})`
          : ''
        lines.push(`- ${owner}${detail.label}${detailShareStr}`)
      })
      lines.push('')
    })
  }

  return lines.join('\n').trim()
}
