import type { QuotaFamilyKey } from './agent.ts'

export interface QuotaWindow {
  id: string
  label: string
  usedPercent: number
  remainingPercent: number
  resetsAt?: string
  // The percentages are clamped to [0, 100]; this preserves the fact of the overage.
  overage?: boolean
}

export type QuotaErrorKind =
  | 'not-signed-in'
  | 'expired'
  | 'timeout'
  | 'rate-limited'
  | 'unavailable'

export interface QuotaProvider {
  id: QuotaFamilyKey
  name: string
  plan?: string
  windows: QuotaWindow[]
  error?: string
  errorKind?: QuotaErrorKind
  fetchedAt?: string
  /** `windows` are the last good reading kept after a failure. */
  stale?: boolean
}

export interface QuotaUsageResult {
  updatedAt: string
  providers: QuotaProvider[]
  throttled?: { retryInSec: number }
}
