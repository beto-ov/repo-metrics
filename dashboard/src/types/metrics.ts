export type CommitType = 'feature' | 'fix' | 'refactor' | 'test' | 'docs' | 'chore' | 'other'

export type CommitTypes = Record<CommitType, number>

export type SizeBucket = 'small' | 'medium' | 'large' | 'xlarge'
export type SizeBuckets = Record<SizeBucket, number>

export type ImpactMode = 'engineering' | 'raw'
export type ImpactCategory = 'engineering' | 'generated' | 'artifact' | 'reversal'

export interface ImpactValues {
  additions: number
  deletions: number
  updated_lines: number
  lines_added: number
  lines_deleted: number
  changed_lines: number
  files_changed: number
}

export type ImpactBreakdown = Record<ImpactCategory, ImpactValues>

export interface CommitImpactBreakdown {
  engineering: ImpactValues
  generated: Pick<ImpactValues, 'changed_lines'>
  artifact: Pick<ImpactValues, 'changed_lines'>
  reversal: Pick<ImpactValues, 'changed_lines'>
}

export interface ActivityMetrics {
  commits: number
  local_commits: number
  merge_commits: number
  prs?: number
  reversals?: number
  contributions_engineering?: number
  contributions_raw?: number
  size_buckets?: SizeBuckets
  size_buckets_raw?: SizeBuckets
  additions: number
  deletions: number
  updated_lines: number
  lines_added: number
  lines_deleted: number
  changed_lines: number
  files_changed: number
  commit_types: CommitTypes
  impact: ImpactBreakdown
}

export interface Totals extends ActivityMetrics {
  active_days: number
}

// Contribution points, PRs, reversals, and size buckets are always populated
// on derived dashboard metrics even if an older payload omits them.
export interface ScoredMetrics extends ActivityMetrics {
  contributions: number
  prs: number
  reversals: number
  size_buckets: SizeBuckets
}

export interface RawActivityRow extends ActivityMetrics {
  date: string
  repo: string
  person: string
}

export interface ActivityRow extends ScoredMetrics {
  date: string
  repo: string
  person: string
}

export interface RawCommitRecord {
  sha: string
  timestamp: string
  date: string
  hour: number
  repo: string
  person: string
  subject: string
  type: CommitType
  merge: boolean
  pr?: boolean
  additions: number
  deletions: number
  updated_lines: number
  lines_added: number
  lines_deleted: number
  changed_lines: number
  files_changed: number
  impact: CommitImpactBreakdown
  reversal: boolean
  reversal_pair_sha: string
}

export interface CommitRecord extends RawCommitRecord {
  contribution: number
}

export interface HourlyMetrics {
  hour: number
  commits: number
  changed_lines: number
  contributions: number
}

export interface Person {
  id: string
  name: string
  login: string
  avatar_url: string
  kind: 'human' | 'automation'
  commits: number
  local_commits: number
}

export interface ItemCounts {
  open?: number
  closed?: number
}

export interface RepoData {
  display_name: string
  github: {
    owner: string
    name: string
    historical_owners: string[]
  }
  default_ref: string
  totals: Totals
  languages: Record<string, number>
  pr_counts: ItemCounts
  issue_counts: ItemCounts
  warnings: string[]
}

export interface AggregateData {
  totals: Totals
  languages?: Record<string, number>
  pr_counts?: ItemCounts
  issue_counts?: ItemCounts
}

export interface MetricsData {
  schema_version: 3
  generated_at: string
  owner: string
  repo_count: number
  data_range: { earliest_date: string | null; latest_date: string | null }
  data_source: string
  line_metric_note: string
  people: Person[]
  activity: RawActivityRow[]
  commit_log: RawCommitRecord[]
  commit_log_count?: number
  aggregate: AggregateData
  repos: Record<string, RepoData>
  warnings: string[]
}

export interface DateRange {
  from: Date
  to: Date
}

// An inclusive day range picked directly on the heatmap, held as ISO days so it
// survives comparison against the ISO dates in the payload.
export interface PeriodSelection {
  from: string
  to: string
}

export interface FilterState {
  selectedRepos: string[]
  selectedPeople: string[]
  dateRange: DateRange
  impactMode: ImpactMode
}

export interface DailyMetrics extends ScoredMetrics {
  date: string
}

export interface WeeklyMetrics extends ScoredMetrics {
  week_start: string
}

export interface NamedMetrics extends ScoredMetrics {
  id: string
  name: string
}

export interface SummaryStats extends Totals {
  contributions: number
  prs: number
  reversals: number
  size_buckets: SizeBuckets
  commits_per_pr: number
  revert_rate: number
  contributors: number
  active_repos: number
  activity_rate: number
  current_streak: number
  longest_streak: number
  average_commit_size: number
  contributions_per_active_day: number
  top_repo: string
  busiest_day: { date: string; commits: number } | null
}
