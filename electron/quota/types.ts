import type { QuotaFamilyKey } from '#shared/types/agent.ts'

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

export interface QuotaProviderSource {
  /** 失敗也要回傳帶 `error` 的 provider，不可 reject；錯誤字串只能是固定文案，不含憑證或回應內容。 */
  fetch(now: () => number): Promise<QuotaProvider>
}
