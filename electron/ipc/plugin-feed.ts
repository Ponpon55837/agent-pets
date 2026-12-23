import type { PluginBadgeController } from '../plugin-badges.ts'
import type { PluginFeedController } from '../plugin-feed.ts'
import type { PluginEventSourceController } from '../plugin-event-source.ts'
import { isPluginPanelNotificationId } from '../plugin-panel-validation.ts'
import type { IpcGroupHandlers } from './register.ts'
import { isSafeItemId } from '#shared/types/id-patterns.ts'
import type { PluginLocalizedText } from '#shared/types/plugin.ts'

export interface PluginFeedIpcDependencies {
  getPluginFeedController(): PluginFeedController | null
  getPluginBadgeController(): PluginBadgeController | null
  getPluginEventSourceController(): PluginEventSourceController | null
  isPluginPanelPluginId(value: unknown): value is string
  isPluginSkinPetId(value: unknown): value is string
  getPendingSkinFallbacks(): Map<string, {
    pluginId: string
    pluginName: PluginLocalizedText
    skinName: PluginLocalizedText
  }>
  getEnabledPluginSkinIds(): Set<string>
  fallbackCopy(info: { pluginName: PluginLocalizedText; skinName: PluginLocalizedText }): { title: string; body: string }
  addSystemNotification(pluginId: string, pluginName: PluginLocalizedText, title: string, body: string): boolean
  broadcastUnreadCount(): void
  hasPluginContext(pluginId: string): boolean
  isPluginLinkHostAllowed(pluginId: string, host: string): boolean
  openExternal(url: string): Promise<void>
}

export function createPluginFeedIpc(deps: PluginFeedIpcDependencies): IpcGroupHandlers<'pluginFeed'> {
  return {
    getPluginFeedUnreadCount: () => {
      return deps.getPluginFeedController()?.unreadCount() ?? 0
    },

    getPluginBadges: () => {
      return deps.getPluginBadgeController()?.list() ?? []
    },

    getPluginEventSourceStatuses: () => {
      return deps.getPluginEventSourceController()?.list() ?? []
    },

    completePluginFeed: (_context, itemId) => {
      if (!isSafeItemId(itemId)) return false
      return deps.getPluginFeedController()?.complete(itemId) ?? false
    },

    listPluginNotifications: () => {
      return { ok: true, value: deps.getPluginFeedController()?.listNotifications() ?? [] }
    },

    markPluginNotificationRead: (_context, itemId) => {
      if (!isPluginPanelNotificationId(itemId)) return { ok: false, error: 'invalid_request' }
      return { ok: true, value: { read: deps.getPluginFeedController()?.markRead(itemId) ?? false } }
    },

    markAllPluginNotificationsRead: (_context, pluginId) => {
      if (pluginId !== undefined && !deps.isPluginPanelPluginId(pluginId)) return { ok: false, error: 'invalid_request' }
      return { ok: true, value: { marked: deps.getPluginFeedController()?.markAllRead(pluginId) ?? 0 } }
    },

    clearPluginNotifications: (_context, pluginId) => {
      if (pluginId !== undefined && !deps.isPluginPanelPluginId(pluginId)) return { ok: false, error: 'invalid_request' }
      return { ok: true, value: { removed: deps.getPluginFeedController()?.clear(pluginId) ?? 0 } }
    },

    notifyPluginSkinFallback: (_context, petIds) => {
      if (!Array.isArray(petIds) || petIds.length > 250 || petIds.some(petId => !deps.isPluginSkinPetId(petId))) return 0
      const currentlyEnabled = deps.getEnabledPluginSkinIds()
      const pendingFallbacks = deps.getPendingSkinFallbacks()
      let added = 0
      for (const petId of new Set(petIds as string[])) {
        const info = pendingFallbacks.get(petId)
        if (!info) continue
        if (currentlyEnabled.has(petId)) {
          pendingFallbacks.delete(petId)
          continue
        }
        pendingFallbacks.delete(petId)
        const copy = deps.fallbackCopy(info)
        if (deps.addSystemNotification(info.pluginId, info.pluginName, copy.title, copy.body)) added += 1
      }
      if (added > 0) deps.broadcastUnreadCount()
      return added
    },

    openPluginFeedLink: async (_context, itemId) => {
      if (!isSafeItemId(itemId)) return false
      const item = deps.getPluginFeedController()?.listNotifications().find(record => record.item.id === itemId)?.item
      if (!item?.link || !deps.hasPluginContext(item.pluginId)) return false
      let url: URL
      try { url = new URL(item.link) } catch { return false }
      if (url.protocol !== 'https:' || url.username || url.password || url.port
        || !deps.isPluginLinkHostAllowed(item.pluginId, url.hostname.toLowerCase())) return false
      try {
        await deps.openExternal(url.href)
        return true
      } catch {
        return false
      }
    },
  }
}
