import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useFilters } from '../../context/FilterContext'
import { useAISummary } from '../../hooks/useAISummary'
import type {
  AISummaryDetail,
  AISummaryEffortScope,
  AISummaryInitialScope,
  AISummaryScope,
  AISummaryTopic,
  AISummaryViewMode,
  TopicCategory,
} from '../../types/aiSummary'
import type { MetricsData } from '../../types/metrics'
import {
  buildScopeCacheKey,
  computeEffortShares,
  computeScopePreview,
  effortCircleMetrics,
  formatEffortPercent,
  formatSummaryMarkdown,
  formatSummaryRange,
  getContributorPoints,
  getDetailPoints,
  getSummaryTotalPoints,
  getTopicPoints,
  groupTopicsByMember,
  type EffortCircleSize,
  type MemberTopicItem,
} from '../../utils/aiSummary'
import { personColorMap } from '../../utils/colors'
import { CONTRIBUTION_FORMULA, formatContributions } from '../../utils/contributions'
import { addDays, daysBetween, parseISODate, toISODate } from '../../utils/dateUtils'
import { formatNumber } from '../../utils/formatters'
import { PersonSelector } from '../filters/PersonSelector'
import { RepoSelector } from '../filters/RepoSelector'

type TimeframePreset = '7d' | '14d' | '30d' | 'dashboard' | 'custom'

const TIMEFRAME_PRESETS: { key: TimeframePreset; label: string; days?: number }[] = [
  { key: '7d', label: 'Last 7d', days: 7 },
  { key: '14d', label: '14d', days: 14 },
  { key: '30d', label: '30d', days: 30 },
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'custom', label: 'Custom' },
]

const CATEGORY_LABELS: Record<TopicCategory, string> = {
  feature: 'Feature',
  fix: 'Fix',
  infrastructure: 'Infra',
  quality: 'Quality',
  ops: 'Ops',
}

function providerDisplayName(provider: 'openai' | 'workers_ai' | null, model: string | null): string {
  if (provider === 'openai') return model ? `OpenAI · ${model}` : 'OpenAI'
  if (provider === 'workers_ai') {
    const shortModel = model ? model.split('/').pop() ?? model : 'Workers AI'
    return `Workers AI · ${shortModel}`
  }
  return 'AI'
}

interface EffortBubbleProps {
  share: number
  points?: number
  size?: EffortCircleSize
  layout?: 'stacked' | 'inline'
  showPercent?: boolean
  hasSiblingsWithPoints?: boolean
  tintColor?: string
  title?: string
}

function EffortBubble({
  share,
  points,
  size = 'lg',
  layout = 'stacked',
  showPercent = true,
  hasSiblingsWithPoints = false,
  tintColor = 'var(--accent)',
  title,
}: EffortBubbleProps) {
  const metrics = effortCircleMetrics(share, size)
  const percentText = showPercent
    ? formatEffortPercent(share, { points, hasSiblingsWithPoints })
    : null

  return (
    <span
      className={`ai-effort-indicator is-${layout} is-${size}${share <= 0 ? ' is-empty' : ''}`}
      title={title}
      aria-label={title ?? (percentText ? `${percentText} effort share` : undefined)}
    >
      <span
        className="ai-effort-slot"
        style={{ width: metrics.slotSize, height: metrics.slotSize }}
        aria-hidden="true"
      >
        <span
          className="ai-effort-circle"
          style={{
            width: metrics.diameter,
            height: metrics.diameter,
            background: `color-mix(in srgb, ${tintColor} ${metrics.fillPercent}%, transparent)`,
            borderColor: `color-mix(in srgb, ${tintColor} ${metrics.borderPercent}%, transparent)`,
          }}
        />
      </span>
      {percentText && <span className="ai-effort-pct">{percentText}</span>}
    </span>
  )
}

interface DrilldownDetailsProps {
  details: AISummaryDetail[]
  data: MetricsData
  personNameById: Map<string, string>
  showAuthor: boolean
  collaborators?: string[]
  totalSummaryPoints?: number
  globalDenominatorPoints?: number
}

function TopicDrilldown({
  details,
  data,
  personNameById,
  showAuthor,
  collaborators = [],
  totalSummaryPoints = 0,
  globalDenominatorPoints = 0,
}: DrilldownDetailsProps) {
  const detailPoints = useMemo(() => details.map(getDetailPoints), [details])
  const topicShares = useMemo(() => computeEffortShares(detailPoints), [detailPoints])
  const useGlobalScale = globalDenominatorPoints > 0
  const detailShares = useMemo(
    () => (useGlobalScale ? detailPoints.map(pts => Math.min(1, pts / globalDenominatorPoints)) : topicShares),
    [detailPoints, globalDenominatorPoints, topicShares, useGlobalScale],
  )
  const detailsWithPoints = useMemo(() => detailPoints.filter(pts => pts > 0).length, [detailPoints])

  return (
    <div className="ai-topic-drilldown">
      {collaborators.length > 0 && (
        <p className="ai-collaborators-note">
          Also touched by {collaborators.map(id => personNameById.get(id) ?? id).join(', ')}
        </p>
      )}
      {details.length > 0 && (
        <div className="ai-drilldown-section">
          <div className="ai-drilldown-subheading">
            <span>One level down · key deliverables</span>
            <small>
              {details.length} {details.length === 1 ? 'item' : 'items'}
              {detailsWithPoints > 0 && (useGlobalScale ? ' · % of all members' : ' · % of topic')}
            </small>
          </div>
          <ul className="ai-detail-bullets">
            {details.map((detail, idx) => {
              const pts = detailPoints[idx]
              const share = detailShares[idx]
              const topicShare = topicShares[idx]
              const hasPts = pts > 0
              const hasSiblings = useGlobalScale ? true : detailsWithPoints > 1
              const pctLabel = hasPts
                ? formatEffortPercent(share, { points: pts, hasSiblingsWithPoints: hasSiblings })
                : null
              const pctOfTopic = hasPts
                ? formatEffortPercent(topicShare, { points: pts, hasSiblingsWithPoints: detailsWithPoints > 1 })
                : null
              const shareOfTotal = hasPts && totalSummaryPoints > 0
                ? formatEffortPercent(pts / totalSummaryPoints, { points: pts, hasSiblingsWithPoints: true })
                : null
              const detailTooltip = hasPts
                ? useGlobalScale
                  ? `${pctLabel} of all members' effort · ${formatContributions(pts)} pts (${pctOfTopic} of topic)${detail.commit_count > 0 ? ` · ${formatNumber(detail.commit_count)} ${detail.commit_count === 1 ? 'commit' : 'commits'}` : ''}`
                  : `${pctLabel} of topic effort · ${formatContributions(pts)} pts${shareOfTotal ? ` (${shareOfTotal} of total)` : ''}${detail.commit_count > 0 ? ` · ${formatNumber(detail.commit_count)} ${detail.commit_count === 1 ? 'commit' : 'commits'}` : ''}`
                : undefined
              return (
                <li key={detail.id}>
                  <EffortBubble
                    share={share}
                    points={pts}
                    size="sm"
                    layout="stacked"
                    showPercent={hasPts}
                    hasSiblingsWithPoints={hasSiblings}
                    title={detailTooltip}
                  />
                  <div className="ai-detail-bullet-copy">
                    <p>
                      {showAuthor && detail.person && (
                        <strong className="ai-detail-author">{personNameById.get(detail.person) ?? detail.person}: </strong>
                      )}
                      {detail.label}
                    </p>
                    <div className="ai-detail-bullet-tags">
                      {detail.repos.map(repoId => (
                        <span key={repoId} className="ai-repo-chip">
                          {data.repos[repoId]?.display_name ?? repoId}
                        </span>
                      ))}
                      {hasPts && (
                        <small className="ai-detail-pts">{formatContributions(pts)} pts</small>
                      )}
                      {detail.commit_count > 0 && (
                        <small>{detail.commit_count} {detail.commit_count === 1 ? 'commit' : 'commits'}</small>
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

interface Props {
  data: MetricsData
  initialScope: AISummaryInitialScope
  onClose: () => void
}

export function AISummaryModal({ data, initialScope, onClose }: Props) {
  const dashboard = useFilters()
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  const automationIds = useMemo(
    () => new Set(data.people.filter(p => p.kind === 'automation').map(p => p.id)),
    [data.people],
  )
  const personNameById = useMemo(
    () => new Map(data.people.map(p => [p.id, p.name])),
    [data.people],
  )
  const personColors = useMemo(() => personColorMap(data.people), [data.people])

  const [from, setFrom] = useState(initialScope.from)
  const [to, setTo] = useState(initialScope.to)
  const [preset, setPreset] = useState<TimeframePreset>(initialScope.preset ?? '7d')
  const [selectedPeople, setSelectedPeople] = useState<string[]>(initialScope.people)
  const [selectedRepos, setSelectedRepos] = useState<string[]>(initialScope.repos)
  const [includeAutomation, setIncludeAutomation] = useState<boolean>(
    () => initialScope.people.some(id => automationIds.has(id)),
  )
  const [viewMode, setViewMode] = useState<AISummaryViewMode>('by_member')
  const [effortScope, setEffortScope] = useState<AISummaryEffortScope>('member')
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set())
  const [copiedMarkdown, setCopiedMarkdown] = useState(false)

  const { result, loading, error, unconfigured, generate, restoreCached, cancel } = useAISummary(data.generated_at)

  // Restore any already-generated summary for this exact initial scope from
  // the in-memory session cache (zero network calls).
  const initialRestoredRef = useRef(false)
  useEffect(() => {
    if (initialRestoredRef.current) return
    initialRestoredRef.current = true
    restoreCached({
      from: initialScope.from,
      to: initialScope.to,
      people: initialScope.people,
      repos: initialScope.repos,
      includeAutomation: initialScope.people.some(id => automationIds.has(id)),
    })
  }, [automationIds, initialScope, restoreCached])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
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

    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus()
    }
  }, [onClose])

  const effectiveIncludeAutomation = includeAutomation || selectedPeople.some(id => automationIds.has(id))

  const currentScope: AISummaryScope = useMemo(
    () => ({
      from,
      to,
      people: selectedPeople,
      repos: selectedRepos,
      includeAutomation: effectiveIncludeAutomation,
    }),
    [effectiveIncludeAutomation, from, selectedPeople, selectedRepos, to],
  )

  const preview = useMemo(() => computeScopePreview(data, currentScope), [currentScope, data])
  const dayCount = useMemo(
    () => (from <= to ? daysBetween(parseISODate(from), parseISODate(to)) + 1 : 0),
    [from, to],
  )

  const currentScopeKey = buildScopeCacheKey(currentScope, data.generated_at)
  const resultScopeKey = result ? buildScopeCacheKey(result.scope, data.generated_at) : null
  const isScopeStale = Boolean(result && resultScopeKey !== currentScopeKey)

  const memberGroups = useMemo(
    () => (result ? groupTopicsByMember(result, data) : []),
    [data, result],
  )

  const summaryTotalPoints = useMemo(
    () => (result ? getSummaryTotalPoints(result) : 0),
    [result],
  )

  const unifiedTopics = useMemo(() => {
    if (!result) return []
    const sorted = [...result.topics].sort(
      (a, b) => getTopicPoints(b) - getTopicPoints(a) || b.commit_count - a.commit_count || b.changed_lines - a.changed_lines,
    )
    const pointsList = sorted.map(getTopicPoints)
    const shares = computeEffortShares(pointsList)
    return sorted.map((topic, idx) => ({
      topic,
      points: pointsList[idx],
      share: shares[idx],
    }))
  }, [result])

  const membersWithPointsCount = useMemo(
    () => memberGroups.filter(group => group.totalPoints > 0).length,
    [memberGroups],
  )

  const allMembersDenominator = useMemo(() => {
    const totalTeamPoints = memberGroups.reduce((sum, group) => sum + group.totalPoints, 0)
    const totalAttributedPoints = memberGroups.reduce((sum, group) => sum + group.attributedPoints, 0)
    return Math.max(totalTeamPoints, totalAttributedPoints)
  }, [memberGroups])

  const totalMemberTopicsWithPoints = useMemo(
    () => memberGroups.reduce((sum, group) => sum + group.topics.filter(topic => topic.points > 0).length, 0),
    [memberGroups],
  )

  const effectiveEffortScope: AISummaryEffortScope = memberGroups.length > 1 ? effortScope : 'member'

  const topicsWithPointsCount = useMemo(
    () => unifiedTopics.filter(entry => entry.points > 0).length,
    [unifiedTopics],
  )

  const previewMembersWithPointsCount = useMemo(
    () => preview.members.filter(member => member.points > 0).length,
    [preview.members],
  )

  const allExpandKeys = useMemo(() => {
    if (!result) return []
    if (viewMode === 'by_member') {
      return memberGroups.flatMap(group => group.topics.map(topic => `m:${group.personId}:${topic.topicId}`))
    }
    return unifiedTopics.map(entry => `t:${entry.topic.id}`)
  }, [memberGroups, result, unifiedTopics, viewMode])

  const allExpanded = allExpandKeys.length > 0 && allExpandKeys.every(key => expandedKeys.has(key))

  function applyPreset(nextPreset: TimeframePreset, days?: number) {
    setPreset(nextPreset)
    const latestStr = data.data_range.latest_date ?? toISODate(new Date())
    if (nextPreset === 'dashboard') {
      setFrom(toISODate(dashboard.dateRange.from))
      setTo(toISODate(dashboard.dateRange.to))
      return
    }
    if (days) {
      const end = parseISODate(latestStr)
      setFrom(toISODate(addDays(end, -(days - 1))))
      setTo(latestStr)
    }
  }

  function updateCustomDate(field: 'from' | 'to', value: string) {
    if (!value) return
    setPreset('custom')
    if (field === 'from') {
      setFrom(value)
      if (value > to) setTo(value)
    } else {
      setTo(value)
      if (value < from) setFrom(value)
    }
  }

  function toggleMemberChip(personId: string) {
    setSelectedPeople(prev => {
      if (prev.length === 1 && prev[0] === personId) return []
      return [personId]
    })
  }

  function toggleExpand(key: string) {
    setExpandedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleExpandAll() {
    if (allExpanded) {
      setExpandedKeys(new Set())
    } else {
      setExpandedKeys(new Set(allExpandKeys))
    }
  }

  async function handleGenerate(force = false) {
    if (loading || preview.totalCommits === 0 || from > to) return
    setExpandedKeys(new Set())
    await generate(currentScope, { force })
  }

  function handleCopyMarkdown() {
    if (!result || typeof window === 'undefined' || !navigator.clipboard) return
    const md = formatSummaryMarkdown(result, viewMode, data, effectiveEffortScope)
    void navigator.clipboard.writeText(md).then(() => {
      setCopiedMarkdown(true)
      window.setTimeout(() => setCopiedMarkdown(false), 1800)
    })
  }

  function renderMemberTopicRow(
    personId: string,
    memberName: string,
    topic: MemberTopicItem,
    memberTopicsWithPoints: number,
  ) {
    const key = `m:${personId}:${topic.topicId}`
    const expanded = expandedKeys.has(key)
    const hasPts = topic.points > 0
    const useAllScope = effectiveEffortScope === 'all'
    const displayShare = useAllScope ? topic.shareOfTeam : topic.shareOfMember
    const siblingCount = useAllScope ? totalMemberTopicsWithPoints : memberTopicsWithPoints
    const pctOfMember = hasPts
      ? formatEffortPercent(topic.shareOfMember, {
          points: topic.points,
          hasSiblingsWithPoints: memberTopicsWithPoints > 1,
        })
      : null
    const pctOfTeam = hasPts && memberGroups.length > 1 && topic.shareOfTeam > 0
      ? formatEffortPercent(topic.shareOfTeam, {
          points: topic.points,
          hasSiblingsWithPoints: totalMemberTopicsWithPoints > 1,
        })
      : null
    const effortTitle = hasPts
      ? useAllScope && pctOfTeam
        ? `${pctOfTeam} of all members' effort · ${formatContributions(topic.points)} pts (${pctOfMember} of ${memberName}) · ${formatNumber(topic.commitCount)} ${topic.commitCount === 1 ? 'commit' : 'commits'}`
        : `${pctOfMember} of ${memberName}'s effort · ${formatContributions(topic.points)} pts${pctOfTeam ? ` (${pctOfTeam} of all members)` : ''} · ${formatNumber(topic.commitCount)} ${topic.commitCount === 1 ? 'commit' : 'commits'}`
      : `${formatNumber(topic.commitCount)} ${topic.commitCount === 1 ? 'commit' : 'commits'}`

    return (
      <article className={`ai-topic-row${expanded ? ' is-expanded' : ''}`} key={key}>
        <button
          type="button"
          className="ai-topic-trigger"
          aria-expanded={expanded}
          onClick={() => toggleExpand(key)}
        >
          <EffortBubble
            share={displayShare}
            points={topic.points}
            size="lg"
            layout="stacked"
            showPercent={siblingCount > 0}
            hasSiblingsWithPoints={siblingCount > 1}
            title={effortTitle}
          />
          <span className={`ai-category-pill cat-${topic.category}`}>
            {CATEGORY_LABELS[topic.category]}
          </span>
          <div className="ai-topic-main">
            <strong>{topic.title}</strong>
            <p>{topic.role}</p>
          </div>
          <div className="ai-topic-right">
            <div className="ai-topic-repos">
              {topic.repos.slice(0, 3).map(repoId => (
                <span key={repoId} className="ai-repo-chip">
                  {data.repos[repoId]?.display_name ?? repoId}
                </span>
              ))}
              {topic.repos.length > 3 && (
                <span className="ai-repo-chip">+{topic.repos.length - 3}</span>
              )}
            </div>
            <span className="ai-topic-count" title={CONTRIBUTION_FORMULA}>
              {hasPts && <b className="ai-topic-pts">{formatContributions(topic.points)} pts</b>}
              {hasPts && <i aria-hidden="true">·</i>}
              <span>{formatNumber(topic.commitCount)} {topic.commitCount === 1 ? 'commit' : 'commits'}</span>
            </span>
            <span className={`ai-topic-chevron${expanded ? ' is-open' : ''}`} aria-hidden="true">▾</span>
          </div>
        </button>

        {expanded && (
          <TopicDrilldown
            details={topic.details}
            data={data}
            personNameById={personNameById}
            showAuthor={false}
            collaborators={topic.collaborators}
            totalSummaryPoints={summaryTotalPoints}
            globalDenominatorPoints={useAllScope ? allMembersDenominator : 0}
          />
        )}
      </article>
    )
  }

  function renderUnifiedTopicRow(topic: AISummaryTopic, topicPts: number, topicShare: number) {
    const key = `t:${topic.id}`
    const expanded = expandedKeys.has(key)
    const hasPts = topicPts > 0
    const pctLabel = hasPts
      ? formatEffortPercent(topicShare, {
          points: topicPts,
          hasSiblingsWithPoints: topicsWithPointsCount > 1,
        })
      : null
    const effortTitle = hasPts
      ? `${pctLabel} of total effort · ${formatContributions(topicPts)} pts · ${formatNumber(topic.commit_count)} ${topic.commit_count === 1 ? 'commit' : 'commits'}`
      : `${formatNumber(topic.commit_count)} ${topic.commit_count === 1 ? 'commit' : 'commits'}`

    const contributorPoints = topic.contributors.map(contributor => getContributorPoints(topic, contributor))
    const contributorShares = computeEffortShares(contributorPoints)
    const contributorsWithPoints = contributorPoints.filter(pts => pts > 0).length
    const showContributorShares = topic.contributors.length > 1 && contributorsWithPoints > 0

    return (
      <article className={`ai-topic-card${expanded ? ' is-expanded' : ''}`} key={key}>
        <button
          type="button"
          className="ai-topic-trigger"
          aria-expanded={expanded}
          onClick={() => toggleExpand(key)}
        >
          <EffortBubble
            share={topicShare}
            points={topicPts}
            size="lg"
            layout="stacked"
            showPercent={topicsWithPointsCount > 0}
            hasSiblingsWithPoints={topicsWithPointsCount > 1}
            title={effortTitle}
          />
          <span className={`ai-category-pill cat-${topic.category}`}>
            {CATEGORY_LABELS[topic.category]}
          </span>
          <div className="ai-topic-main">
            <strong>{topic.title}</strong>
            <p>{topic.summary}</p>
            <div className="ai-topic-contributors">
              {topic.contributors.map((contributor, idx) => {
                const personColor = personColors.get(contributor.person) ?? 'var(--accent)'
                const personName = personNameById.get(contributor.person) ?? contributor.person
                const cPts = contributorPoints[idx]
                const cShare = contributorShares[idx]
                const cMetrics = showContributorShares ? effortCircleMetrics(cShare, 'sm') : null
                const cPct = showContributorShares && cPts > 0
                  ? formatEffortPercent(cShare, { points: cPts, hasSiblingsWithPoints: contributorsWithPoints > 1 })
                  : null
                const badgeTitle = cPts > 0
                  ? `${personName}: ${cPct ? `${cPct} of topic · ` : ''}${formatContributions(cPts)} pts · ${formatNumber(contributor.commit_count)} ${contributor.commit_count === 1 ? 'commit' : 'commits'}`
                  : undefined
                return (
                  <span key={contributor.person} className="ai-person-badge" title={badgeTitle}>
                    <i
                      style={
                        cMetrics
                          ? {
                              width: Math.min(11, Math.max(5, cMetrics.diameter * 0.78)),
                              height: Math.min(11, Math.max(5, cMetrics.diameter * 0.78)),
                              background: `color-mix(in srgb, ${personColor} ${cMetrics.fillPercent}%, transparent)`,
                              border: `1.5px solid color-mix(in srgb, ${personColor} ${cMetrics.borderPercent}%, transparent)`,
                            }
                          : { background: personColor }
                      }
                    />
                    <b>{personName}</b>
                    {cPct ? (
                      <small>{cPct}</small>
                    ) : contributor.commit_count > 0 ? (
                      <small>{contributor.commit_count}</small>
                    ) : null}
                  </span>
                )
              })}
            </div>
          </div>
          <div className="ai-topic-right">
            <div className="ai-topic-repos">
              {topic.repos.slice(0, 3).map(repoId => (
                <span key={repoId} className="ai-repo-chip">
                  {data.repos[repoId]?.display_name ?? repoId}
                </span>
              ))}
              {topic.repos.length > 3 && (
                <span className="ai-repo-chip">+{topic.repos.length - 3}</span>
              )}
            </div>
            <span className="ai-topic-count" title={CONTRIBUTION_FORMULA}>
              {hasPts && <b className="ai-topic-pts">{formatContributions(topicPts)} pts</b>}
              {hasPts && <i aria-hidden="true">·</i>}
              <span>{formatNumber(topic.commit_count)} {topic.commit_count === 1 ? 'commit' : 'commits'}</span>
            </span>
            <span className={`ai-topic-chevron${expanded ? ' is-open' : ''}`} aria-hidden="true">▾</span>
          </div>
        </button>

        {expanded && (
          <div className="ai-unified-drilldown-wrap">
            {topic.contributors.length > 1 && (
              <div className="ai-contributor-roles">
                {topic.contributors.map((contributor, idx) => {
                  const personColor = personColors.get(contributor.person) ?? 'var(--accent)'
                  const personName = personNameById.get(contributor.person) ?? contributor.person
                  const cPts = contributorPoints[idx]
                  const cShare = contributorShares[idx]
                  const cPct = cPts > 0
                    ? formatEffortPercent(cShare, { points: cPts, hasSiblingsWithPoints: contributorsWithPoints > 1 })
                    : null
                  return (
                    <div key={contributor.person} className="ai-contributor-role-row">
                      <span className="ai-person-badge">
                        {showContributorShares && cPts > 0 ? (
                          <EffortBubble
                            share={cShare}
                            points={cPts}
                            size="sm"
                            layout="inline"
                            showPercent={false}
                            tintColor={personColor}
                            title={`${cPct} of topic effort · ${formatContributions(cPts)} pts`}
                          />
                        ) : (
                          <i style={{ background: personColor }} />
                        )}
                        <b>{personName}</b>
                        {showContributorShares && cPct && <small>{cPct}</small>}
                      </span>
                      <p>{contributor.role}</p>
                    </div>
                  )
                })}
              </div>
            )}
            <TopicDrilldown
              details={topic.details}
              data={data}
              personNameById={personNameById}
              showAuthor={topic.contributors.length > 1}
              totalSummaryPoints={summaryTotalPoints}
            />
          </div>
        )}
      </article>
    )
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
        className="day-modal ai-summary-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-summary-modal-title"
        aria-describedby="ai-summary-modal-description"
      >
        <header className="day-modal-header">
          <div>
            <p className="eyebrow">AI WORK DIGEST</p>
            <h2 id="ai-summary-modal-title">What the team worked on</h2>
            <p id="ai-summary-modal-description">
              On-demand high-level topics from Git commits for {formatSummaryRange(from, to)} ({dayCount} {dayCount === 1 ? 'day' : 'days'}).
              Click any topic to dig one level down.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="day-modal-close"
            onClick={onClose}
            aria-label="Close AI summary"
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>

        <div className="ai-controls-bar">
          <div className="ai-timeframe-control">
            <span className="filter-label">Timeframe</span>
            <div className="date-preset-group" role="group" aria-label="AI summary timeframe">
              {TIMEFRAME_PRESETS.map(item => (
                <button
                  key={item.key}
                  type="button"
                  className={preset === item.key ? 'active' : ''}
                  onClick={() => applyPreset(item.key, item.days)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {preset === 'custom' && (
            <div className="ai-custom-dates">
              <label>
                <span>From</span>
                <input type="date" value={from} max={to} onChange={e => updateCustomDate('from', e.target.value)} />
              </label>
              <label>
                <span>To</span>
                <input type="date" value={to} min={from} onChange={e => updateCustomDate('to', e.target.value)} />
              </label>
            </div>
          )}

          <PersonSelector people={data.people} selected={selectedPeople} onChange={setSelectedPeople} />
          <RepoSelector repos={data.repos} selected={selectedRepos} onChange={setSelectedRepos} />

          <label className="ai-bot-toggle" title="Include automation/bot commits in the summary">
            <input
              type="checkbox"
              checked={effectiveIncludeAutomation}
              disabled={selectedPeople.some(id => automationIds.has(id))}
              onChange={e => setIncludeAutomation(e.target.checked)}
            />
            <span>Include bots</span>
          </label>

          <div className="ai-controls-actions">
            {loading ? (
              <button type="button" className="period-filter-reset" onClick={cancel}>
                Cancel
              </button>
            ) : (
              <button
                type="button"
                className="ai-generate-primary"
                disabled={preview.totalCommits === 0 || from > to}
                onClick={() => void handleGenerate(Boolean(result && !isScopeStale))}
              >
                <span aria-hidden="true">✦</span>
                {!result
                  ? 'Generate summary'
                  : isScopeStale
                    ? 'Update summary'
                    : 'Regenerate'}
              </button>
            )}
          </div>
        </div>

        <div className="day-modal-content ai-summary-body">
          {error && (
            <div className={`ai-error-banner${unconfigured ? ' is-config' : ''}`} role="alert">
              <div>
                <strong>{unconfigured ? 'AI provider not configured' : 'Summary could not be generated'}</strong>
                <p>{error}</p>
                {unconfigured && (
                  <p className="ai-config-hint">
                    Run <code>npx wrangler secret put OPENAI_API_KEY</code> on the Cloudflare Worker (or bind Cloudflare Workers AI via <code>[ai]</code> in <code>wrangler.toml</code>).
                  </p>
                )}
              </div>
              {!unconfigured && (
                <button type="button" className="period-filter-reset" onClick={() => void handleGenerate(true)}>
                  Retry
                </button>
              )}
            </div>
          )}

          {loading && (
            <section className="ai-loading-panel" aria-live="polite">
              <div className="ai-loading-pulse" aria-hidden="true">✦</div>
              <div>
                <h3>Synthesizing {formatNumber(preview.totalCommits)} commits…</h3>
                <p>
                  Grouping work across {preview.members.length} {preview.members.length === 1 ? 'member' : 'members'} and {preview.activeRepos} {preview.activeRepos === 1 ? 'repository' : 'repositories'} for {formatSummaryRange(from, to)}.
                </p>
              </div>
            </section>
          )}

          {!loading && !result && (
            <section className="ai-idle-panel">
              <div className="ai-idle-hero">
                <span className="ai-idle-badge" aria-hidden="true">✦</span>
                <div>
                  <h3>Ready to summarize {formatSummaryRange(from, to)}</h3>
                  <p>
                    {preview.totalCommits > 0
                      ? `${formatNumber(preview.totalCommits)} commits${preview.totalPoints > 0 ? ` (${formatContributions(preview.totalPoints)} pts)` : ''} across ${preview.members.length} ${preview.members.length === 1 ? 'member' : 'members'} and ${preview.activeRepos} ${preview.activeRepos === 1 ? 'repository' : 'repositories'}. Summaries run only when you click Generate.`
                      : 'No recorded commits match this timeframe and filter scope.'}
                  </p>
                </div>
              </div>

              {preview.members.length > 0 && (
                <div className="ai-preview-members">
                  <span className="filter-label">Active in this timeframe (click to focus on one member)</span>
                  <div className="ai-preview-chips">
                    {preview.members.map(member => {
                      const focused = selectedPeople.length === 1 && selectedPeople[0] === member.id
                      const memberColor = personColors.get(member.id) ?? 'var(--accent)'
                      const showShare = preview.members.length > 1 && preview.totalPoints > 0 && member.points > 0
                      return (
                        <button
                          key={member.id}
                          type="button"
                          className={`ai-preview-chip${focused ? ' is-focused' : ''}`}
                          onClick={() => toggleMemberChip(member.id)}
                          title={focused ? 'Click to reset to all members' : `Focus summary on ${member.name}`}
                        >
                          {showShare ? (
                            <EffortBubble
                              share={member.share}
                              points={member.points}
                              size="sm"
                              layout="inline"
                              showPercent={false}
                              tintColor={memberColor}
                              title={`${formatEffortPercent(member.share, { points: member.points, hasSiblingsWithPoints: previewMembersWithPointsCount > 1 })} of scope effort · ${formatContributions(member.points)} pts`}
                            />
                          ) : (
                            <i className="ai-preview-dot" style={{ background: memberColor }} />
                          )}
                          <strong>{member.name}</strong>
                          {showShare && (
                            <b className="ai-effort-pct">
                              {formatEffortPercent(member.share, { points: member.points, hasSiblingsWithPoints: previewMembersWithPointsCount > 1 })}
                            </b>
                          )}
                          <span>
                            {member.points > 0 ? `${formatContributions(member.points)} pts · ` : ''}
                            {formatNumber(member.commits)} {member.commits === 1 ? 'commit' : 'commits'} · {member.repos} {member.repos === 1 ? 'repo' : 'repos'}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="ai-idle-footer">
                <button
                  type="button"
                  className="ai-generate-primary is-large"
                  disabled={preview.totalCommits === 0 || from > to}
                  onClick={() => void handleGenerate(false)}
                >
                  <span aria-hidden="true">✦</span>
                  Generate AI summary
                </button>
                <small>On-demand · high-level topics with one-click drilldown to key deliverables</small>
              </div>
            </section>
          )}

          {!loading && result && (
            <>
              {isScopeStale && (
                <aside className="ai-stale-banner">
                  <span>
                    Showing summary for <strong>{formatSummaryRange(result.scope.from, result.scope.to)}</strong>. Filters above changed ({formatNumber(preview.totalCommits)} commits in new scope).
                  </span>
                  <button
                    type="button"
                    className="ai-generate-primary"
                    disabled={preview.totalCommits === 0 || from > to}
                    onClick={() => void handleGenerate(false)}
                  >
                    Update summary
                  </button>
                </aside>
              )}

              <section className="ai-headline-card" aria-label="Executive summary">
                <div className="ai-headline-top">
                  <span className="eyebrow">EXECUTIVE SUMMARY · {formatSummaryRange(result.scope.from, result.scope.to).toUpperCase()}</span>
                  <div className="ai-meta-pills">
                    {summaryTotalPoints > 0 && (
                      <span className="is-accent" title={CONTRIBUTION_FORMULA}>
                        {formatContributions(summaryTotalPoints)} pts
                      </span>
                    )}
                    <span>{formatNumber(result.stats.total_commits)} commits</span>
                    <span>{result.topics.length} {result.topics.length === 1 ? 'topic' : 'topics'}</span>
                    <span>{providerDisplayName(result.provider, result.model)}</span>
                    {result.fallback_used && <span className="is-warn">Fallback</span>}
                    {result.cached && <span>Cached</span>}
                    {result.stats.truncated && (
                      <span title={`Top ${result.stats.analyzed_items} of ${result.stats.unique_items} unique commit groups analyzed`}>
                        Sampled {result.stats.analyzed_items}/{result.stats.unique_items}
                      </span>
                    )}
                  </div>
                </div>
                <p className="ai-headline-text">{result.headline}</p>
              </section>

              {result.topics.length === 0 ? (
                <div className="day-modal-empty">
                  <span aria-hidden="true">○</span>
                  <h3>No topics summarized</h3>
                  <p>No engineering commits matched this timeframe and member selection.</p>
                </div>
              ) : (
                <>
                  <div className="ai-results-toolbar">
                    <div className="metric-switcher" role="tablist" aria-label="Summary grouping">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'by_member'}
                        className={viewMode === 'by_member' ? 'active' : ''}
                        onClick={() => {
                          setViewMode('by_member')
                          setExpandedKeys(new Set())
                        }}
                      >
                        By member ({memberGroups.length})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'by_topic'}
                        className={viewMode === 'by_topic' ? 'active' : ''}
                        onClick={() => {
                          setViewMode('by_topic')
                          setExpandedKeys(new Set())
                        }}
                      >
                        By topic ({unifiedTopics.length})
                      </button>
                    </div>

                    {summaryTotalPoints > 0 && (
                      viewMode === 'by_member' && memberGroups.length > 1 ? (
                        <div
                          className="ai-effort-control"
                          title={`${CONTRIBUTION_FORMULA}. Toggle whether topic circles and percentages are relative to each member or across all members.`}
                        >
                          <span className="ai-effort-legend-dots" aria-hidden="true">
                            <i className="is-sm" />
                            <i className="is-md" />
                            <i className="is-lg" />
                          </span>
                          <span className="ai-effort-control-label">Effort share</span>
                          <div className="metric-switcher ai-effort-switcher" role="group" aria-label="Effort share basis">
                            <button
                              type="button"
                              aria-pressed={effortScope === 'member'}
                              className={effortScope === 'member' ? 'active' : ''}
                              onClick={() => setEffortScope('member')}
                            >
                              Per member
                            </button>
                            <button
                              type="button"
                              aria-pressed={effortScope === 'all'}
                              className={effortScope === 'all' ? 'active' : ''}
                              onClick={() => setEffortScope('all')}
                            >
                              All members
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div
                          className="ai-effort-legend"
                          title={`${CONTRIBUTION_FORMULA}. Topic % shows share of total summarized effort.`}
                        >
                          <span className="ai-effort-legend-dots" aria-hidden="true">
                            <i className="is-sm" />
                            <i className="is-md" />
                            <i className="is-lg" />
                          </span>
                          <span>Effort share (% of total · pts)</span>
                        </div>
                      )
                    )}

                    <div className="ai-toolbar-actions">
                      <button type="button" className="period-filter-reset" onClick={toggleExpandAll}>
                        {allExpanded ? 'Collapse all' : 'Expand all'}
                      </button>
                      <button type="button" className="period-filter-reset" onClick={handleCopyMarkdown}>
                        {copiedMarkdown ? 'Copied Markdown' : 'Copy Markdown'}
                      </button>
                    </div>
                  </div>

                  {viewMode === 'by_member' ? (
                    <div className="ai-member-list">
                      {memberGroups.map(group => {
                        const memberColor = personColors.get(group.personId) ?? 'var(--accent)'
                        const memberTopicsWithPoints = group.topics.filter(t => t.points > 0).length
                        const showTeamShare = memberGroups.length > 1 && group.totalPoints > 0
                        const teamSharePct = showTeamShare
                          ? formatEffortPercent(group.shareOfTeam, {
                              points: group.totalPoints,
                              hasSiblingsWithPoints: membersWithPointsCount > 1,
                            })
                          : null
                        return (
                          <section className="ai-member-card" key={group.personId}>
                            <header className="ai-member-header">
                              <div className="ai-member-identity">
                                {showTeamShare ? (
                                  <EffortBubble
                                    share={group.shareOfTeam}
                                    points={group.totalPoints}
                                    size="md"
                                    layout="inline"
                                    showPercent={false}
                                    tintColor={memberColor}
                                    title={`${teamSharePct} of team effort · ${formatContributions(group.totalPoints)} pts · ${formatNumber(group.totalCommits)} commits`}
                                  />
                                ) : (
                                  <span
                                    className="ai-member-dot"
                                    style={{ background: memberColor }}
                                    aria-hidden="true"
                                  />
                                )}
                                <h3>{group.name}</h3>
                                {showTeamShare && teamSharePct && (
                                  <span
                                    className="ai-member-share-pill"
                                    title={`${teamSharePct} of team effort · ${formatContributions(group.totalPoints)} pts`}
                                  >
                                    {teamSharePct}
                                  </span>
                                )}
                              </div>
                              <div className="ai-member-stats">
                                {group.totalPoints > 0 && (
                                  <>
                                    <span className="ai-member-pts" title={CONTRIBUTION_FORMULA}>
                                      {formatContributions(group.totalPoints)} pts
                                    </span>
                                    <i aria-hidden="true">·</i>
                                  </>
                                )}
                                <span>{group.topics.length} {group.topics.length === 1 ? 'topic' : 'topics'}</span>
                                <i aria-hidden="true">·</i>
                                <span>{formatNumber(group.totalCommits)} {group.totalCommits === 1 ? 'commit' : 'commits'}</span>
                                <i aria-hidden="true">·</i>
                                <span>{group.repos.length} {group.repos.length === 1 ? 'repo' : 'repos'}</span>
                              </div>
                            </header>
                            <div className="ai-member-topics">
                              {group.topics.length > 0 ? (
                                group.topics.map(topic =>
                                  renderMemberTopicRow(group.personId, group.name, topic, memberTopicsWithPoints),
                                )
                              ) : (
                                <p className="ai-member-no-topics">Only merge or housekeeping commits in this range.</p>
                              )}
                            </div>
                          </section>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="ai-topic-list">
                      {unifiedTopics.map(entry => renderUnifiedTopicRow(entry.topic, entry.points, entry.share))}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
