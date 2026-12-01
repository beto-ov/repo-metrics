import type {
  ActivityRow,
  CommitRecord,
  CommitType,
  DailyMetrics,
  FilterState,
  HourlyMetrics,
  ImpactBreakdown,
  ImpactCategory,
  MetricsData,
  NamedMetrics,
  RawActivityRow,
  RawCommitRecord,
  ScoredMetrics,
  SizeBucket,
  SizeBuckets,
  SummaryStats,
  WeeklyMetrics,
} from '../types/metrics'
import { activityKey, commitContributionFor, getContributionIndex } from './contributions'
import { addDays, daysBetween, isWithinRange, parseISODate, startOfWeek, toISODate } from './dateUtils'
import { getTimezoneOption, hourInZone } from './timezones'

export const COMMIT_TYPES: CommitType[] = ['feature', 'fix', 'refactor', 'test', 'docs', 'chore', 'other']
export const SIZE_BUCKETS: SizeBucket[] = ['small', 'medium', 'large', 'xlarge']

const NUMBER_FIELDS: (keyof Omit<ScoredMetrics, 'commit_types' | 'impact' | 'size_buckets' | 'size_buckets_raw' | 'contributions_engineering' | 'contributions_raw'>)[] = [
  'contributions',
  'commits',
  'local_commits',
  'merge_commits',
  'prs',
  'reversals',
  'additions',
  'deletions',
  'updated_lines',
  'lines_added',
  'lines_deleted',
  'changed_lines',
  'files_changed',
]

const IMPACT_FIELDS: (keyof ImpactBreakdown[ImpactCategory])[] = ['additions', 'deletions', 'updated_lines', 'lines_added', 'lines_deleted', 'changed_lines', 'files_changed']
const IMPACT_CATEGORIES: ImpactCategory[] = ['engineering', 'generated', 'artifact', 'reversal']

function emptySizeBuckets(): SizeBuckets {
  return { small: 0, medium: 0, large: 0, xlarge: 0 }
}

function emptyImpact(): ImpactBreakdown {
  const values = () => ({ additions: 0, deletions: 0, updated_lines: 0, lines_added: 0, lines_deleted: 0, changed_lines: 0, files_changed: 0 })
  return { engineering: values(), generated: values(), artifact: values(), reversal: values() }
}

export function emptyActivityMetrics(): ScoredMetrics {
  return {
    contributions: 0,
    commits: 0,
    local_commits: 0,
    merge_commits: 0,
    prs: 0,
    reversals: 0,
    size_buckets: emptySizeBuckets(),
    additions: 0,
    deletions: 0,
    updated_lines: 0,
    lines_added: 0,
    lines_deleted: 0,
    changed_lines: 0,
    files_changed: 0,
    commit_types: { feature: 0, fix: 0, refactor: 0, test: 0, docs: 0, chore: 0, other: 0 },
    impact: emptyImpact(),
  }
}

export function addMetrics(target: ScoredMetrics, source: ScoredMetrics): void {
  for (const field of NUMBER_FIELDS) target[field] += source[field]
  for (const bucket of SIZE_BUCKETS) target.size_buckets[bucket] += source.size_buckets?.[bucket] ?? 0
  for (const type of COMMIT_TYPES) target.commit_types[type] += source.commit_types[type] ?? 0
  for (const category of IMPACT_CATEGORIES) {
    for (const field of IMPACT_FIELDS) target.impact[category][field] += source.impact?.[category]?.[field] ?? 0
  }
}

function withActivityImpactMode(item: RawActivityRow, mode: FilterState['impactMode'], fallbackContributions: number): ActivityRow {
  const impact = item.impact ?? emptyImpact()
  const precomputed = mode === 'raw' ? item.contributions_raw : item.contributions_engineering
  const contributions = typeof precomputed === 'number' ? precomputed : fallbackContributions
  const prs = item.prs ?? 0
  const reversals = item.reversals ?? 0
  const rawBuckets = mode === 'raw' ? item.size_buckets_raw ?? item.size_buckets : item.size_buckets
  const size_buckets: SizeBuckets = rawBuckets ? { ...emptySizeBuckets(), ...rawBuckets } : emptySizeBuckets()
  if (mode === 'raw') return { ...item, impact, contributions, prs, reversals, size_buckets }
  return { ...item, impact, ...impact.engineering, contributions, prs, reversals, size_buckets }
}

function withCommitImpactMode(item: RawCommitRecord, mode: FilterState['impactMode']): CommitRecord {
  const contribution = commitContributionFor(item, mode)
  if (mode === 'raw') return { ...item, contribution }
  return { ...item, ...item.impact.engineering, contribution }
}

export function getFilteredActivity(data: MetricsData, filters: FilterState): ActivityRow[] {
  const repos = new Set(filters.selectedRepos)
  const people = new Set(filters.selectedPeople)
  let index: Map<string, { engineering: number; raw: number }> | null = null
  return data.activity.filter(
    row =>
      (repos.size === 0 || repos.has(row.repo)) &&
      (people.size === 0 || people.has(row.person)) &&
      isWithinRange(row.date, filters.dateRange.from, filters.dateRange.to),
  ).map(row => {
    const hasPrecomputed = typeof (filters.impactMode === 'raw' ? row.contributions_raw : row.contributions_engineering) === 'number'
    if (hasPrecomputed) {
      return withActivityImpactMode(row, filters.impactMode, 0)
    }
    if (!index) index = getContributionIndex(data)
    const scores = index.get(activityKey(row.date, row.repo, row.person))
    return withActivityImpactMode(row, filters.impactMode, (filters.impactMode === 'raw' ? scores?.raw : scores?.engineering) ?? 0)
  })
}

export function getFilteredCommits(data: MetricsData, filters: FilterState): CommitRecord[] {
  const repos = new Set(filters.selectedRepos)
  const people = new Set(filters.selectedPeople)
  return data.commit_log.filter(
    commit =>
      (repos.size === 0 || repos.has(commit.repo)) &&
      (people.size === 0 || people.has(commit.person)) &&
      isWithinRange(commit.date, filters.dateRange.from, filters.dateRange.to),
  ).map(commit => withCommitImpactMode(commit, filters.impactMode))
}

// `timezone` is a TIMEZONE_OPTIONS id. The default reads each commit on the
// clock its author recorded; any other option re-reads the same instant on one
// shared clock, so a distributed team lands on a comparable 24-hour axis.
export function getHourlyData(commits: CommitRecord[], timezone = 'author'): HourlyMetrics[] {
  const zone = getTimezoneOption(timezone).zone
  const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, commits: 0, changed_lines: 0, contributions: 0 }))
  for (const commit of commits) {
    const hour = zone ? hourInZone(commit.timestamp, zone) : commit.hour
    hourly[hour].commits += 1
    hourly[hour].changed_lines += commit.changed_lines
    hourly[hour].contributions += commit.contribution
  }
  return hourly
}

export function getDailyMetrics(rows: ActivityRow[]): DailyMetrics[] {
  const daily = new Map<string, DailyMetrics>()
  for (const row of rows) {
    const item = daily.get(row.date) ?? { date: row.date, ...emptyActivityMetrics() }
    addMetrics(item, row)
    daily.set(row.date, item)
  }
  return [...daily.values()].sort((a, b) => a.date.localeCompare(b.date))
}

// A day or week with no commits is still part of the period. Charts must plot
// it as an empty slot, otherwise the axis silently closes the gap and an idle
// stretch reads as continuous delivery.
export function fillDailyRange(daily: DailyMetrics[], from: Date, to: Date): DailyMetrics[] {
  const byDate = new Map(daily.map(row => [row.date, row]))
  const series: DailyMetrics[] = []
  for (let cursor = new Date(from); cursor <= to; cursor = addDays(cursor, 1)) {
    const date = toISODate(cursor)
    series.push(byDate.get(date) ?? { date, ...emptyActivityMetrics() })
  }
  return series
}

export function fillWeeklyRange(weekly: WeeklyMetrics[], from: Date, to: Date): WeeklyMetrics[] {
  const byWeek = new Map(weekly.map(row => [row.week_start, row]))
  const series: WeeklyMetrics[] = []
  for (let cursor = startOfWeek(from); cursor <= to; cursor = addDays(cursor, 7)) {
    const week_start = toISODate(cursor)
    series.push(byWeek.get(week_start) ?? { week_start, ...emptyActivityMetrics() })
  }
  return series
}

export function getWeeklyMetrics(rows: ActivityRow[]): WeeklyMetrics[] {
  const weekly = new Map<string, WeeklyMetrics>()
  for (const row of rows) {
    const week = toISODate(startOfWeek(parseISODate(row.date)))
    const item = weekly.get(week) ?? { week_start: week, ...emptyActivityMetrics() }
    addMetrics(item, row)
    weekly.set(week, item)
  }
  return [...weekly.values()].sort((a, b) => a.week_start.localeCompare(b.week_start))
}

export function getRepoTotals(rows: ActivityRow[], data: MetricsData): NamedMetrics[] {
  const totals = new Map<string, NamedMetrics>()
  for (const row of rows) {
    const item = totals.get(row.repo) ?? {
      id: row.repo,
      name: data.repos[row.repo]?.display_name ?? row.repo,
      ...emptyActivityMetrics(),
    }
    addMetrics(item, row)
    totals.set(row.repo, item)
  }
  return [...totals.values()].sort((a, b) => b.contributions - a.contributions)
}

export function getContributorTotals(rows: ActivityRow[], data: MetricsData): NamedMetrics[] {
  const peopleById = new Map(data.people.map(person => [person.id, person]))
  const totals = new Map<string, NamedMetrics>()
  for (const row of rows) {
    const item = totals.get(row.person) ?? {
      id: row.person,
      name: peopleById.get(row.person)?.name ?? row.person,
      ...emptyActivityMetrics(),
    }
    addMetrics(item, row)
    totals.set(row.person, item)
  }
  return [...totals.values()].sort((a, b) => b.contributions - a.contributions)
}

function calculateStreaks(dates: string[], rangeEnd: Date): { current: number; longest: number } {
  if (dates.length === 0) return { current: 0, longest: 0 }
  const unique = [...new Set(dates)].sort()
  let longest = 1
  let run = 1
  for (let index = 1; index < unique.length; index += 1) {
    if (daysBetween(parseISODate(unique[index - 1]), parseISODate(unique[index])) === 1) {
      run += 1
      longest = Math.max(longest, run)
    } else {
      run = 1
    }
  }

  const active = new Set(unique)
  let cursor = new Date(rangeEnd)
  let current = 0
  while (active.has(toISODate(cursor))) {
    current += 1
    cursor = addDays(cursor, -1)
  }
  return { current, longest }
}

export function getSummaryStats(rows: ActivityRow[], data: MetricsData, filters: FilterState): SummaryStats {
  const totals = emptyActivityMetrics()
  const dates = new Set<string>()
  const repos = new Set<string>()
  const people = new Set<string>()
  const humanIds = new Set(data.people.filter(person => person.kind === 'human').map(person => person.id))
  for (const row of rows) {
    addMetrics(totals, row)
    if (row.commits > 0) {
      dates.add(row.date)
      repos.add(row.repo)
      if (humanIds.has(row.person)) people.add(row.person)
    }
  }
  const daily = getDailyMetrics(rows)
  const busiest = [...daily].sort((a, b) => b.commits - a.commits)[0]
  const repoTotals = getRepoTotals(rows, data)
  const streaks = calculateStreaks([...dates], filters.dateRange.to)
  const rangeDays = daysBetween(filters.dateRange.from, filters.dateRange.to) + 1
  return {
    ...totals,
    active_days: dates.size,
    commits_per_pr: totals.prs > 0 ? totals.commits / totals.prs : 0,
    revert_rate: totals.commits > 0 ? (totals.reversals / totals.commits) * 100 : 0,
    contributors: people.size,
    active_repos: repos.size,
    activity_rate: rangeDays > 0 ? (dates.size / rangeDays) * 100 : 0,
    current_streak: streaks.current,
    longest_streak: streaks.longest,
    average_commit_size: totals.commits > 0 ? Math.round(totals.changed_lines / totals.commits) : 0,
    contributions_per_active_day: dates.size > 0 ? totals.contributions / dates.size : 0,
    top_repo: repoTotals[0]?.name ?? '—',
    busiest_day: busiest ? { date: busiest.date, commits: busiest.commits } : null,
  }
}

export function getWeekdayData(daily: DailyMetrics[]): { day: string; commits: number }[] {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const totals = Array<number>(7).fill(0)
  for (const row of daily) totals[parseISODate(row.date).getDay()] += row.commits
  return names.map((day, index) => ({ day, commits: totals[index] }))
}

export function getCommitTypeData(rows: ActivityRow[]): { type: CommitType; commits: number }[] {
  const totals = emptyActivityMetrics().commit_types
  for (const row of rows) {
    for (const type of COMMIT_TYPES) totals[type] += row.commit_types[type] ?? 0
  }
  return COMMIT_TYPES.map(type => ({ type, commits: totals[type] })).sort((a, b) => b.commits - a.commits)
}
