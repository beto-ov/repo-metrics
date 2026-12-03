import type { CommitType } from './metrics'

export type TopicCategory = 'feature' | 'fix' | 'infrastructure' | 'quality' | 'ops'

export type AISummaryViewMode = 'by_member' | 'by_topic'

export type AISummaryEffortScope = 'member' | 'all'

export interface AISummaryCommit {
  sha: string
  date: string
  timestamp: string
  repo: string
  person: string
  subject: string
  type: CommitType
  lines_added: number
  updated_lines: number
  lines_deleted: number
  changed_lines: number
  points?: number
}

export interface AISummaryDetail {
  id: string
  label: string
  person: string | null
  repos: string[]
  commit_count: number
  points?: number
  commits: AISummaryCommit[]
}

export interface AISummaryTopicContributor {
  person: string
  role: string
  commit_count: number
  points?: number
  repos: string[]
}

export interface AISummaryTopic {
  id: string
  title: string
  summary: string
  category: TopicCategory
  contributors: AISummaryTopicContributor[]
  repos: string[]
  commit_count: number
  changed_lines: number
  points?: number
  details: AISummaryDetail[]
  commits: AISummaryCommit[]
}

export interface AISummaryPersonStat {
  id: string
  name: string
  total_commits: number
  signal_commits: number
  total_points?: number
  signal_points?: number
  repos: string[]
}

export interface AISummaryScope {
  from: string
  to: string
  people: string[]
  repos: string[]
  includeAutomation: boolean
}

export interface AISummaryResponse {
  ok: true
  cached: boolean
  provider: 'openai' | 'workers_ai' | null
  model: string | null
  fallback_used: boolean
  generated_at: string
  scope: AISummaryScope
  stats: {
    total_commits: number
    total_points?: number
    signal_points?: number
    filtered_noise: number
    unique_items: number
    analyzed_items: number
    truncated: boolean
    people: AISummaryPersonStat[]
  }
  headline: string
  topics: AISummaryTopic[]
}

export interface AISummaryInitialScope {
  from: string
  to: string
  people: string[]
  repos: string[]
  preset?: '7d' | '14d' | '30d' | 'dashboard' | 'custom'
}
