// 限流與去重：只看呼叫端給的時間。不變量：任一長度 RATE_WINDOW 的時間窗內，record 過的次數不超過當時的限額。
import { SlidingWindowLimiter } from '../sliding-window-limiter.ts'
import { PLUGIN_RATE_BOUNDS, PLUGIN_RESOURCE_BOUNDS } from '#shared/types/plugin-resources.ts'

export const PLUGIN_FEED_RATE_WINDOW_MS = 10 * 60 * 1_000
export const PLUGIN_FEED_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1_000
export const PLUGIN_FEED_DEFAULT_PLUGIN_RATE = PLUGIN_RATE_BOUNDS.default
export const PLUGIN_FEED_DEFAULT_GLOBAL_RATE = PLUGIN_RESOURCE_BOUNDS.globalFeedPer10Min.default
export const PLUGIN_FEED_MAX_DEDUPE_KEYS = 500

export class PluginFeedAdmission {
  private readonly recentGlobal = new SlidingWindowLimiter(PLUGIN_FEED_RATE_WINDOW_MS, PLUGIN_FEED_DEFAULT_GLOBAL_RATE)
  private readonly recentByPlugin = new Map<string, SlidingWindowLimiter>()
  private readonly recentDedupe = new Map<string, number>()

  isDuplicate(identity: string, now: number): boolean {
    this.pruneDedupe(now)
    return this.recentDedupe.has(identity)
  }

  rememberDedupe(identity: string, now: number): void {
    this.pruneDedupe(now)
    this.recentDedupe.delete(identity)
    this.recentDedupe.set(identity, now)
    while (this.recentDedupe.size > PLUGIN_FEED_MAX_DEDUPE_KEYS) {
      const oldest = this.recentDedupe.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.recentDedupe.delete(oldest)
    }
  }

  private pruneDedupe(now: number): void {
    for (const [identity, timestamp] of this.recentDedupe) {
      if (now - timestamp >= PLUGIN_FEED_DEDUPE_WINDOW_MS) this.recentDedupe.delete(identity)
    }
  }

  private pruneRates(now: number): void {
    this.recentGlobal.prune(now)
    for (const [pluginId, limiter] of this.recentByPlugin) {
      limiter.prune(now)
      if (limiter.size > 0) this.recentByPlugin.set(pluginId, limiter)
      else this.recentByPlugin.delete(pluginId)
    }
  }

  retryAfter(pluginId: string, pluginLimit: number, globalLimit: number, now: number): number | null {
    this.pruneRates(now)
    const pluginRate = this.recentByPlugin.get(pluginId)?.check(now, pluginLimit)
    if (pluginRate && !pluginRate.allowed) return Math.min(PLUGIN_FEED_RATE_WINDOW_MS, pluginRate.retryAfterMs)
    const globalRate = this.recentGlobal.check(now, globalLimit)
    return globalRate.allowed ? null : Math.min(PLUGIN_FEED_RATE_WINDOW_MS, globalRate.retryAfterMs)
  }

  record(pluginId: string, now: number): void {
    this.recentGlobal.record(now, pluginId)
    let pluginRecent = this.recentByPlugin.get(pluginId)
    if (!pluginRecent) {
      pluginRecent = new SlidingWindowLimiter(PLUGIN_FEED_RATE_WINDOW_MS, PLUGIN_FEED_DEFAULT_PLUGIN_RATE)
      this.recentByPlugin.set(pluginId, pluginRecent)
    }
    pluginRecent.record(now)
  }
}
