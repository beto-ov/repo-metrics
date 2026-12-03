import { describe, expect, it } from 'vitest'
import type { AISummaryResponse } from '../types/aiSummary'
import type { MetricsData, RawActivityRow } from '../types/metrics'
import {
  computeEffortShares,
  computeScopePreview,
  effortCircleMetrics,
  formatEffortPercent,
  formatSummaryMarkdown,
  groupTopicsByMember,
} from './aiSummary'

function makeRow(overrides: Partial<RawActivityRow>): RawActivityRow {
  const eng = {
    additions: 20,
    deletions: 5,
    updated_lines: 5,
    lines_added: 15,
    lines_deleted: 0,
    changed_lines: 25,
    files_changed: 2,
  }
  return {
    date: '2026-12-01',
    repo: 'ov-cms',
    person: 'beto',
    commits: 3,
    local_commits: 0,
    merge_commits: 0,
    ...eng,
    commit_types: { feature: 3, fix: 0, refactor: 0, test: 0, docs: 0, chore: 0, other: 0 },
    impact: {
      engineering: eng,
      generated: { additions: 0, deletions: 0, updated_lines: 0, lines_added: 0, lines_deleted: 0, changed_lines: 0, files_changed: 0 },
      artifact: { additions: 0, deletions: 0, updated_lines: 0, lines_added: 0, lines_deleted: 0, changed_lines: 0, files_changed: 0 },
      reversal: { additions: 0, deletions: 0, updated_lines: 0, lines_added: 0, lines_deleted: 0, changed_lines: 0, files_changed: 0 },
    },
    ...overrides,
  }
}

const SAMPLE_DATA: MetricsData = {
  schema_version: 3,
  generated_at: '2026-12-01T12:00:00Z',
  owner: 'onevisa-ai',
  repo_count: 2,
  data_range: { earliest_date: '2026-11-01', latest_date: '2026-12-01' },
  data_source: 'local',
  line_metric_note: 'note',
  people: [
    { id: 'beto', name: 'Beto', login: 'beto-ov', avatar_url: '', kind: 'human', commits: 10, local_commits: 0 },
    { id: 'enrico', name: 'Enrico', login: 'enrico-ov', avatar_url: '', kind: 'human', commits: 8, local_commits: 0 },
    { id: 'automation', name: 'Automation', login: 'automation', avatar_url: '', kind: 'automation', commits: 4, local_commits: 0 },
  ],
  activity: [
    makeRow({ date: '2026-12-01', repo: 'ov-cms', person: 'beto', commits: 5, contributions_engineering: 75 }),
    makeRow({ date: '2026-11-28', repo: 'ov-capture-backend', person: 'enrico', commits: 4, contributions_engineering: 25 }),
    makeRow({ date: '2026-11-29', repo: 'ov-capture-backend', person: 'automation', commits: 3, contributions_engineering: 10 }),
    makeRow({ date: '2026-11-10', repo: 'ov-cms', person: 'beto', commits: 2, contributions_engineering: 20 }),
  ],
  commit_log: [],
  aggregate: { totals: { ...makeRow({}), active_days: 3 } },
  repos: {
    'ov-cms': {
      display_name: 'CMS',
      github: { owner: 'onevisa-ai', name: 'ov-cms', historical_owners: [] },
      default_ref: 'origin/main',
      totals: { ...makeRow({}), active_days: 1 },
      languages: {},
      pr_counts: {},
      issue_counts: {},
      warnings: [],
    },
    'ov-capture-backend': {
      display_name: 'Capture Backend',
      github: { owner: 'onevisa-ai', name: 'ov-capture-backend', historical_owners: [] },
      default_ref: 'origin/main',
      totals: { ...makeRow({}), active_days: 1 },
      languages: {},
      pr_counts: {},
      issue_counts: {},
      warnings: [],
    },
  },
  warnings: [],
}

const SAMPLE_RESPONSE: AISummaryResponse = {
  ok: true,
  cached: false,
  provider: 'openai',
  model: 'gpt-6.1-terra',
  fallback_used: false,
  generated_at: '2026-12-01T12:00:00Z',
  scope: { from: '2026-11-25', to: '2026-12-01', people: [], repos: [], includeAutomation: false },
  stats: {
    total_commits: 9,
    filtered_noise: 0,
    unique_items: 4,
    analyzed_items: 4,
    truncated: false,
    people: [
      { id: 'beto', name: 'Beto', total_commits: 5, signal_commits: 5, repos: ['ov-cms', 'ov-capture-backend'] },
      { id: 'enrico', name: 'Enrico', total_commits: 4, signal_commits: 4, repos: ['ov-capture-backend'] },
    ],
  },
  headline: 'Delivered Template Studio Inbox and Modular Credits billing.',
  topics: [
    {
      id: 'topic-1',
      title: 'Template Studio Change Inbox',
      summary: 'Added review inbox and backend approval gates.',
      category: 'feature',
      contributors: [
        { person: 'beto', role: 'Built CMS inbox UI and approval endpoints', commit_count: 5, repos: ['ov-cms', 'ov-capture-backend'] },
        { person: 'enrico', role: 'Reviewed backend gate migrations', commit_count: 1, repos: ['ov-capture-backend'] },
      ],
      repos: ['ov-cms', 'ov-capture-backend'],
      commit_count: 6,
      changed_lines: 600,
      details: [
        {
          id: 'd1',
          label: 'Added Change Review Inbox tab in CMS',
          person: 'beto',
          repos: ['ov-cms'],
          commit_count: 5,
          commits: [],
        },
        {
          id: 'd2',
          label: 'Added approval gate schema migration',
          person: 'enrico',
          repos: ['ov-capture-backend'],
          commit_count: 1,
          commits: [],
        },
      ],
      commits: [
        {
          sha: '1111111',
          date: '2026-12-01',
          timestamp: '2026-12-01T10:00:00Z',
          repo: 'ov-cms',
          person: 'beto',
          subject: 'feat(studio): inbox tab',
          type: 'feature',
          lines_added: 300,
          updated_lines: 20,
          lines_deleted: 10,
          changed_lines: 330,
        },
        {
          sha: '2222222',
          date: '2026-11-29',
          timestamp: '2026-11-29T10:00:00Z',
          repo: 'ov-capture-backend',
          person: 'enrico',
          subject: 'feat(studio): migration',
          type: 'feature',
          lines_added: 50,
          updated_lines: 0,
          lines_deleted: 0,
          changed_lines: 50,
        },
      ],
    },
  ],
}

describe('aiSummary utilities', () => {
  it('excludes automation by default in computeScopePreview unless included', () => {
    const humanOnly = computeScopePreview(SAMPLE_DATA, {
      from: '2026-11-25',
      to: '2026-12-01',
      people: [],
      repos: [],
      includeAutomation: false,
    })
    expect(humanOnly.totalCommits).toBe(9)
    expect(humanOnly.totalPoints).toBe(100)
    expect(humanOnly.members.map(m => m.id)).toEqual(['beto', 'enrico'])
    expect(humanOnly.members[0].share).toBeCloseTo(0.75, 4)
    expect(humanOnly.members[1].share).toBeCloseTo(0.25, 4)

    const withBots = computeScopePreview(SAMPLE_DATA, {
      from: '2026-11-25',
      to: '2026-12-01',
      people: [],
      repos: [],
      includeAutomation: true,
    })
    expect(withBots.totalCommits).toBe(12)
    expect(withBots.totalPoints).toBe(110)
    expect(withBots.members.map(m => m.id)).toEqual(['beto', 'enrico', 'automation'])
  })

  it('groups topics per member with filtered details, commits, effort points, shares, and collaborators', () => {
    const groups = groupTopicsByMember(SAMPLE_RESPONSE, SAMPLE_DATA)
    expect(groups.map(g => g.personId)).toEqual(['beto', 'enrico'])

    const beto = groups[0]
    expect(beto.topics).toHaveLength(1)
    expect(beto.topics[0].details.map(d => d.id)).toEqual(['d1'])
    expect(beto.topics[0].commits.map(c => c.sha)).toEqual(['1111111'])
    expect(beto.topics[0].collaborators).toEqual(['enrico'])
    expect(beto.topics[0].points).toBeCloseTo(19.2, 1)
    expect(beto.topics[0].shareOfMember).toBeCloseTo(1, 4)
    expect(beto.shareOfTeam).toBeGreaterThan(0.7)

    const enrico = groups[1]
    expect(enrico.topics[0].details.map(d => d.id)).toEqual(['d2'])
    expect(enrico.topics[0].collaborators).toEqual(['beto'])
    expect(enrico.topics[0].points).toBeCloseTo(8.1, 1)
    expect(beto.shareOfTeam + enrico.shareOfTeam).toBeCloseTo(1, 4)
  })

  it('caps sampled All members topic shares at the member team share', () => {
    const sampled: AISummaryResponse = {
      ...SAMPLE_RESPONSE,
      stats: {
        ...SAMPLE_RESPONSE.stats,
        truncated: true,
        total_points: 1000,
        people: [
          { id: 'beto', name: 'Beto', total_commits: 80, signal_commits: 80, total_points: 900, signal_points: 900, repos: ['ov-cms'] },
          { id: 'enrico', name: 'Enrico', total_commits: 5, signal_commits: 5, total_points: 100, signal_points: 100, repos: ['ov-capture-backend'] },
        ],
      },
      topics: [
        {
          ...SAMPLE_RESPONSE.topics[0],
          points: 500,
          contributors: [
            { person: 'beto', role: 'Lead', commit_count: 40, points: 400, repos: ['ov-cms'] },
            { person: 'enrico', role: 'Support', commit_count: 5, points: 100, repos: ['ov-capture-backend'] },
          ],
        },
      ],
    }
    const groups = groupTopicsByMember(sampled, SAMPLE_DATA)
    const enrico = groups.find(g => g.personId === 'enrico')!
    expect(enrico.shareOfTeam).toBeCloseTo(0.1, 4)
    expect(enrico.topics[0].shareOfTeam).toBeCloseTo(0.1, 4)
    expect(enrico.topics[0].shareOfTeam).toBeLessThanOrEqual(enrico.shareOfTeam + 1e-6)
  })

  it('computes effort shares, clean percentages, and proportional tinted circle metrics', () => {
    expect(computeEffortShares([60, 30, 10])).toEqual([0.6, 0.3, 0.1])
    expect(computeEffortShares([0, 0])).toEqual([0, 0])

    expect(formatEffortPercent(0.624)).toBe('62%')
    expect(formatEffortPercent(0.002, { points: 1 })).toBe('<1%')
    expect(formatEffortPercent(0.998, { points: 500, hasSiblingsWithPoints: true })).toBe('99%')
    expect(formatEffortPercent(1, { points: 500, hasSiblingsWithPoints: false })).toBe('100%')
    expect(formatEffortPercent(0)).toBe('0%')

    const empty = effortCircleMetrics(0, 'lg')
    const tiny = effortCircleMetrics(0.02, 'lg')
    const medium = effortCircleMetrics(0.25, 'lg')
    const huge = effortCircleMetrics(0.9, 'lg')
    expect(empty.diameter).toBeLessThan(tiny.diameter)
    expect(tiny.diameter).toBeLessThan(medium.diameter)
    expect(medium.diameter).toBeLessThan(huge.diameter)
    expect(tiny.fillPercent).toBeLessThan(huge.fillPercent)
    expect(tiny.borderPercent).toBeLessThan(huge.borderPercent)
  })

  it('formats concise markdown with effort shares for both member and topic views', () => {
    const memberMd = formatSummaryMarkdown(SAMPLE_RESPONSE, 'by_member', SAMPLE_DATA, 'member')
    expect(memberMd).toContain('### Beto (70% · 19 pts · 5 commits)')
    expect(memberMd).toContain('**Template Studio Change Inbox** — 100%')
    expect(memberMd).toContain('Added Change Review Inbox tab in CMS')

    const allMembersMd = formatSummaryMarkdown(SAMPLE_RESPONSE, 'by_member', SAMPLE_DATA, 'all')
    expect(allMembersMd).toContain('### Beto (70% · 19 pts · 5 commits)')
    expect(allMembersMd).toContain('**Template Studio Change Inbox** — 70%')
    expect(allMembersMd).toContain('### Enrico (30% · 8 pts · 4 commits)')
    expect(allMembersMd).toContain('**Template Studio Change Inbox** — 30%')

    const topicMd = formatSummaryMarkdown(SAMPLE_RESPONSE, 'by_topic', SAMPLE_DATA)
    expect(topicMd).toContain('### Template Studio Change Inbox — 100% · Beto, Enrico')
    expect(topicMd).toContain('**Enrico**: Added approval gate schema migration')
  })
})
