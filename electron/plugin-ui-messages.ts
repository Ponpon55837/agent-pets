import { SlidingWindowLimiter } from './sliding-window-limiter.ts'
import { isPluginId } from '#shared/types/id-patterns.ts'
import { isJsonValue } from './plugin-json-value.ts'

export const PLUGIN_UI_MESSAGE_MAX_BYTES = 256 * 1024
export const PLUGIN_UI_MESSAGE_LIMIT_PER_SECOND = 20

export type PluginUiMessageDirection = 'panel-to-worker' | 'worker-to-panel'
export type PluginUiMessageError = 'invalid_request' | 'too_large' | 'rate_limited'
export type PluginUiMessageResult =
  | { ok: true; value: { delivered: boolean } }
  | { ok: false; error: PluginUiMessageError | 'disabled' }

export interface PluginUiMessageDispatchOptions {
  pluginId: string
  direction: PluginUiMessageDirection
  value: unknown
  guard: PluginUiMessageGuard
  targetAvailable: boolean
  deliver: (value: unknown) => void
}

export class PluginUiMessageGuard {
  private readonly now: () => number
  private readonly sentAt = new Map<string, SlidingWindowLimiter>()

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  consume(pluginId: string, direction: PluginUiMessageDirection, value: unknown): PluginUiMessageError | null {
    if (!isPluginId(pluginId) || !isJsonValue(value)) return 'invalid_request'
    let serialized: string
    try { serialized = JSON.stringify(value) } catch { return 'invalid_request' }
    if (Buffer.byteLength(serialized, 'utf8') > PLUGIN_UI_MESSAGE_MAX_BYTES) return 'too_large'
    const now = this.now()
    if (!Number.isSafeInteger(now) || now < 0) return 'invalid_request'
    const key = `${pluginId}:${direction}`
    let limiter = this.sentAt.get(key)
    if (!limiter) {
      limiter = new SlidingWindowLimiter(1_000, PLUGIN_UI_MESSAGE_LIMIT_PER_SECOND)
      this.sentAt.set(key, limiter)
    }
    return limiter.consume(now, PLUGIN_UI_MESSAGE_LIMIT_PER_SECOND).allowed ? null : 'rate_limited'
  }
}

export function dispatchPluginUiMessage(options: PluginUiMessageDispatchOptions): PluginUiMessageResult {
  if (!options.targetAvailable) {
    return options.direction === 'worker-to-panel'
      ? { ok: true, value: { delivered: false } }
      : { ok: false, error: 'disabled' }
  }
  const error = options.guard.consume(options.pluginId, options.direction, options.value)
  if (error) return { ok: false, error }
  try {
    options.deliver(options.value)
    return { ok: true, value: { delivered: true } }
  } catch {
    return { ok: false, error: 'disabled' }
  }
}
