import type { ActivityRow, CommitRecord, CommitType, DateRange, MetricsData, PeriodSelection } from '../types/metrics'
import { personColorMap, STATIC_COLORS } from './colors'
import { COMMIT_TYPES } from './dataTransformers'
import { addDays, addMonths, endOfMonth, parseISODate, startOfMonth, startOfWeek, toISODate, toMonthKey } from './dateUtils'
import { isPullRequestCommit } from './pullRequests'

export type TimelineMetric = 'commits' | 'prs' | 'lines'
export type TimelineGranularity = 'day' | 'week' | 'month'
export type TimelineGrouping = 'all' | 'people' | 'repos'
export type MixGranularity = 'week' | 'month'
export type MixScale = 'percent' | 'count'

export interface StackSeries {
  id: string
  name: string
  color: string
  total: number
  dataKey: string
}

export interface BucketRow {
  period: string
  actual_total: number
  chart_total: number
  actual_added: number
  actual_updated: number
  actual_deleted: number
  chart_added: number
  chart_updated: number
  chart_deleted: number
  rolling_avg: number
  chart_rolling_avg: number
  capped: boolean
  capped_total: number | null
  groupValues: Record<string, number>
  [key: string]: string | number | boolean | null | Record<string, number>
}

export interface TimelineData {
  buckets: BucketRow[]
  series: StackSeries[]
  activeGroupCount: number
  total: number
  average: number
  hasCap: boolean
  ceiling: number
  rollingWindow: number
}

export interface MixBucket {
  period: string
  total: number
  counts: Record<CommitType, number>
  [key: string]: string | number | Record<CommitType, number>
}

export interface DailyContributionStackRow {
  date: string
  contributions: number
  commits: number
  memberValues: Record<string, number>
  [key: string]: string | number | Record<string, number>
}

export interface DailyContributionsByMember {
  days: DailyContributionStackRow[]
  series: StackSeries[]
  totalContributions: number
}

const MAX_STACK_GROUPS = 10
const OTHER_ID = '__other__'
const OTHER_COLOR = '#94a3b8'

const ROLLING_WINDOW: Record<TimelineGranularity, number> = {
  day: 7,
  week: 4,
  month: 3,
}

function percentile95(values: number[]): number {
  if (values.length < 8) return Math.max(...values, 0)
  const sorted = [...values].sort((a, b) => a - b)
  const index = (sorted.length - 1) * 0.95
  const lower = Math.floor(index)
  const upper = Math.ceil(index)
  return (sorted[lower] ?? 0) + ((sorted[upper] ?? 0) - (sorted[lower] ?? 0)) * (index - lower)
}

export function bucketKeyForDate(isoDate: string, granularity: TimelineGranularity): string {
  if (granularity === 'day') return isoDate
  if (granularity === 'week') return toISODate(startOfWeek(parseISODate(isoDate)))
  return isoDate.slice(0, 7)
}

export function buildPeriodKeys(range: DateRange, granularity: TimelineGranularity): string[] {
  const keys: string[] = []
  if (range.from > range.to) return keys

  if (granularity === 'day') {
    for (let cursor = new Date(range.from); cursor <= range.to; cursor = addDays(cursor, 1)) {
      keys.push(toISODate(cursor))
    }
    return keys
  }

  if (granularity === 'week') {
    const end = startOfWeek(range.to)
    for (let cursor = startOfWeek(range.from); cursor <= end; cursor = addDays(cursor, 7)) {
      keys.push(toISODate(cursor))
    }
    return keys
  }

  const end = startOfMonth(range.to)
  for (let cursor = startOfMonth(range.from); cursor <= end; cursor = addMonths(cursor, 1)) {
    keys.push(toMonthKey(cursor))
  }
  return keys
}

export function periodSelectionForBucket(period: string, granularity: TimelineGranularity, range: DateRange): PeriodSelection {
  const minIso = toISODate(range.from)
  const maxIso = toISODate(range.to)
  let from = period
  let to = period
  if (granularity === 'week') {
    to = toISODate(addDays(parseISODate(period), 6))
  } else if (granularity === 'month') {
    from = `${period}-01`
    to = endOfMonth(period)
  }
  const clampedFrom = from < minIso ? minIso : from
  const clampedTo = to > maxIso ? maxIso : to
  return clampedFrom <= clampedTo ? { from: clampedFrom, to: clampedTo } : { from: clampedTo, to: clampedFrom }
}

export function buildTimeline(
  activity: ActivityRow[],
  commits: CommitRecord[],
  data: MetricsData,
  dateRange: DateRange,
  metric: TimelineMetric,
  granularity: TimelineGranularity,
  grouping: TimelineGrouping,
): TimelineData {
  const periodKeys = buildPeriodKeys(dateRange, granularity)
  const rollingWindow = ROLLING_WINDOW[granularity]
  const bucketTotals = new Map<string, { total: number; added: number; updated: number; deleted: number }>()
  const groupBucketValues = new Map<string, Map<string, number>>()
  const groupTotals = new Map<string, number>()

  const addGroupValue = (period: string, groupId: string, amount: number) => {
    if (amount <= 0) return
    groupTotals.set(groupId, (groupTotals.get(groupId) ?? 0) + amount)
    let perBucket = groupBucketValues.get(period)
    if (!perBucket) {
      perBucket = new Map<string, number>()
      groupBucketValues.set(period, perBucket)
    }
    perBucket.set(groupId, (perBucket.get(groupId) ?? 0) + amount)
  }

  const hasPrecomputedPrs = activity.some(row => row.prs > 0) || data.activity.some(row => typeof row.prs === 'number')

  if (metric === 'prs' && !hasPrecomputedPrs) {
    for (const commit of commits) {
      if (!isPullRequestCommit(commit)) continue
      const period = bucketKeyForDate(commit.date, granularity)
      const current = bucketTotals.get(period) ?? { total: 0, added: 0, updated: 0, deleted: 0 }
      current.total += 1
      bucketTotals.set(period, current)
      addGroupValue(period, grouping === 'repos' ? commit.repo : commit.person, 1)
    }
  } else {
    for (const row of activity) {
      const period = bucketKeyForDate(row.date, granularity)
      const current = bucketTotals.get(period) ?? { total: 0, added: 0, updated: 0, deleted: 0 }
      const groupId = grouping === 'repos' ? row.repo : row.person
      if (metric === 'commits') {
        current.total += row.commits
        bucketTotals.set(period, current)
        addGroupValue(period, groupId, row.commits)
      } else if (metric === 'prs') {
        current.total += row.prs
        bucketTotals.set(period, current)
        addGroupValue(period, groupId, row.prs)
      } else {
        const modified = row.lines_added + row.updated_lines + row.lines_deleted
        current.added += row.lines_added
        current.updated += row.updated_lines
        current.deleted += row.lines_deleted
        current.total += modified
        bucketTotals.set(period, current)
        addGroupValue(period, groupId, modified)
      }
    }
  }

  const personColors = personColorMap(data.people)
  const personNames = new Map(data.people.map(person => [person.id, person.name]))
  const repoOrder = Object.keys(data.repos).sort()
  const repoColors = new Map(repoOrder.map((id, index) => [id, STATIC_COLORS[index % STATIC_COLORS.length]]))

  const rankedGroups = [...groupTotals.entries()]
    .filter(([, value]) => value > 0)
    .sort(([, left], [, right]) => right - left)

  const topGroups = rankedGroups.slice(0, MAX_STACK_GROUPS)
  const overflowGroups = rankedGroups.slice(MAX_STACK_GROUPS)
  const topIds = new Set(topGroups.map(([id]) => id))

  const series: StackSeries[] = topGroups.map(([id, value], index) => ({
    id,
    name: grouping === 'repos' ? (data.repos[id]?.display_name ?? id) : (personNames.get(id) ?? id),
    color: grouping === 'repos'
      ? (repoColors.get(id) ?? STATIC_COLORS[index % STATIC_COLORS.length])
      : (personColors.get(id) ?? STATIC_COLORS[index % STATIC_COLORS.length]),
    total: value,
    dataKey: `group_${id}`,
  }))

  if (overflowGroups.length > 0) {
    const otherTotal = overflowGroups.reduce((sum, [, value]) => sum + value, 0)
    series.push({
      id: OTHER_ID,
      name: `Other (${overflowGroups.length})`,
      color: OTHER_COLOR,
      total: otherTotal,
      dataKey: `group_${OTHER_ID}`,
    })
  }

  const rawTotals = periodKeys.map(period => bucketTotals.get(period)?.total ?? 0)
  const activeTotals = rawTotals.filter(value => value > 0)
  const ceiling = percentile95(activeTotals)
  const sortedActive = [...activeTotals].sort((a, b) => b - a)
  const hasCap =
    metric === 'lines' &&
    activeTotals.length >= 8 &&
    rawTotals.some(value => value > ceiling) &&
    (sortedActive[0] ?? 0) >= (sortedActive[1] ?? 0) * 1.5

  let runningSum = 0
  const buckets: BucketRow[] = periodKeys.map((period, index) => {
    const entry = bucketTotals.get(period) ?? { total: 0, added: 0, updated: 0, deleted: 0 }
    const actualTotal = rawTotals[index]
    runningSum += actualTotal
    if (index >= rollingWindow) runningSum -= rawTotals[index - rollingWindow]
    const windowSize = Math.min(index + 1, rollingWindow)
    const rollingAvg = runningSum / windowSize

    const capped = hasCap && actualTotal > ceiling
    const scale = capped ? ceiling / actualTotal : 1
    const perBucket = groupBucketValues.get(period)
    const groupValues: Record<string, number> = {}

    const row: BucketRow = {
      period,
      actual_total: actualTotal,
      chart_total: actualTotal * scale,
      actual_added: entry.added,
      actual_updated: entry.updated,
      actual_deleted: entry.deleted,
      chart_added: entry.added * scale,
      chart_updated: entry.updated * scale,
      chart_deleted: entry.deleted * scale,
      rolling_avg: rollingAvg,
      chart_rolling_avg: hasCap ? Math.min(rollingAvg, ceiling) : rollingAvg,
      capped,
      capped_total: capped ? actualTotal : null,
      groupValues,
    }

    let otherBucketValue = 0
    if (perBucket) {
      for (const [groupId, value] of perBucket.entries()) {
        if (topIds.has(groupId)) {
          groupValues[groupId] = value
        } else {
          otherBucketValue += value
        }
      }
    }
    if (overflowGroups.length > 0 && otherBucketValue > 0) {
      groupValues[OTHER_ID] = otherBucketValue
    }

    for (const item of series) {
      const value = groupValues[item.id] ?? 0
      row[item.dataKey] = value * scale
    }

    return row
  })

  const total = rawTotals.reduce((sum, value) => sum + value, 0)
  const average = buckets.length > 0 ? total / buckets.length : 0

  return {
    buckets,
    series,
    activeGroupCount: rankedGroups.length,
    total,
    average,
    hasCap,
    ceiling,
    rollingWindow,
  }
}

export function buildWorkMix(rows: ActivityRow[], range: DateRange, granularity: MixGranularity, scale: MixScale) {
  const keys = buildPeriodKeys(range, granularity)
  const grouped = new Map<string, Record<CommitType, number>>()
  const overall: Record<CommitType, number> = { feature: 0, fix: 0, refactor: 0, test: 0, docs: 0, chore: 0, other: 0 }

  for (const row of rows) {
    const period = bucketKeyForDate(row.date, granularity)
    const bucket = grouped.get(period) ?? { feature: 0, fix: 0, refactor: 0, test: 0, docs: 0, chore: 0, other: 0 }
    for (const type of COMMIT_TYPES) {
      const value = row.commit_types[type] ?? 0
      bucket[type] += value
      overall[type] += value
    }
    grouped.set(period, bucket)
  }

  const buckets: MixBucket[] = keys.map(period => {
    const counts = grouped.get(period) ?? { feature: 0, fix: 0, refactor: 0, test: 0, docs: 0, chore: 0, other: 0 }
    const total = COMMIT_TYPES.reduce((sum, type) => sum + counts[type], 0)
    const point: MixBucket = { period, total, counts }
    for (const type of COMMIT_TYPES) {
      point[`plot_${type}`] = scale === 'percent' ? (total > 0 ? (counts[type] / total) * 100 : 0) : counts[type]
    }
    return point
  })

  const grandTotal = COMMIT_TYPES.reduce((sum, type) => sum + overall[type], 0)
  return { buckets, overall, grandTotal }
}

export function buildDailyContributionsByMember(
  rows: ActivityRow[],
  data: MetricsData,
  from: Date,
  to: Date,
): DailyContributionsByMember {
  const dayKeys = buildPeriodKeys({ from, to }, 'day')
  const dayTotals = new Map<string, { contributions: number; commits: number }>()
  const memberByDay = new Map<string, Map<string, number>>()
  const memberTotals = new Map<string, number>()

  for (const row of rows) {
    const totals = dayTotals.get(row.date) ?? { contributions: 0, commits: 0 }
    totals.contributions += row.contributions
    totals.commits += row.commits
    dayTotals.set(row.date, totals)

    if (row.contributions > 0) {
      memberTotals.set(row.person, (memberTotals.get(row.person) ?? 0) + row.contributions)
      let perDay = memberByDay.get(row.date)
      if (!perDay) {
        perDay = new Map<string, number>()
        memberByDay.set(row.date, perDay)
      }
      perDay.set(row.person, (perDay.get(row.person) ?? 0) + row.contributions)
    }
  }

  const personColors = personColorMap(data.people)
  const personNames = new Map(data.people.map(person => [person.id, person.name]))

  const ranked = [...memberTotals.entries()]
    .filter(([, value]) => value > 0)
    .sort(([, left], [, right]) => right - left)

  const topMembers = ranked.slice(0, MAX_STACK_GROUPS)
  const overflowMembers = ranked.slice(MAX_STACK_GROUPS)
  const topIds = new Set(topMembers.map(([id]) => id))

  const series: StackSeries[] = topMembers.map(([id, value], index) => ({
    id,
    name: personNames.get(id) ?? id,
    color: personColors.get(id) ?? STATIC_COLORS[index % STATIC_COLORS.length],
    total: value,
    dataKey: `member_${id}`,
  }))

  if (overflowMembers.length > 0) {
    const otherTotal = overflowMembers.reduce((sum, [, value]) => sum + value, 0)
    series.push({
      id: OTHER_ID,
      name: `Other (${overflowMembers.length})`,
      color: OTHER_COLOR,
      total: otherTotal,
      dataKey: `member_${OTHER_ID}`,
    })
  }

  const days: DailyContributionStackRow[] = dayKeys.map(date => {
    const totals = dayTotals.get(date) ?? { contributions: 0, commits: 0 }
    const perDay = memberByDay.get(date)
    const memberValues: Record<string, number> = {}
    let otherValue = 0

    if (perDay) {
      for (const [personId, value] of perDay.entries()) {
        if (topIds.has(personId)) {
          memberValues[personId] = value
        } else {
          otherValue += value
        }
      }
    }
    if (overflowMembers.length > 0 && otherValue > 0) {
      memberValues[OTHER_ID] = otherValue
    }

    const row: DailyContributionStackRow = {
      date,
      contributions: totals.contributions,
      commits: totals.commits,
      memberValues,
    }
    for (const item of series) {
      row[item.dataKey] = memberValues[item.id] ?? 0
    }
    return row
  })

  const totalContributions = ranked.reduce((sum, [, value]) => sum + value, 0)
  return { days, series, totalContributions }
}
