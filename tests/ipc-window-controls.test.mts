import assert from 'node:assert/strict'
import test from 'node:test'
import type { DesktopPreferences } from '#shared/types/desktop.ts'
import { IPC } from '#shared/ipc/contract.ts'
import { createWindowControlsIpc, type WindowControlsIpcDependencies } from '../electron/ipc/window-controls.ts'
import { fakeBrowserWindow } from './support/fake-electron.mts'
import { createFakeIpcMain } from './support/fake-ipc.mts'
import { registerIpc } from '../electron/ipc/register.ts'
import { ipcEvent, ipcWindows, trustedIpcEvent } from './support/ipc-harness.mts'

function createDeps(overrides: Partial<WindowControlsIpcDependencies>): WindowControlsIpcDependencies {
  return {
    getPetWindow: () => null,
    getPanelWindow: () => null,
    // DesktopPreferences 欄位很多，受測程式只讀右鍵隱藏開關。
    getDesktopPreferences: () => ({ rightClickHideEnabled: true }) as unknown as DesktopPreferences,
    getPetWindowMode: () => 'normal',
    getNormalPetBounds: () => null,
    setNormalPetBounds: () => undefined,
    getEdgeRestoreBounds: () => null,
    setEdgeRestoreBounds: () => undefined,
    getAnchorBottomCenter: () => null,
    setAnchorBottomCenter: () => undefined,
    getPetContentHeight: () => null,
    setPetContentHeight: () => undefined,
    setPanelFullscreenAutoHidden: () => undefined,
    setPanelBlurLock: () => undefined,
    finiteNumber: value => typeof value === 'number' && Number.isFinite(value) ? value : null,
    requestPanelMinimum: () => undefined,
    resetPanelSize: () => undefined,
    getDisplayWorkArea: bounds => bounds,
    animateBounds: () => undefined,
    persistPetBounds: () => undefined,
    persistCurrentPetWindowState: () => undefined,
    repositionVisiblePanel: () => undefined,
    hidePetWindow: () => undefined,
    showPanelWindow: () => undefined,
    quit: () => undefined,
    relaunch: () => undefined,
    exit: () => undefined,
    setPresentationStatus: () => undefined,
    updatePluginAgentStatus: () => undefined,
    ...overrides,
  }
}

test('window control IPC keeps sender scopes, bounds clamps, and hidden-pet preferences', () => {
  const { ipcMain, listeners: handlers } = createFakeIpcMain()
  const calls: string[] = []
  const petWindow = fakeBrowserWindow({
    isVisible: () => true,
    hide: () => calls.push('pet-hide'),
    setIgnoreMouseEvents: (ignore: boolean) => calls.push(`passthrough:${ignore}`),
    getBounds: () => ({ x: 0, y: 0, width: 200, height: 200 }),
    getPosition: () => [0, 0] as [number, number],
    getSize: () => [200, 200] as [number, number],
  })
  const panelWindow = fakeBrowserWindow({
    isVisible: () => true,
    hide: () => calls.push('panel-hide'),
    getBounds: () => ({ x: 0, y: 0, width: 400, height: 500 }),
    setBounds: () => assert.fail('renderer resize must use the programmatic size path'),
  })
  let status: unknown = null
  registerIpc(ipcMain, ipcWindows, { windowControls: createWindowControlsIpc({
    // Click-through is disabled on Linux (PET-06); pin a supporting platform so CI on ubuntu matches.
    platform: 'darwin',
    getPetWindow: () => petWindow,
    getPanelWindow: () => panelWindow,
    // DesktopPreferences 欄位很多，受測程式只讀右鍵隱藏開關。
    getDesktopPreferences: () => ({ rightClickHideEnabled: true }) as unknown as DesktopPreferences,
    getPetWindowMode: () => 'normal',
    getNormalPetBounds: () => null,
    setNormalPetBounds: () => undefined,
    getEdgeRestoreBounds: () => null,
    setEdgeRestoreBounds: () => undefined,
    getAnchorBottomCenter: () => null,
    setAnchorBottomCenter: () => undefined,
    getPetContentHeight: () => null,
    setPetContentHeight: height => calls.push(`content-height:${height}`),
    setPanelFullscreenAutoHidden: value => calls.push(`panel-auto-hidden:${value}`),
    setPanelBlurLock: lock => calls.push(`blur-lock:${JSON.stringify(lock)}`),
    finiteNumber: value => typeof value === 'number' && Number.isFinite(value) ? value : null,
    requestPanelMinimum: size => calls.push(`panel-minimum:${JSON.stringify(size)}`),
    resetPanelSize: () => calls.push('panel-reset-size'),
    getDisplayWorkArea: () => ({ x: 0, y: 0, width: 1_000, height: 800 }),
    animateBounds: bounds => calls.push(`pet-bounds:${JSON.stringify(bounds)}`),
    persistPetBounds: () => undefined,
    persistCurrentPetWindowState: () => undefined,
    repositionVisiblePanel: () => calls.push('reposition-panel'),
    hidePetWindow: () => calls.push('hide-pet'),
    showPanelWindow: () => calls.push('show-panel'),
    quit: () => calls.push('quit'),
    relaunch: () => calls.push('relaunch'),
    exit: code => calls.push(`exit:${code}`),
    setPresentationStatus: value => { status = value },
    updatePluginAgentStatus: () => calls.push('plugin-status'),
  }) })
  const send = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(trustedIpcEvent(channel), ...args)
  assert.equal(handlers.size, 12)
  const arrayWithFields = Object.assign([], { ignore: true, release: true, pinned: true, modal: true, width: 300, height: 300 })
  for (const malformed of [null, undefined, 'x', 7, true, [], arrayWithFields]) {
    for (const channel of [
      IPC.windowControls.setMousePassthrough.channel,
      IPC.windowControls.resizePanel.channel,
      IPC.windowControls.setPanelBlurLock.channel,
      IPC.windowControls.resizeWindow.channel,
      IPC.windowControls.reportContentHeight.channel,
    ]) send(channel, malformed)
  }
  assert.deepEqual(calls, [])
  send(IPC.windowControls.setMousePassthrough.channel, { ignore: true })
  send(IPC.windowControls.requestPetHide.channel)
  send(IPC.windowControls.resizePanel.channel, { width: 960, height: 800 })
  send(IPC.windowControls.resizePanel.channel, { width: 460, height: 720 })
  send(IPC.windowControls.resizePanel.channel, { width: 9_999, height: -1 })
  send(IPC.windowControls.resizePanel.channel, { width: 460, height: Number.NaN })
  send(IPC.windowControls.resizePanel.channel, { release: true })
  send(IPC.windowControls.resizePanel.channel, { release: 'yes' })
  send(IPC.windowControls.resetPanelSize.channel)
  send(IPC.windowControls.setPanelBlurLock.channel, { pinned: true, modal: 'yes', extra: 1 })
  send(IPC.windowControls.setPanelBlurLock.channel, { modal: false })
  send(IPC.windowControls.setPanelBlurLock.channel, { pinned: 'x' })
  send(IPC.windowControls.hidePanel.channel)
  send(IPC.windowControls.resizeWindow.channel, { width: 2_000, height: 20 })
  send(IPC.windowControls.reportContentHeight.channel, { height: 1_800 })
  send(IPC.windowControls.quitApp.channel)
  send(IPC.windowControls.restartApp.channel)
  send(IPC.windowControls.publishPresentationStatus.channel, { dnd: true, activePets: [] })
  assert.deepEqual(calls, [
    'passthrough:true',
    'hide-pet',
    'panel-minimum:{"width":960,"height":800}',
    'panel-minimum:{"width":460,"height":720}',
    'panel-minimum:{"width":9999,"height":0}',
    'panel-minimum:null',
    'panel-reset-size',
    'blur-lock:{"pinned":true}',
    'blur-lock:{"modal":false}',
    'panel-auto-hidden:false',
    'panel-hide',
    'pet-bounds:{"x":0,"y":120,"width":1600,"height":80}',
    'content-height:1600',
    'reposition-panel',
    'quit',
    'relaunch',
    'exit:0',
    'plugin-status',
  ])
  assert.deepEqual(status, { activePets: [], dnd: true, enabled: true })
  assert.deepEqual([...handlers.keys()], [
    IPC.windowControls.setMousePassthrough.channel,
    IPC.windowControls.requestPetHide.channel,
    IPC.windowControls.togglePanel.channel,
    IPC.windowControls.resizePanel.channel,
    IPC.windowControls.resetPanelSize.channel,
    IPC.windowControls.setPanelBlurLock.channel,
    IPC.windowControls.hidePanel.channel,
    IPC.windowControls.resizeWindow.channel,
    IPC.windowControls.reportContentHeight.channel,
    IPC.windowControls.quitApp.channel,
    IPC.windowControls.restartApp.channel,
    IPC.windowControls.publishPresentationStatus.channel,
  ])
})


test('click-through is never enabled on Linux where mouse-move cannot be forwarded', () => {
  const { ipcMain, listeners } = createFakeIpcMain()
  const calls: string[] = []
  const petWindow = fakeBrowserWindow({
    setIgnoreMouseEvents: (ignore: boolean) => { calls.push(`passthrough:${ignore}`) },
  })
  registerIpc(ipcMain, ipcWindows, { windowControls: createWindowControlsIpc(createDeps({
    platform: 'linux',
    getPetWindow: () => petWindow,
  })) })
  const handler = listeners.get(IPC.windowControls.setMousePassthrough.channel)
  handler?.(ipcEvent('pet'), { ignore: true })
  handler?.(ipcEvent('pet'), { ignore: false })
  assert.deepEqual(calls, ['passthrough:false'])
})

test('toggling the panel recreates it when no panel window exists yet or it was lost', () => {
  const { ipcMain, listeners } = createFakeIpcMain()
  const calls: string[] = []
  registerIpc(ipcMain, ipcWindows, { windowControls: createWindowControlsIpc(createDeps({
    getPetWindow: () => fakeBrowserWindow(),
    showPanelWindow: view => { calls.push(`show:${view}`) },
  })) })
  listeners.get(IPC.windowControls.togglePanel.channel)?.(ipcEvent('pet'))
  assert.deepEqual(calls, ['show:restore'])
})
