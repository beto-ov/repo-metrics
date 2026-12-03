import { describe, expect, it } from 'vitest'
import { buildFilterQuery } from '../context/FilterContext'
import type { ActivityRow, FilterState, MetricsData, RawActivityRow } from '../types/metrics'
import { commitContribution, formatContributions } from './contributions'
import { getFilteredActivity, getSummaryStats } from './dataTransformers'
import { addMonths, endOfMonth, parseISODate, startOfMonth, toMonthKey } from './dateUtils'
import { isPullRequestCommit } from './pullRequests'
import {
  buildDailyContributionsByMember,
  buildPeriodKeys,
  buildTimeline,
  buildWorkMix,
  periodSelectionForBucket,
} from './timeline'

function makeImpact(additions: number, deletions: number) {
  const updated = Math.min(additions, deletions)
  return {
    additions,
    deletions,
    updated_lines: updated,
    lines_added: additions - updated,
    lines_deleted: deletions - updated,
    changed_lines: additions + deletions,
    files_changed: 1,
  }
}

function makeRawRow(overrides: Partial<RawActivityRow> = {}): RawActivityRow {
  const eng = makeImpact(40, 10)
  return {
    date: '2026-11-10',
    repo: 'ov-admin',
    person: 'beto',
    commits: 2,
    local_commits: 0,
    merge_commits: 1,
    prs: 1,
    reversals: 0,
    contributions_engineering: 16,
    contributions_raw: 22,
    size_buckets: { small: 1, medium: 1, large: 0, xlarge: 0 },
    size_buckets_raw: { small: 0, medium: 2, large: 0, xlarge: 0 },
    ...eng,
    commit_types: { feature: 1, fix: 1, refactor: 0, test: 0, docs: 0, chore: 0, other: 0 },
    impact: {
      engineering: eng,
      generated: makeImpact(10, 0),
      artifact: makeImpact(0, 0),
      reversal: makeImpact(0, 0),
    },
    ...overrides,
  }
}

function makeMetricsData(activity: RawActivityRow[]): MetricsData {
  return {
    schema_version: 3,
    generated_at: '2026-12-01T00:00:00Z',
    owner: 'onevisa-ai',
    repo_count: 2,
    data_range: { earliest_date: '2026-11-01', latest_date: '2026-11-30' },
    data_source: 'local git history',
    line_metric_note: 'test note',
    people: [
      { id: 'beto', name: 'Beto', login: 'beto-ov', avatar_url: '', kind: 'human', commits: 10, local_commits: 0 },
      { id: 'enrico', name: 'Enrico', login: 'enrico-ov', avatar_url: '', kind: 'human', commits: 5, local_commits: 0 },
    ],
    activity,
    commit_log: [],
    aggregate: {
      totals: { ...makeRawRow(), active_days: 1 },
    },
    repos: {
      'ov-admin': {
        display_name: 'Admin',
        github: { owner: 'onevisa-ai', name: 'ov-admin', historical_owners: [] },
        default_ref: 'origin/main',
        totals: { ...makeRawRow(), active_days: 1 },
        languages: { TypeScript: 1000 },
        pr_counts: {},
        issue_counts: {},
        warnings: [],
      },
      'ov-cms': {
        display_name: 'CMS',
        github: { owner: 'onevisa-ai', name: 'ov-cms', historical_owners: [] },
        default_ref: 'origin/main',
        totals: { ...makeRawRow(), active_days: 1 },
        languages: { TypeScript: 500 },
        pr_counts: {},
        issue_counts: {},
        warnings: [],
      },
    },
    warnings: [],
  }
}

describe('contributions', () => {
  it('scores commits as 1 + sqrt(changedLines)', () => {
    expect(commitContribution(0)).toBe(1)
    expect(commitContribution(100)).toBe(11)
    expect(commitContribution(-5)).toBe(1)
    expect(formatContributions(12_345)).toBe('12.3K')
    expect(formatContributions(420)).toBe('420')
  })
})

describe('pullRequests', () => {
  it('prefers explicit pr flag and falls back to subject matching', () => {
    expect(isPullRequestCommit({ subject: 'anything', pr: true })).toBe(true)
    expect(isPullRequestCommit({ subject: 'Merge pull request #12 from a/b', pr: false })).toBe(false)
    expect(isPullRequestCommit({ subject: 'Merge pull request #42 from onevisa-ai/feat' })).toBe(true)
    expect(isPullRequestCommit({ subject: 'feat: add timeline (#123)' })).toBe(true)
    expect(isPullRequestCommit({ subject: 'Revert "Merge pull request #42 from onevisa-ai/feat"' })).toBe(false)
    expect(isPullRequestCommit({ subject: 'fix: local tweak' })).toBe(false)
  })
})

describe('dateUtils month helpers', () => {
  it('computes month keys, month stepping, and end-of-month bounds', () => {
    expect(toMonthKey(startOfMonth(parseISODate('2026-02-15')))).toBe('2026-02')
    expect(toMonthKey(addMonths(startOfMonth(parseISODate('2026-11-10')), 2))).toBe('2027-01')
    expect(endOfMonth('2026-02')).toBe('2026-02-28')
    expect(endOfMonth('2024-02')).toBe('2024-02-29')
  })
})

describe('FilterContext URL sync', () => {
  it('omits defaults and serializes custom filters cleanly', () => {
    const defaultRange = { from: parseISODate('2026-01-01'), to: parseISODate('2026-12-01') }
    const defaultState: FilterState = {
      selectedRepos: [],
      selectedPeople: [],
      dateRange: defaultRange,
      impactMode: 'engineering',
    }
    expect(buildFilterQuery(defaultState, defaultRange)).toBe('')

    const customState: FilterState = {
      selectedRepos: ['ov-cms', 'ov-admin'],
      selectedPeople: ['beto'],
      dateRange: { from: parseISODate('2026-11-01'), to: parseISODate('2026-11-30') },
      impactMode: 'raw',
    }
    expect(buildFilterQuery(customState, defaultRange)).toBe(
      '?repos=ov-cms%2Cov-admin&people=beto&from=2026-11-01&to=2026-11-30&impact=raw',
    )
  })
})

describe('dataTransformers', () => {
  it('uses precomputed contributions, prs, reversals, and mode-specific size buckets', () => {
    const raw = makeRawRow({ reversals: 1 })
    const data = makeMetricsData([raw])
    const range = { from: parseISODate('2026-11-01'), to: parseISODate('2026-11-30') }

    const engRows = getFilteredActivity(data, {
      selectedRepos: [],
      selectedPeople: [],
      dateRange: range,
      impactMode: 'engineering',
    })
    expect(engRows).toHaveLength(1)
    expect(engRows[0].contributions).toBe(16)
    expect(engRows[0].prs).toBe(1)
    expect(engRows[0].size_buckets.small).toBe(1)

    const summary = getSummaryStats(engRows, data, {
      selectedRepos: [],
      selectedPeople: [],
      dateRange: range,
      impactMode: 'engineering',
    })
    expect(summary.prs).toBe(1)
    expect(summary.commits_per_pr).toBe(2)
    expect(summary.revert_rate).toBe(50)

    const rawRows = getFilteredActivity(data, {
      selectedRepos: [],
      selectedPeople: [],
      dateRange: range,
      impactMode: 'raw',
    })
    expect(rawRows[0].contributions).toBe(22)
    expect(rawRows[0].size_buckets.medium).toBe(2)
  })
})

describe('ActivityTimeline bucketing and rolling average', () => {
  it('fills contiguous empty slots and clamps drilldown period selection', () => {
    const range = { from: parseISODate('2026-11-01'), to: parseISODate('2026-11-05') }
    expect(buildPeriodKeys(range, 'day')).toEqual([
      '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05',
    ])
    expect(buildPeriodKeys({ from: parseISODate('2026-10-15'), to: parseISODate('2026-12-01') }, 'month')).toEqual([
      '2026-10', '2026-11', '2026-12',
    ])
    expect(periodSelectionForBucket('2026-11', 'month', range)).toEqual({
      from: '2026-11-01',
      to: '2026-11-05',
    })
  })

  it('stacks by member and by repo with consistent totals and rolling average', () => {
    const rawRows = [
      makeRawRow({ date: '2026-11-01', repo: 'ov-admin', person: 'beto', commits: 4, prs: 2 }),
      makeRawRow({ date: '2026-11-01', repo: 'ov-cms', person: 'enrico', commits: 2, prs: 1 }),
      makeRawRow({ date: '2026-11-03', repo: 'ov-admin', person: 'beto', commits: 6, prs: 3 }),
    ]
    const data = makeMetricsData(rawRows)
    const range = { from: parseISODate('2026-11-01'), to: parseISODate('2026-11-03') }
    const activity: ActivityRow[] = getFilteredActivity(data, {
      selectedRepos: [],
      selectedPeople: [],
      dateRange: range,
      impactMode: 'engineering',
    })

    const byMember = buildTimeline(activity, [], data, range, 'prs', 'day', 'people')
    expect(byMember.total).toBe(6)
    expect(byMember.buckets).toHaveLength(3)
    expect(byMember.buckets[0].actual_total).toBe(3)
    expect(byMember.buckets[1].actual_total).toBe(0)
    expect(byMember.buckets[2].actual_total).toBe(3)
    expect(byMember.buckets[2].rolling_avg).toBe(2)
    expect(byMember.series.map(s => s.id)).toEqual(['beto', 'enrico'])

    const byRepo = buildTimeline(activity, [], data, range, 'commits', 'month', 'repos')
    expect(byRepo.total).toBe(12)
    expect(byRepo.buckets).toHaveLength(1)
    expect(byRepo.series.map(s => s.id)).toEqual(['ov-admin', 'ov-cms'])
  })

  it('builds daily contributions stacked by member while preserving idle days', () => {
    const rawRows = [
      makeRawRow({ date: '2026-11-01', repo: 'ov-admin', person: 'beto', commits: 4, contributions_engineering: 40 }),
      makeRawRow({ date: '2026-11-01', repo: 'ov-cms', person: 'enrico', commits: 2, contributions_engineering: 15 }),
      makeRawRow({ date: '2026-11-03', repo: 'ov-admin', person: 'beto', commits: 6, contributions_engineering: 60 }),
    ]
    const data = makeMetricsData(rawRows)
    const range = { from: parseISODate('2026-11-01'), to: parseISODate('2026-11-03') }
    const activity = getFilteredActivity(data, {
      selectedRepos: [],
      selectedPeople: [],
      dateRange: range,
      impactMode: 'engineering',
    })

    const stacked = buildDailyContributionsByMember(activity, data, range.from, range.to)
    expect(stacked.totalContributions).toBe(115)
    expect(stacked.series.map(s => s.id)).toEqual(['beto', 'enrico'])
    expect(stacked.series.map(s => s.total)).toEqual([100, 15])
    expect(stacked.days).toHaveLength(3)
    expect(stacked.days[0].contributions).toBe(55)
    expect(stacked.days[0].member_beto).toBe(40)
    expect(stacked.days[0].member_enrico).toBe(15)
    expect(stacked.days[1].contributions).toBe(0)
    expect(stacked.days[1].member_beto).toBe(0)
    expect(stacked.days[2].contributions).toBe(60)
    expect(stacked.days[2].member_beto).toBe(60)
  })
})

describe('WorkMixTimeline', () => {
  it('computes 100%-stacked shares and raw counts per month', () => {
    const rawRows = [
      makeRawRow({
        date: '2026-11-10',
        commit_types: { feature: 3, fix: 1, refactor: 0, test: 0, docs: 0, chore: 0, other: 0 },
      }),
    ]
    const data = makeMetricsData(rawRows)
    const range = { from: parseISODate('2026-11-01'), to: parseISODate('2026-11-30') }
    const activity = getFilteredActivity(data, {
      selectedRepos: [],
      selectedPeople: [],
      dateRange: range,
      impactMode: 'engineering',
    })
    const mix = buildWorkMix(activity, range, 'month', 'percent')
    expect(mix.grandTotal).toBe(4)
    expect(mix.buckets[0].plot_feature).toBe(75)
    expect(mix.buckets[0].plot_fix).toBe(25)
  })
})
