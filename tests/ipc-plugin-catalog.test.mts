import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginCatalogDocument, PluginCatalogPanelItem, PluginCatalogVersion } from '#shared/types/plugin-catalog.ts'
import type { PluginPreferencesStore } from '../electron/plugin-preferences.ts'
import type { PluginRegistry } from '../electron/plugin-registry.ts'
import type { PluginCatalogIpcDependencies } from '../electron/ipc/plugin-catalog.ts'
import { createPendingPluginInstalls } from '../electron/plugin-pending-installs.ts'
import { createPluginCatalogIpc } from '../electron/ipc/plugin-catalog.ts'
import { catalogFingerprintMatches, isPluginCatalogUrl, selectLatestCompatiblePluginVersion } from '../electron/plugin-catalog.ts'
import { fakeService } from './support/fake-service.mts'
import { createFakeIpcMain } from './support/fake-ipc.mts'
import { registerIpc } from '../electron/ipc/register.ts'
import { ipcEvent, ipcWindows } from './support/ipc-harness.mts'

function fixture() {
  const { ipcMain, handlers } = createFakeIpcMain()
  const panelEvent = ipcEvent('panel')
  const calls: string[] = []
  const pluginVersion: PluginCatalogVersion = {
    version: '1.2.0', apiVersion: '1', url: 'https://cdn.example.test/sample.zip', sha256: 'a'.repeat(64),
    size: 3, publishedAt: '2026-01-01T00:00:00.000Z',
  }
  const plugin: PluginCatalogDocument['plugins'][number] = {
    id: 'sample-plugin',
    name: { 'zh-TW': '範例', 'en-US': 'Sample' },
    description: { 'zh-TW': '測試', 'en-US': 'Test' },
    author: 'Fixture author',
    versions: [pluginVersion],
  }
  const document: PluginCatalogDocument = { schemaVersion: 1, plugins: [plugin] }
  const preferences = {
    onlineCatalogEnabled: true,
    catalogUrl: 'https://raw.githubusercontent.com/Ponpon55837/agent-pets-plugins/main/index.json',
    dailyUpdateCheck: false,
  }
  const registry = {
    list: () => [{ id: 'sample-plugin', currentVersion: '1.0.0' }],
    planInstall: () => ({ ok: true, value: {
      token: 'fixture-plan', kind: 'update', pluginId: 'sample-plugin', version: '1.2.0',
      signatureFingerprint: undefined, signatureStatus: 'unsigned',
    } }),
    discardPlan: (token: string) => { calls.push(`discard:${token}`) },
  }
  let cache: { url: string; document: PluginCatalogDocument } | null = null
  const opened: string[] = []
  const deps: PluginCatalogIpcDependencies = {
    getRegistry: () => fakeService<PluginRegistry>(registry),
    getPreferencesStore: () => fakeService<PluginPreferencesStore>({ get: () => preferences }),
    getCatalogCache: () => cache,
    setCatalogCache: value => { cache = value; calls.push('catalog:cache') },
    createCatalogGateway: () => ({
      load: async () => ({ ok: true as const, value: document }),
      download: async () => ({ ok: true as const, value: new Uint8Array([1, 2, 3]) }),
    }),
    buildCatalogItems: (_document, installed): PluginCatalogPanelItem[] => {
      calls.push(`items:${installed.length}`)
      return []
    },
    isPluginCatalogUrl,
    selectLatestVersion: selectLatestCompatiblePluginVersion,
    catalogFingerprintMatches,
    pendingInstalls: createPendingPluginInstalls(),
    issueReportBaseUrl: () => 'https://github.com/example/plugins/issues/new',
    openExternal: async url => { opened.push(url) },
  }
  registerIpc(ipcMain, ipcWindows, { pluginCatalog: createPluginCatalogIpc(deps) })
  return { handlers, panelEvent, calls, opened, document, plugin, pluginVersion }
}

test('catalog IPC loads through the injected gateway and remembers a validated install plan', async () => {
  const state = fixture()
  const list = state.handlers.get('plugin-catalog-list')!
  const listing = await list(state.panelEvent) as {
    ok: boolean
    value?: PluginCatalogPanelItem[]
  }
  assert.equal(listing.ok, true)
  assert.equal(listing.value?.length, 0)
  assert.deepEqual(state.calls, ['catalog:cache', 'items:1'])

  const install = state.handlers.get('plugin-catalog-install')!
  const result = await install(state.panelEvent, 'sample-plugin', '1.2.0') as {
    ok: boolean
    value?: { source: string; token: string }
  }
  assert.deepEqual(result, { ok: true, value: { token: 'fixture-plan', kind: 'update', pluginId: 'sample-plugin', version: '1.2.0', signatureFingerprint: undefined, signatureStatus: 'unsigned', source: 'catalog' } })
  assert.equal(state.pluginVersion.version, '1.2.0')
})

test('issue report IPC only passes a validated report URL to the injected external opener', async () => {
  const state = fixture()
  const report = state.handlers.get('plugin-report-issue')!
  assert.deepEqual(await report(state.panelEvent, 'sample-plugin'), {
    ok: true,
    value: { opened: true },
  })
  assert.equal(state.opened.length, 1)
  assert.match(state.opened[0]!, /^https:\/\/github\.com\/example\/plugins\/issues\/new\?/)
  assert.deepEqual(await report(state.panelEvent, 'bad id'), { ok: false, error: 'invalid_request' })
  assert.equal(state.opened.length, 1)
})

test('a catalog download that fails verification is discarded at once', async () => {
  const state = fixture()
  await state.handlers.get('plugin-catalog-list')!(state.panelEvent)
  const install = state.handlers.get('plugin-catalog-install')!
  state.plugin.publicKeyFingerprint = 'b'.repeat(64)
  assert.deepEqual(await install(state.panelEvent, 'sample-plugin', '1.2.0'), { ok: false, error: 'signature_mismatch' })
  assert.equal(state.calls.filter(call => call === 'discard:fixture-plan').length, 1)
})
