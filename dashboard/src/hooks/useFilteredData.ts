import { useMemo } from 'react'
import type { FilterState, MetricsData } from '../types/metrics'
import {
  fillWeeklyRange,
  getCommitTypeData,
  getContributorTotals,
  getDailyMetrics,
  getFilteredActivity,
  getFilteredCommits,
  getRepoTotals,
  getSummaryStats,
  getWeekdayData,
  getWeeklyMetrics,
} from '../utils/dataTransformers'

export function useFilteredData(data: MetricsData | null, filters: FilterState) {
  return useMemo(() => {
    if (!data) {
      return {
        activity: [],
        commits: [],
        daily: [],
        weekly: [],
        repoTotals: [],
        contributorTotals: [],
        weekdayData: [],
        commitTypeData: [],
        summary: null,
      }
    }
    const activity = getFilteredActivity(data, filters)
    const commits = getFilteredCommits(data, filters)
    const daily = getDailyMetrics(activity)
    return {
      activity,
      commits,
      daily,
      weekly: fillWeeklyRange(getWeeklyMetrics(activity), filters.dateRange.from, filters.dateRange.to),
      repoTotals: getRepoTotals(activity, data),
      contributorTotals: getContributorTotals(activity, data),
      weekdayData: getWeekdayData(daily),
      commitTypeData: getCommitTypeData(activity),
      summary: getSummaryStats(activity, data, filters),
    }
  }, [data, filters])
}
