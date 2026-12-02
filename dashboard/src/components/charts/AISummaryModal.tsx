import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useFilters } from '../../context/FilterContext'
import { useAISummary } from '../../hooks/useAISummary'
import type {
  AISummaryCommit,
  AISummaryDetail,
  AISummaryInitialScope,
  AISummaryScope,
  AISummaryTopic,
  AISummaryViewMode,
  TopicCategory,
} from '../../types/aiSummary'
import type { MetricsData } from '../../types/metrics'
import {
  buildScopeCacheKey,
  computeScopePreview,
  formatSummaryMarkdown,
  formatSummaryRange,
  groupTopicsByMember,
  type MemberTopicItem,
} from '../../utils/aiSummary'
import { personColorMap } from '../../utils/colors'
import { addDays, daysBetween, parseISODate, toISODate } from '../../utils/dateUtils'
import { formatCompact, formatDate, formatNumber } from '../../utils/formatters'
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

const COMMIT_PREVIEW_LIMIT = 8

function commitGithubUrl(commit: AISummaryCommit, data: MetricsData): string | null {
  const github = data.repos[commit.repo]?.github
  return github?.owner && github?.name
    ? `https://github.com/${github.owner}/${github.name}/commit/${commit.sha}`
    : null
}

function providerDisplayName(provider: 'openai' | 'workers_ai' | null, model: string | null): string {
  if (provider === 'openai') return model ? `OpenAI · ${model}` : 'OpenAI'
  if (provider === 'workers_ai') {
    const shortModel = model ? model.split('/').pop() ?? model : 'Workers AI'
    return `Workers AI · ${shortModel}`
  }
  return 'AI'
}

interface DrilldownCommitsProps {
  commits: AISummaryCommit[]
  data: MetricsData
  personNameById: Map<string, string>
  showAuthor: boolean
}

function DrilldownCommits({ commits, data, personNameById, showAuthor }: DrilldownCommitsProps) {
  const [showAll, setShowAll] = useState(false)
  if (commits.length === 0) return null

  const visible = showAll ? commits : commits.slice(0, COMMIT_PREVIEW_LIMIT)
  const hiddenCount = commits.length - visible.length

  return (
    <div className="ai-drilldown-commits">
      <div className="ai-drilldown-subheading">
        <span>Underlying Git commits</span>
        <small>{formatNumber(commits.length)} {commits.length === 1 ? 'commit' : 'commits'}</small>
      </div>
      <ul>
        {visible.map(commit => {
          const url = commitGithubUrl(commit, data)
          const repoName = data.repos[commit.repo]?.display_name ?? commit.repo
          return (
            <li key={commit.sha}>
              <time dateTime={commit.date}>{formatDate(commit.date, { month: 'short', day: 'numeric' })}</time>
              <div className="ai-commit-body">
                <strong>{commit.subject}</strong>
                <span className="ai-commit-meta">
                  {showAuthor && (
                    <>
                      <span>{personNameById.get(commit.person) ?? commit.person}</span>
                      <i aria-hidden="true">/</i>
                    </>
                  )}
                  <span>{repoName}</span>
                  <i aria-hidden="true">/</i>
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer">{commit.sha.slice(0, 7)} ↗</a>
                  ) : (
                    <code>{commit.sha.slice(0, 7)}</code>
                  )}
                </span>
              </div>
              <span className="ai-commit-lines">
                <b className="added-number">+{formatCompact(commit.lines_added)}</b>
                {commit.lines_deleted > 0 && <b className="deleted-number">−{formatCompact(commit.lines_deleted)}</b>}
              </span>
            </li>
          )
        })}
      </ul>
      {hiddenCount > 0 && (
        <button type="button" className="ai-show-more-commits" onClick={() => setShowAll(true)}>
          Show all {formatNumber(commits.length)} commits (+{formatNumber(hiddenCount)} more)
        </button>
      )}
    </div>
  )
}

interface DrilldownDetailsProps {
  details: AISummaryDetail[]
  commits: AISummaryCommit[]
  data: MetricsData
  personNameById: Map<string, string>
  showAuthor: boolean
  collaborators?: string[]
}

function TopicDrilldown({
  details,
  commits,
  data,
  personNameById,
  showAuthor,
  collaborators = [],
}: DrilldownDetailsProps) {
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
            <small>{details.length} {details.length === 1 ? 'item' : 'items'}</small>
          </div>
          <ul className="ai-detail-bullets">
            {details.map(detail => (
              <li key={detail.id}>
                <span className="ai-detail-bullet-dot" aria-hidden="true" />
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
                    {detail.commit_count > 0 && (
                      <small>{detail.commit_count} {detail.commit_count === 1 ? 'commit' : 'commits'}</small>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <DrilldownCommits
        commits={commits}
        data={data}
        personNameById={personNameById}
        showAuthor={showAuthor}
      />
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

  const allExpandKeys = useMemo(() => {
    if (!result) return []
    if (viewMode === 'by_member') {
      return memberGroups.flatMap(group => group.topics.map(topic => `m:${group.personId}:${topic.topicId}`))
    }
    return result.topics.map(topic => `t:${topic.id}`)
  }, [memberGroups, result, viewMode])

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
    const md = formatSummaryMarkdown(result, viewMode, data)
    void navigator.clipboard.writeText(md).then(() => {
      setCopiedMarkdown(true)
      window.setTimeout(() => setCopiedMarkdown(false), 1800)
    })
  }

  function renderMemberTopicRow(personId: string, topic: MemberTopicItem) {
    const key = `m:${personId}:${topic.topicId}`
    const expanded = expandedKeys.has(key)
    return (
      <article className={`ai-topic-row${expanded ? ' is-expanded' : ''}`} key={key}>
        <button
          type="button"
          className="ai-topic-trigger"
          aria-expanded={expanded}
          onClick={() => toggleExpand(key)}
        >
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
            <span className="ai-topic-count">
              {formatNumber(topic.commitCount)} {topic.commitCount === 1 ? 'commit' : 'commits'}
            </span>
            <span className={`ai-topic-chevron${expanded ? ' is-open' : ''}`} aria-hidden="true">▾</span>
          </div>
        </button>

        {expanded && (
          <TopicDrilldown
            details={topic.details}
            commits={topic.commits}
            data={data}
            personNameById={personNameById}
            showAuthor={false}
            collaborators={topic.collaborators}
          />
        )}
      </article>
    )
  }

  function renderUnifiedTopicRow(topic: AISummaryTopic) {
    const key = `t:${topic.id}`
    const expanded = expandedKeys.has(key)
    return (
      <article className={`ai-topic-card${expanded ? ' is-expanded' : ''}`} key={key}>
        <button
          type="button"
          className="ai-topic-trigger"
          aria-expanded={expanded}
          onClick={() => toggleExpand(key)}
        >
          <span className={`ai-category-pill cat-${topic.category}`}>
            {CATEGORY_LABELS[topic.category]}
          </span>
          <div className="ai-topic-main">
            <strong>{topic.title}</strong>
            <p>{topic.summary}</p>
            <div className="ai-topic-contributors">
              {topic.contributors.map(contributor => (
                <span key={contributor.person} className="ai-person-badge">
                  <i style={{ background: personColors.get(contributor.person) ?? 'var(--accent)' }} />
                  <b>{personNameById.get(contributor.person) ?? contributor.person}</b>
                  {contributor.commit_count > 0 && <small>{contributor.commit_count}</small>}
                </span>
              ))}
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
            <span className="ai-topic-count">
              {formatNumber(topic.commit_count)} {topic.commit_count === 1 ? 'commit' : 'commits'}
            </span>
            <span className={`ai-topic-chevron${expanded ? ' is-open' : ''}`} aria-hidden="true">▾</span>
          </div>
        </button>

        {expanded && (
          <div className="ai-unified-drilldown-wrap">
            {topic.contributors.length > 1 && (
              <div className="ai-contributor-roles">
                {topic.contributors.map(contributor => (
                  <div key={contributor.person} className="ai-contributor-role-row">
                    <span className="ai-person-badge">
                      <i style={{ background: personColors.get(contributor.person) ?? 'var(--accent)' }} />
                      <b>{personNameById.get(contributor.person) ?? contributor.person}</b>
                    </span>
                    <p>{contributor.role}</p>
                  </div>
                ))}
              </div>
            )}
            <TopicDrilldown
              details={topic.details}
              commits={topic.commits}
              data={data}
              personNameById={personNameById}
              showAuthor={topic.contributors.length > 1}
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
                      ? `${formatNumber(preview.totalCommits)} commits across ${preview.members.length} ${preview.members.length === 1 ? 'member' : 'members'} and ${preview.activeRepos} ${preview.activeRepos === 1 ? 'repository' : 'repositories'}. Summaries run only when you click Generate.`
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
                      return (
                        <button
                          key={member.id}
                          type="button"
                          className={`ai-preview-chip${focused ? ' is-focused' : ''}`}
                          onClick={() => toggleMemberChip(member.id)}
                          title={focused ? 'Click to reset to all members' : `Focus summary on ${member.name}`}
                        >
                          <i style={{ background: personColors.get(member.id) ?? 'var(--accent)' }} />
                          <strong>{member.name}</strong>
                          <span>{formatNumber(member.commits)} commits · {member.repos} {member.repos === 1 ? 'repo' : 'repos'}</span>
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
                <small>On-demand · high-level topics with one-click drilldown to deliverables &amp; Git commits</small>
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
                        By topic ({result.topics.length})
                      </button>
                    </div>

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
                      {memberGroups.map(group => (
                        <section className="ai-member-card" key={group.personId}>
                          <header className="ai-member-header">
                            <div className="ai-member-identity">
                              <span
                                className="ai-member-dot"
                                style={{ background: personColors.get(group.personId) ?? 'var(--accent)' }}
                                aria-hidden="true"
                              />
                              <h3>{group.name}</h3>
                            </div>
                            <div className="ai-member-stats">
                              <span>{group.topics.length} {group.topics.length === 1 ? 'topic' : 'topics'}</span>
                              <i aria-hidden="true">·</i>
                              <span>{formatNumber(group.totalCommits)} commits</span>
                              <i aria-hidden="true">·</i>
                              <span>{group.repos.length} {group.repos.length === 1 ? 'repo' : 'repos'}</span>
                            </div>
                          </header>
                          <div className="ai-member-topics">
                            {group.topics.length > 0 ? (
                              group.topics.map(topic => renderMemberTopicRow(group.personId, topic))
                            ) : (
                              <p className="ai-member-no-topics">Only merge or housekeeping commits in this range.</p>
                            )}
                          </div>
                        </section>
                      ))}
                    </div>
                  ) : (
                    <div className="ai-topic-list">
                      {result.topics.map(topic => renderUnifiedTopicRow(topic))}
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
