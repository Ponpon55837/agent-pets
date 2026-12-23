import { canEnablePluginWithinLimit } from '../plugin-host-selection.ts'
import type { PluginPreferencesStore } from '../plugin-preferences.ts'
import type { PluginRegistry } from '../plugin-registry.ts'
import type { IpcGroupHandlers } from './register.ts'
import type { IpcErrorCode } from '#shared/types/ipc.ts'

export interface PluginPreferencesIpcDependencies {
  isPluginPanelPluginId(value: unknown): value is string
  isPluginPanelPreferencePatch(value: unknown): value is Record<string, unknown>
  getPreferencesStore(): PluginPreferencesStore | null
  getRegistry(): PluginRegistry | null
  enabledPluginContext(pluginId: string): boolean
  enabledPluginCount(): number
  maxEnabledPlugins(): number
  markEnabled(pluginId: string): void
  markDisabled(pluginId: string): void
  onCatalogPreferencesChanged(previous: ReturnType<PluginPreferencesStore['get']>, next: ReturnType<PluginPreferencesStore['get']>): void
  checkCatalogIfDue(): void
  syncPluginHost(): void | Promise<void>
  pluginPanelError(error: unknown): IpcErrorCode
}

export function createPluginPreferencesIpc(deps: PluginPreferencesIpcDependencies): IpcGroupHandlers<'pluginPreferences'> {
  return {
    setPluginGlobalPreferences: async (_context, patch) => {
      const preferencesStore = deps.getPreferencesStore()
      if (!preferencesStore || !deps.isPluginPanelPreferencePatch(patch)) {
        return { ok: false, error: preferencesStore ? 'invalid_request' : 'plugin_service_unavailable' }
      }
      try {
        const previous = preferencesStore.get()
        const preferences = preferencesStore.updateGlobal(patch)
        deps.onCatalogPreferencesChanged(previous, preferences)
        await deps.syncPluginHost()
        if (preferences.dailyUpdateCheck) deps.checkCatalogIfDue()
        return { ok: true, value: preferences }
      } catch (error) {
        return { ok: false, error: deps.pluginPanelError(error) }
      }
    },

    setPluginInstancePreferences: async (_context, pluginId, patch) => {
      const registry = deps.getRegistry()
      const preferencesStore = deps.getPreferencesStore()
      if (!registry || !preferencesStore) return { ok: false, error: 'plugin_service_unavailable' }
      if (!deps.isPluginPanelPluginId(pluginId) || !deps.isPluginPanelPreferencePatch(patch)
        || !registry.list().some(entry => entry.id === pluginId)) {
        return { ok: false, error: 'invalid_request' }
      }
      try {
        if (patch.enabled === true && !deps.enabledPluginContext(pluginId)) {
          if (!canEnablePluginWithinLimit(false, deps.enabledPluginCount(), deps.maxEnabledPlugins())) {
            return { ok: false, error: 'too_many_enabled' }
          }
        }
        const preferences = preferencesStore.updatePlugin(pluginId, patch)
        if (typeof patch.enabled === 'boolean') {
          if (!registry.setStatus(pluginId, patch.enabled ? 'enabled' : 'installed')) {
            return { ok: false, error: 'registry_unavailable' }
          }
          if (patch.enabled) deps.markEnabled(pluginId)
          else deps.markDisabled(pluginId)
        }
        await deps.syncPluginHost()
        return { ok: true, value: preferences }
      } catch (error) {
        return { ok: false, error: deps.pluginPanelError(error) }
      }
    },
  }
}
