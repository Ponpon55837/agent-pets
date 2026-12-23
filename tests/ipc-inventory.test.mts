import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { IPC } from '#shared/ipc/contract.ts'
import { ipcInventoryRows, renderIpcInventory } from '../scripts/generate-ipc-inventory.mjs'

const mainSource = readFileSync(path.resolve('electron/main.ts'), 'utf8')
const windowsSource = readFileSync(path.resolve('electron/main/desktop-windows.ts'), 'utf8')
const servicesSource = readFileSync(path.resolve('electron/main/services.ts'), 'utf8')
const pluginSuiteSource = readFileSync(path.resolve('electron/main/plugin-suite.ts'), 'utf8')
const hostSource = readFileSync(path.resolve('electron/plugin-host-window.ts'), 'utf8')
const panelViewSource = readFileSync(path.resolve('electron/plugin-panel-view.ts'), 'utf8')
const pluginUiPreloadSource = readFileSync(path.resolve('electron/plugin-ui-preload.ts'), 'utf8')
const pluginUiBridgeSource = readFileSync(path.resolve('electron/plugin-panel-view-bridge.ts'), 'utf8')
const preloadSource = readFileSync(path.resolve('electron/preload.ts'), 'utf8')
const pluginHostPreloadSource = readFileSync(path.resolve('electron/plugin-host-preload.ts'), 'utf8')

const electronSources = (readdirSync(path.resolve('electron'), { recursive: true }) as string[])
  .filter(file => file.endsWith('.ts'))
  .map(file => ({ file: file.replaceAll('\\', '/'), text: readFileSync(path.resolve('electron', file), 'utf8') }))

test('the generated IPC inventory is up to date', () => {
  assert.equal(readFileSync(path.resolve('docs/security/ipc-inventory.md'), 'utf8'), renderIpcInventory())
  assert.ok(ipcInventoryRows().length >= 150)
})

test('IPC is registered, sent and exposed only through the contract', () => {
  const using = (pattern: RegExp) => electronSources.filter(({ text }) => pattern.test(text)).map(({ file }) => file).sort()
  assert.deepEqual(using(/ipcMain\??\.(?:handle|handleOnce|on|once|addListener)\(/), ['ipc/plugin-view.ts', 'ipc/register.ts'])
  assert.deepEqual(using(/[wW]ebContents\??\.(?:send|sendToFrame)\(|\bcontents\??\.send\(/), ['ipc/emit.ts', 'plugin-panel-view.ts'])
  assert.deepEqual(using(/\.postMessage\(PLUGIN_IPC/), ['plugin-host-window.ts'])
  assert.deepEqual(using(/\bipcRenderer\b/), ['plugin-host-preload.ts', 'plugin-ui-preload.ts', 'preload.ts'])
  assert.match(preloadSource, /exposeInMainWorld\('electronAPI', createRendererApi\(ipcRenderer\)\)/)
  assert.doesNotMatch(pluginHostPreloadSource, /ipcRenderer\.(?:invoke|send|on|removeListener)\(\s*['"]/)
  assert.doesNotMatch(pluginUiPreloadSource, /ipcRenderer\.(?:invoke|send|sendSync|on|removeListener)\(\s*['"]/)
  assert.match(pluginUiPreloadSource, /contextBridge\.executeInMainWorld\(\{ func: installPluginPanelApi, args: \[api, PLUGIN_ERROR_CODES\] \}\)/)
  assert.doesNotMatch(pluginUiPreloadSource, /exposeInMainWorld/)
  assert.match(pluginUiBridgeSource, /export interface PluginPanelPublicApi/)
})

test('growth reset and database maintenance IPC are panel-only', () => {
  for (const { sender } of [IPC.growthMaintenance.armGrowthReset, IPC.growthMaintenance.resetGrowth, IPC.growthMaintenance.runDbMaintenance]) {
    assert.equal(sender, 'panel')
  }
})

test('renderer windows and plugin views explicitly retain Electron security defaults', () => {
  assert.ok(mainSource.split('\n').length < 1_200)
  // 寵物與面板共用同一份安全設定（行為測試在 desktop-windows.test.mts）。
  const creators = electronSources.filter(({ text }) => /new BrowserWindow\(/.test(text)).map(({ file }) => file).sort()
  assert.deepEqual(creators, ['main/services.ts', 'plugin-host-window.ts'])
  assert.match(servicesSource, /createWindow: windowOptions => new BrowserWindow\(windowOptions\)/)
  for (const setting of [/webSecurity:\s*true/, /contextIsolation:\s*true/, /sandbox:\s*true/, /nodeIntegration:\s*false/]) assert.match(windowsSource, setting)
  assert.match(windowsSource, /secureRendererWindow\(window, deps\.page\.isTrustedUrl\)/)

  assert.match(hostSource, /webSecurity:\s*true/)
  assert.match(hostSource, /contextIsolation:\s*true/)
  assert.match(hostSource, /sandbox:\s*true/)
  assert.match(hostSource, /nodeIntegration:\s*false/)
  assert.match(hostSource, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/)
  assert.match(hostSource, /will-navigate/)
  assert.match(hostSource, /will-redirect/)
  assert.match(hostSource, /will-attach-webview/)

  assert.match(panelViewSource, /webSecurity:\s*true/)
  assert.match(panelViewSource, /setPermissionRequestHandler\([^\n]+callback\(false\)/)
  assert.match(panelViewSource, /setPermissionCheckHandler\(\(\) => false\)/)
  assert.match(panelViewSource, /will-download/)
  assert.match(panelViewSource, /will-navigate/)
  assert.match(panelViewSource, /will-redirect/)
  assert.match(panelViewSource, /will-attach-webview/)
})

test('plugin panel views keep a transparent native background so plugins can round their own corners', () => {
  assert.match(pluginSuiteSource, /createView: options => \{\s+const view = deps\.createWebContentsView\(options\)[\s\S]{0,200}view\.setBackgroundColor\('#00000000'\)/)
  assert.match(servicesSource, /createWebContentsView: viewOptions => new WebContentsView\(viewOptions\)/)
})

test('every non-default Electron session rejects permission requests and checks', () => {
  const networkSessionStart = pluginSuiteSource.indexOf("session.fromPartition('plugin-network')")
  assert.notEqual(networkSessionStart, -1)
  const networkSession = pluginSuiteSource.slice(networkSessionStart, networkSessionStart + 1_200)
  assert.match(networkSession, /setPermissionRequestHandler\([^\n]+callback\(false\)/)
  assert.match(networkSession, /setPermissionCheckHandler\(\(\) => false\)/)

  assert.match(hostSource, /pluginSession\.setPermissionRequestHandler\([^\n]+callback\(false\)/)
  assert.match(hostSource, /pluginSession\.setPermissionCheckHandler\(\(\) => false\)/)
  for (const source of [hostSource, panelViewSource]) {
    assert.match(source, /pluginNoEgressProxy\(\)/)
    assert.match(source, /setProxy\((await pluginNoEgressProxy\(\)|proxy)\)/)
    assert.match(source, /setWebRTCIPHandlingPolicy\(PLUGIN_WEBRTC_IP_HANDLING_POLICY\)/)
  }
  assert.match(mainSource, /defaultSession\.setPermissionCheckHandler\(\(\) => false\)/)
  assert.match(mainSource, /defaultSession\.setPermissionRequestHandler\([\s\S]{0,150}callback\(false\)/)
})
