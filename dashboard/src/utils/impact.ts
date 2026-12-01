import type { CommitImpactBreakdown, ImpactBreakdown } from '../types/metrics'

export interface ChurnAnomaly {
  raw: number
  engineering: number
  excluded: number
  excludedPercent: number
  isAnomaly: boolean
}

export function getChurnAnomaly(impact: ImpactBreakdown | CommitImpactBreakdown | undefined): ChurnAnomaly {
  const engineering = impact?.engineering?.changed_lines ?? 0
  const raw = impact ? Object.values(impact).reduce((total, category) => total + (category?.changed_lines ?? 0), 0) : engineering
  const excluded = Math.max(0, raw - engineering)
  const excludedPercent = raw > 0 ? (excluded / raw) * 100 : 0
  return { raw, engineering, excluded, excludedPercent, isAnomaly: raw >= 10_000 && excludedPercent >= 75 }
}
