import type { RawCommitRecord } from '../types/metrics'

const MERGE_PR_PATTERN = /^Merge pull request #\d+/
const SQUASH_PR_PATTERN = /\(#\d+\)$/

// Pull requests are recorded as `pr: true` by scripts/metrics.py; this helper
// falls back to subject matching when reading older schema-v3 payloads.
export function isPullRequestCommit(commit: Pick<RawCommitRecord, 'subject' | 'pr'>): boolean {
  if (typeof commit.pr === 'boolean') return commit.pr
  const subject = commit.subject.trim()
  return MERGE_PR_PATTERN.test(subject) || SQUASH_PR_PATTERN.test(subject)
}
