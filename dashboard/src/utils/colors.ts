export const CHART_COLORS = [
  'var(--color-chart-1)',
  'var(--color-chart-2)',
  'var(--color-chart-3)',
  'var(--color-chart-4)',
  'var(--color-chart-5)',
  'var(--color-chart-6)',
  'var(--color-chart-7)',
  'var(--color-chart-8)',
]

export const STATIC_COLORS = [
  '#3b82f6', '#22c55e', '#ef4444', '#f59e0b',
  '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16',
  '#14b8a6', '#f97316', '#6366f1', '#e11d48',
]

export const COMMITS_COLOR = '#3b82f6'
export const ADDITIONS_COLOR = '#22c55e'
export const DELETIONS_COLOR = '#ef4444'
export const NET_COLOR = '#f59e0b'

export function personColorMap(people: { id: string }[]): Map<string, string> {
  return new Map(people.map((person, index) => [person.id, STATIC_COLORS[index % STATIC_COLORS.length]]))
}
