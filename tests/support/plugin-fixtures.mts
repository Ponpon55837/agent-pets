import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PluginInstancePreferences, PluginPreferences } from '#shared/types/plugin.ts'
import { DEFAULT_PLUGIN_PREFERENCES } from '../../electron/plugin-preferences.ts'
import type { PluginRegistryEntry } from '../../electron/plugin-registry.ts'

export const PLUGIN_VERSION = '1.0.0'

/** 把最小的合法清單寫到 `<root>/<id>/<version>/plugin.json`。 */
export function writePlugin(root: string, id: string, overrides: Record<string, unknown> = {}): void {
  const directory = join(root, id, PLUGIN_VERSION)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'plugin.json'), JSON.stringify({
    id,
    name: { 'zh-TW': id, 'en-US': id },
    version: PLUGIN_VERSION,
    apiVersion: '1',
    author: 'Test',
    entry: 'main.js',
    icon: 'icon.png',
    permissions: {},
    contributes: {},
    ...overrides,
  }))
}

export function registryEntry(id: string, overrides: Partial<PluginRegistryEntry> = {}): PluginRegistryEntry {
  return { id, currentVersion: PLUGIN_VERSION, status: 'installed', installedAt: 1, grantedPermissions: [], ...overrides }
}

export function pluginPreference(overrides: Partial<PluginInstancePreferences> = {}): PluginInstancePreferences {
  return { enabled: true, muted: false, rateLimitPer10Min: 5, targetPetId: null, grantedHosts: [], ...overrides }
}

export function pluginPreferences(plugins: Record<string, PluginInstancePreferences>, overrides: Partial<PluginPreferences> = {}): PluginPreferences {
  return { ...DEFAULT_PLUGIN_PREFERENCES, pluginsEnabled: true, ...overrides, plugins }
}
