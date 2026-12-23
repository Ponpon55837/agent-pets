import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginPreferencesStore } from '../electron/plugin-preferences.ts'
import type { PluginRegistry } from '../electron/plugin-registry.ts'
import type { PluginPreferencesIpcDependencies } from '../electron/ipc/plugin-preferences.ts'
import { createPluginPreferencesIpc } from '../electron/ipc/plugin-preferences.ts'
import { isPluginPanelPluginId, isPluginPanelPreferencePatch } from '../electron/plugin-panel-validation.ts'
import { createFakeIpcMain } from './support/fake-ipc.mts'
import { fakeService } from './support/fake-service.mts'
import { registerIpc } from '../electron/ipc/register.ts'
import { ipcEvent, ipcWindows } from './support/ipc-harness.mts'


function fixture() {
  const { ipcMain, handlers } = createFakeIpcMain()
  const calls: string[] = []
  const panelEvent = ipcEvent('panel')
  let enabledCount = 0
  let maxEnabled = 1
  let statusWritable = true
  let preferences = {
    onlineCatalogEnabled: false,
    catalogUrl: 'https://catalog.invalid/index.json',
    dailyUpdateCheck: false,
  }
  const registry = {
    list: () => [{ id: 'sample-plugin' }],
    setStatus: (id: string, status: string) => {
      calls.push(`status:${id}:${status}`)
      return statusWritable
    },
  }
  const store = {
    get: () => preferences,
    updateGlobal: (patch: Record<string, unknown>) => {
      preferences = { ...preferences, ...patch } as typeof preferences
      calls.push('global:update')
      return preferences
    },
    updatePlugin: (pluginId: string, patch: Record<string, unknown>) => {
      calls.push(`plugin:update:${pluginId}:${String(patch.enabled)}`)
      return preferences
    },
  }
  const deps: PluginPreferencesIpcDependencies = {
    isPluginPanelPluginId,
    isPluginPanelPreferencePatch,
    getPreferencesStore: () => fakeService<PluginPreferencesStore>(store),
    getRegistry: () => fakeService<PluginRegistry>(registry),
    enabledPluginContext: () => false,
    enabledPluginCount: () => enabledCount,
    maxEnabledPlugins: () => maxEnabled,
    markEnabled: id => { calls.push(`order:enabled:${id}`) },
    markDisabled: id => { calls.push(`order:disabled:${id}`) },
    onCatalogPreferencesChanged: (_previous, next) => calls.push(`catalog:${next.onlineCatalogEnabled}`),
    checkCatalogIfDue: () => calls.push('catalog:check'),
    syncPluginHost: () => { calls.push('host:sync') },
    pluginPanelError: () => 'plugin_action_failed',
  }
  registerIpc(ipcMain, ipcWindows, { pluginPreferences: createPluginPreferencesIpc(deps) })
  return { handlers, panelEvent, calls, breakStatusWrites: () => { statusWritable = false }, setEnabledCount: (value: number) => { enabledCount = value }, setMaxEnabled: (value: number) => { maxEnabled = value } }
}

test('global plugin preferences notify catalog state, sync the host, and schedule opted-in checks', async () => {
  const state = fixture()
  const handler = state.handlers.get('plugin-preferences-global-set')!
  assert.deepEqual(await handler(state.panelEvent, { onlineCatalogEnabled: true, dailyUpdateCheck: true }), {
    ok: true,
    value: {
      onlineCatalogEnabled: true,
      catalogUrl: 'https://catalog.invalid/index.json',
      dailyUpdateCheck: true,
    },
  })
  assert.deepEqual(state.calls, ['global:update', 'catalog:true', 'host:sync', 'catalog:check'])
})

test('plugin enable preferences enforce the limit and update registry order only after acceptance', async () => {
  const state = fixture()
  const handler = state.handlers.get('plugin-preferences-instance-set')!
  state.setEnabledCount(1)
  assert.deepEqual(await handler(state.panelEvent, 'sample-plugin', { enabled: true }), {
    ok: false,
    error: 'too_many_enabled',
  })
  assert.deepEqual(state.calls, [])

  state.setEnabledCount(0)
  assert.deepEqual(await handler(state.panelEvent, 'sample-plugin', { enabled: true }), {
    ok: true,
    value: {
      onlineCatalogEnabled: false,
      catalogUrl: 'https://catalog.invalid/index.json',
      dailyUpdateCheck: false,
    },
  })
  assert.deepEqual(state.calls, [
    'plugin:update:sample-plugin:true',
    'status:sample-plugin:enabled',
    'order:enabled:sample-plugin',
    'host:sync',
  ])
})

test('a status that cannot be written is reported instead of answering ok', async () => {
  const state = fixture()
  state.breakStatusWrites()
  const handler = state.handlers.get('plugin-preferences-instance-set')!
  assert.deepEqual(await handler(state.panelEvent, 'sample-plugin', { enabled: true }), {
    ok: false,
    error: 'registry_unavailable',
  })
  assert.ok(!state.calls.includes('order:enabled:sample-plugin'))
})
