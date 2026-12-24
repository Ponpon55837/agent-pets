/** 清除或清理過之後還能收的紀錄：時間在 `(after, until]` 之內。 */
export interface ClearedWindow {
  after: number
  until: number
  /** 要存回去、下次再傳進來的字串；時鐘沒有落後時是 null。 */
  mark: string | null
}

/**
 * `clearedAt`（清掉的資料到什麼時間為止）與紀錄上的時間都來自系統時鐘，所以 `clearedAt` 比現在晚，
 * 只可能是當時超前或現在落後，而且分不出是哪一種。這段期間只收「第一次發現之後、到現在為止」的紀錄：
 * 當時超前的話，新的紀錄不必等到真的追上 `clearedAt`；現在落後的話，已清掉的紀錄比現在晚，不會回來。
 * 剩下的誤差只有當時超前期間寫的紀錄，時間到了可能再出現一次。
 */
export function clearedWindow(clearedAt: number, mark: unknown, now: number): ClearedWindow {
  if (clearedAt <= now) return { after: clearedAt, until: Infinity, mark: null }
  const [marked, resumed] = typeof mark === 'string' ? mark.split(':').map(Number) : []
  const after = marked === clearedAt && resumed !== undefined && Number.isFinite(resumed) ? Math.min(resumed, now) : now
  return { after, until: now, mark: `${clearedAt}:${after}` }
}

export const isInWindow = (at: number, { after, until }: Pick<ClearedWindow, 'after' | 'until'>): boolean => at > after && at <= until
