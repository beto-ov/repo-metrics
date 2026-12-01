import type { ImpactMode, MetricsData, RawCommitRecord } from '../types/metrics'

// One commit scores one point for the act of shipping, plus the square root of
// the lines it changed. Square-root damping keeps one bulk commit from drowning
// out steady work, and still credits genuinely large changes:
//
//   0 lines (merge)   1.0 points      572 lines (p90)    24.9 points
//   39 lines (median) 7.2 points    4,353 lines (p99)    67.0 points
//
// Raw changed lines give the top 1% of commits 44% of the total. This curve
// gives them 10%, so the score tracks sustained delivery rather than churn.
export function commitContribution(changedLines: number): number {
  return 1 + Math.sqrt(Math.max(0, changedLines))
}

export const CONTRIBUTION_FORMULA = '1 point per commit + √(lines changed in that commit)'

export interface ContributionScores {
  engineering: number
  raw: number
}

export function activityKey(date: string, repo: string, person: string): string {
  return `${date}|${repo}|${person}`
}

const indexCache = new WeakMap<MetricsData, Map<string, ContributionScores>>()

// Contribution points must be summed per commit, so they cannot be derived from
// the daily activity rows. This folds the commit log down to the same
// date/repo/person key the activity rows use, once per payload.
export function getContributionIndex(data: MetricsData): Map<string, ContributionScores> {
  const cached = indexCache.get(data)
  if (cached) return cached
  const index = new Map<string, ContributionScores>()
  for (const commit of data.commit_log) {
    const key = activityKey(commit.date, commit.repo, commit.person)
    const scores = index.get(key) ?? { engineering: 0, raw: 0 }
    scores.engineering += commitContribution(commit.impact?.engineering?.changed_lines ?? 0)
    scores.raw += commitContribution(commit.changed_lines)
    index.set(key, scores)
  }
  indexCache.set(data, index)
  return index
}

export function commitContributionFor(commit: RawCommitRecord, mode: ImpactMode): number {
  return commitContribution(mode === 'raw' ? commit.changed_lines : commit.impact?.engineering?.changed_lines ?? 0)
}

export function formatContributions(value: number): string {
  if (Math.abs(value) >= 100_000) return `${(value / 1_000).toFixed(0)}K`
  if (Math.abs(value) >= 10_000) return `${(value / 1_000).toFixed(1)}K`
  return Math.round(value).toLocaleString('en')
}
