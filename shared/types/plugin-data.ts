// 宿主提供給插件讀取的資料。這裡的欄位就是公開契約：不含專案名、對話內容、路徑、帳號、方案名或 session id。
import type { AgentFamilyKey, QuotaFamilyKey } from './agent.ts'
import type { QuotaErrorKind } from './quota.ts'

/** 會通知「有變」的資料；名稱同時是權限鍵。 */
export const PLUGIN_DATA_TOPICS = ['usage', 'quota', 'turns'] as const
export type PluginDataTopic = typeof PLUGIN_DATA_TOPICS[number]

export function isPluginDataTopic(value: unknown): value is PluginDataTopic {
  return PLUGIN_DATA_TOPICS.includes(value as PluginDataTopic)
}

export const PLUGIN_USAGE_MAX_DAYS = 366
/** 每小時資料逐筆加總，範圍越大主程序停得越久；更長的範圍請分次查。 */
export const PLUGIN_USAGE_MAX_HOURS = 48
export const PLUGIN_TURN_LIMIT = 100

export type PluginUsageQuery =
  /** 本地日期 YYYY-MM-DD，含頭尾。 */
  | { grain: 'day', from: string, to: string }
  /** epoch 毫秒；回傳和半開區間 [from, to) 有重疊的每個整點小時，各為整小時的合計。 */
  | { grain: 'hour', from: number, to: number }

export interface PluginUsageTokens {
  agent: AgentFamilyKey
  /** 公開型號；認不得的一律是 `other`，沒有紀錄的是 `unknown`。 */
  model: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface PluginUsageResult {
  today: string
  /** 目前的時區；較早的日期列可能是在別的時區記下的。 */
  timeZone: string
  /** 每小時資料從這個時間起才完整；更早的只剩每日加總。 */
  hourSince: number
  rows: Array<PluginUsageTokens & ({ date: string } | { startAt: number })>
}

export interface PluginQuotaWindow {
  /** `session`、`weekly`，或依序編號的 `other-1`、`other-2`…；服務給的名稱可能含內部代號，不提供。 */
  id: string
  usedPercent: number
  remainingPercent: number
  resetsAt?: string
  /** 額度視窗的長度；來源沒有說明時省略。 */
  windowMinutes?: number
  overage?: boolean
}

export interface PluginQuotaResult {
  updatedAt: string
  providers: Array<{
    agent: QuotaFamilyKey
    windows: PluginQuotaWindow[]
    fetchedAt?: string
    stale?: boolean
    errorKind?: QuotaErrorKind
  }>
}

export type PluginTurnOutcome = 'success' | 'error' | 'interrupted'

export interface PluginTurn {
  seq: number
  agent: AgentFamilyKey | 'other'
  outcome: PluginTurnOutcome
  /** 沒看到開始時為 null。 */
  startedAt: number | null
  endedAt: number
}

export interface PluginTurnCursor { epoch: string, after: number }

export interface PluginTurnResult {
  /** 每次啟動都不同；不同就代表中間可能漏了。 */
  epoch: string
  /** 保留的最舊一筆；沒有資料時是 latestSeq + 1。`after < oldestSeq - 1` 代表漏了。 */
  oldestSeq: number
  latestSeq: number
  rows: PluginTurn[]
}
