// 必須是第一個 import：ES 模組依 import 順序執行，啟動標記要在其他大型模組載入前寫好。
import { hookStartupMarker } from './main/early-hook-startup-marker.ts'

import { app, BrowserWindow, screen, ipcMain, session, protocol, powerMonitor, Notification } from 'electron'

import * as fs from 'fs'
import { createEventServer } from './event-server.ts'
import { createAgentAdapterRegistry } from './agent-adapter.ts'
import { createAgentAdapterOperations } from './agent-adapter-operations.ts'

import { ProjectMcpRegistryStore } from './project-mcp-registry.ts'

import { t } from './i18n.ts'

import { hookScriptDeployPath } from './integrations/paths.ts'
import { refreshInstalledIntegrationScripts, refreshAgentConfigIntegrations } from './integrations/registry.ts'
import { ensurePermissionToken, ensurePresentationToken } from './integrations/tokens.ts'
import { shouldDisableDevHardwareAcceleration } from './dev-runtime.ts'

import { configureSetupEnvironment } from './setup-environment.ts'
import { agentConfigEnvReady, createAgentConfigEnvironment, currentAgentConfigDirs } from './agent-config-dirs.ts'
import { createTurnEndWatcher, type TurnEndWatcher, type TurnEndWatcherDeps } from './main/turn-end-watcher.ts'
import { familyHasTranscript, locateTranscript, probeTranscript } from './transcript-turn-end.ts'

import { PetImportStaging } from './pet-import.ts'
import { takeSessionJumpContext } from './main/session-jump-runtime.ts'

import { registerIpc } from './ipc/register.ts'
import { registerPluginViewIpc } from './ipc/plugin-view.ts'
import { createIpcHandlers } from './main/ipc-handlers.ts'
import { mainState } from './main/state.ts'
import { appUserDataPaths } from './main/app-user-data.ts'
import { createShutdownCoordinator } from './main/shutdown.ts'
import { acquireSingleInstanceLock, relaunchApp } from './relaunch.ts'
import { disposeMainTimers } from './main/dispose-timers.ts'
import { flushMainLog, logMain, teeConsoleToLog } from './diagnostics/main-log.ts'
import { acquireRunMarker } from './diagnostics/session-marker.ts'
import type { LocalServerListenStatus } from './local-server-listen.ts'
import { installChildProcessGoneLogger, installCrashGuard, runStartupStep, type StartupStepResult } from './main/crash-guard.ts'
import { isTrustedRendererUrl, broadcastHistoryUpdated, broadcastPowerSaveState, configureSecureProtocol, createAchievementServices, createDesktopServices, createHistoryServices, createPanelWindow, createPermissionServices, isClaudePermissionRespondEnabled, createPetWindow, createPluginServices, createPresentationServices, createProgressionServices, createProjectRoutingServices, createWindowsFullscreenServices, getPetsJsonPath, initializePluginCatalogAutoCheck, appUpdateRuntime, normalizeIngressEvent, persistCurrentPetWindowState, rehomePetWindowForDisplayChange, sanitizePetId, growth, historyRuntime, localPorts, nativeDialogs, petWindowModes, pluginCatalogRuntime, pluginRuntime, registerRuntimeDiagnostics, serverHealthTracker, showPetWindow, syncPluginHost, syncWindowsFullscreenTargets, unregisterPermissionHotkeys } from './main/runtime.ts'

// Captured before entering Edge: the window becomes a small handle, so hover/click must restore this exact snapshot.

// Installed first so a failure in any later service cannot surface Electron's native crash dialog or silently kill the tray app.
teeConsoleToLog()
// Installers and window state reach Electron only through this seam so the installers can also run from the CLI and tests.
// macOS／Linux 從 Dock 啟動時看不到 shell 設定檔的 CLAUDE_CONFIG_DIR 等變數，啟動就先在背景問 login shell。
const agentConfigEnvironment = createAgentConfigEnvironment()
void agentConfigEnvironment.ready()
configureSetupEnvironment({
  appData: () => app.getPath('appData'),
  userData: () => app.getPath('userData'),
  isPackaged: () => app.isPackaged,
  resourcesPath: () => process.resourcesPath,
  agentConfigEnv: () => agentConfigEnvironment.snapshot(),
  agentConfigEnvReady: () => agentConfigEnvironment.ready(),
})

const runMarker = acquireRunMarker(appUserDataPaths().logs)
const crashGuard = installCrashGuard({
  log: (level, message, detail) => {
    if (level === 'error') console.error(message, ...(detail === undefined ? [] : [detail]))
    else console.warn(message)
  },
  onUserVisibleError: () => {
    try {
      if (!app.isReady() || !Notification.isSupported()) return
      new Notification({ title: t('reliability.crash.toastTitle'), body: t('reliability.crash.toastBody') }).show()
    } catch {}
  },
  onEscalate: () => { void showCrashEscalationDialog() },
})
installChildProcessGoneLogger(app, (_level, message) => console.error(message))
export const mainCrashGuardStats = () => crashGuard.stats()

// Enforce the renderer sandbox even if a BrowserWindow option regresses; must run before app readiness.
app.enableSandbox()
// Chromium's GPU process can access-violate on some Windows drivers under the Vite renderer; safe mode is explicit and development-only.
if (shouldDisableDevHardwareAcceleration(
  process.platform,
  app.isPackaged,
  process.env.VITE_DEV_SERVER_URL,
  process.env.AGENT_PETS_GPU_SAFE_MODE,
)) {
  app.disableHardwareAcceleration()
  console.info('Hardware acceleration disabled for Windows development safe mode')
}
// node:sqlite is behind Electron's experimental switch; keeping it in main avoids renderer access to the database.
app.commandLine.appendSwitch('experimental-sqlite')
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'agent-pets',
    // corsEnabled 讓面板能從 agent-pets://panel-theme 載入主題字型（一律是 CORS 請求）；
    // 只有這條路由送出 Access-Control-Allow-Origin，且只給受信任的面板來源。
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
])

// Async so a relaunched instance can wait for the old process to release the lock without blocking the main thread.
const singleInstanceLock: Promise<boolean> = acquireSingleInstanceLock(
  () => app.requestSingleInstanceLock(),
  { argv: process.argv },
).then(acquired => {
  if (!acquired) {
    hookStartupMarker.clear()
    app.quit()
  } else {
    // 拿到鎖就只剩本程序：接手 --relaunch 時舊實例（可能還活著）留下或沒寫的標記。
    hookStartupMarker.claim()
    app.on('second-instance', () => {
      showPetWindow()
    })
  }
  return acquired
})

let markIpcReady!: () => void
const ipcReady = new Promise<void>(resolve => { markIpcReady = resolve })
const startupResults: StartupStepResult[] = []
const startupLog = (level: 'error' | 'warn', message: string, detail?: unknown) => {
  console.error(message, ...(detail === undefined ? [] : [detail]))
  logMain(level, 'startup', message)
}
const startupTimings: Array<{ name: string; startMs: number; durationMs: number }> = []
const startupStep = async (name: string, fn: () => void | Promise<void>) => {
  const startMs = performance.now()
  try {
    return await runStartupStep(name, fn, startupLog, startupResults)
  } finally {
    const durationMs = performance.now() - startMs
    performance.mark(`agent-pets:startup:${name}`)
    startupTimings.push({ name, startMs: Math.round(startMs), durationMs: Math.round(durationMs * 10) / 10 })
  }
}

// Offered once per run; never relaunches on its own.
async function showCrashEscalationDialog(): Promise<void> {
  try {
    if (!app.isReady()) return
    const { response } = await nativeDialogs.showMessageBox(null, {
      type: 'warning',
      title: t('reliability.crash.escalateTitle'),
      message: t('reliability.crash.escalateMessage'),
      buttons: [t('reliability.crash.escalateRestart'), t('reliability.crash.escalateContinue')],
      defaultId: 0,
      cancelId: 1,
    })
    if (response === 0) {
      relaunchApp(app)
      shutdown.runNow()
      app.exit(0)
    }
  } catch {}
}

async function showStartupFailureDialog(): Promise<void> {
  try {
    const { response } = await nativeDialogs.showMessageBox(null, {
      type: 'error',
      title: t('reliability.startup.failedTitle'),
      message: t('reliability.startup.failedMessage'),
      buttons: [t('reliability.startup.retry'), t('reliability.startup.quit')],
      defaultId: 0,
      cancelId: 1,
    })
    if (response === 0) {
      relaunchApp(app)
      shutdown.runNow()
      app.exit(0)
    } else {
      app.quit()
    }
  } catch {}
}

async function bootstrapApp(): Promise<void> {
  if (!(await singleInstanceLock)) return

  registerRuntimeDiagnostics(() => startupResults.map(result => ({ name: result.name, ok: result.ok, ...startupTimings.find(timing => timing.name === result.name) })), () => crashGuard.stats(), runMarker.previousRunUnclean)
  if (runMarker.previousRunUnclean) {
    logMain('warn', 'startup', 'previous run did not exit cleanly')
    try {
      if (Notification.isSupported()) {
        new Notification({ title: t('reliability.unclean.title'), body: t('reliability.unclean.body') }).show()
      }
    } catch {}
  }

  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false)
  })

  await startupStep('integration-scripts', () => {
    mainState.eventToken = refreshInstalledIntegrationScripts(app.getVersion(), { deferAgentConfig: true })
    // 改寫 agent 設定目錄裡的檔案要等目錄解析完，不阻塞啟動。
    void agentConfigEnvReady().then(() => refreshAgentConfigIntegrations(app.getVersion()))
  })
  await startupStep('adapters', () => {
    mainState.agentAdapterRegistry = createAgentAdapterRegistry(createAgentAdapterOperations({ claudePermissionRespondEnabled: isClaudePermissionRespondEnabled }))
    mainState.projectMcpRegistry = new ProjectMcpRegistryStore(
      appUserDataPaths().projectMcpRegistry,
    )
  })
  await startupStep('project-routing', createProjectRoutingServices)
  let permissionToken = ''
  let presentationToken = ''
  await startupStep('tokens', () => {
    permissionToken = ensurePermissionToken()
    presentationToken = ensurePresentationToken()
  })
  await startupStep('protocol', configureSecureProtocol)
  await startupStep('windows-fullscreen', createWindowsFullscreenServices)
  await startupStep('desktop', createDesktopServices)
  mainState.petImport = new PetImportStaging({
    root: hookScriptDeployPath(),
    sanitizePetId,
    builtinPetIds: async () => {
      const raw = JSON.parse(await fs.promises.readFile(getPetsJsonPath(), 'utf-8')) as unknown
      return Array.isArray(raw) ? raw.flatMap(pet => (pet && typeof pet.id === 'string' ? [pet.id] : [])) : []
    },
  })
  // 視窗一載入就會呼叫 IPC，所以在建立寵物視窗前註冊；服務還沒好的請求會等 ipcReady。
  registerPluginViewIpc(ipcMain, () => mainState.pluginPanelViewController)
  registerIpc(ipcMain, {
    pet: () => mainState.petWindow,
    panel: () => mainState.panelWindow,
    isTrustedUrl: isTrustedRendererUrl,
  }, createIpcHandlers({ exit: code => { shutdown.runNow(); app.exit(code) } }), ipcReady)
  // The pet becomes visible before plugins, history or achievements so a slow disk never delays the first paint.
  await startupStep('pet-window', createPetWindow)
  await startupStep('plugins', createPluginServices)
  await startupStep('fullscreen-targets', () => {
    syncWindowsFullscreenTargets()
    mainState.windowsFullscreenDetector?.refresh()
  })
  await startupStep('power-monitor', () => {
    powerMonitor.on('resume', () => mainState.pluginHostWindow?.handleSystemResume())
    powerMonitor.on('on-battery', broadcastPowerSaveState)
    powerMonitor.on('on-ac', broadcastPowerSaveState)
    broadcastPowerSaveState()
  })
  await startupStep('presentation', () => createPresentationServices(presentationToken))
  await startupStep('plugin-host', async () => {
    await syncPluginHost()
    initializePluginCatalogAutoCheck()
    appUpdateRuntime.initializeAutoCheck()
  })
  await startupStep('display-events', () => {
    screen.on('display-added', rehomePetWindowForDisplayChange)
    screen.on('display-removed', rehomePetWindowForDisplayChange)
    screen.on('display-metrics-changed', rehomePetWindowForDisplayChange)
  })
  await startupStep('permission', () => createPermissionServices(permissionToken))
  await startupStep('progression', createProgressionServices)
  await startupStep('achievements', createAchievementServices)
  await startupStep('history', createHistoryServices)

  await startupStep('event-server', () => {
  mainState.eventServer = createEventServer(
    // 視窗關閉後變數可能尚未歸零；對已銷毀的 webContents send 會拋錯，使 onEvent（通知、XP、歷史）被整個跳過。
    () => [mainState.petWindow, mainState.panelWindow].filter((w): w is BrowserWindow => w !== null && !w.isDestroyed()),
    mainState.eventToken,
    (event) => {
      if (event.originalEvent === 'AgentPetsIntegrationTest') {
        mainState.pendingIntegrationTests.get(event.sessionId)?.()
      }
      try { mainState.sessionSnapshot.record(event) } catch {}
      try { mainState.sessionJump?.record(event, takeSessionJumpContext(event)) } catch {}
      try {
        mainState.desktopNotifications?.handleEvent(event)
      } catch {
        console.error('Desktop notification handling failed')
      }
      growth.handleEvent(event)
      try {
        const routedPetId = event.routedPetId ?? growth.activePetId()
        // Same-turn events share one SQLite commit; the broadcast is coalesced too.
        mainState.historyStore?.queueEvent(event, routedPetId, broadcastHistoryUpdated)
      } catch (error) {
        console.error('History event handling failed', error)
      }
    },
    normalizeIngressEvent,
    (() => {
      const health = serverHealthTracker().register('event', localPorts().event)
      return {
        port: localPorts().event,
        onStatus: (status: LocalServerListenStatus) => {
          if (status.state === 'listening') hookStartupMarker.listening()
          health.onStatus(status)
        },
        onPersistentFailure: (status: LocalServerListenStatus) => {
          // 埠一直綁不上時，hook 不該再為了等它而重試。
          hookStartupMarker.clear()
          health.onPersistentFailure(status)
        },
        onHandle: health.attach,
        // agent 沒送結束事件時（中斷、拒絕工具），由對話紀錄檔補上；走同一條事件流程。
        onDispatcher: (dispatch: TurnEndWatcherDeps['dispatch']) => {
          turnEndWatcher = createTurnEndWatcher({
            now: Date.now,
            sessions: () => mainState.sessionSnapshot.list(),
            session: (source, sessionId) => mainState.sessionSnapshot.get(source, sessionId),
            configDir: family => currentAgentConfigDirs()[family].path,
            hasTranscript: familyHasTranscript,
            locate: locateTranscript,
            probe: probeTranscript,
            dispatch,
          })
          turnEndWatcher.start()
        },
      }
    })(),
  )
  })
  if (!mainState.eventServer) hookStartupMarker.clear()

  void mainState.petImport?.recoverStale().catch(() => undefined)

  markIpcReady()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createPetWindow()
      createPanelWindow()
    } else {
      showPetWindow()
    }
  })

  // Created last so the second renderer does not compete with the pet's first paint; ensureDesktopWindows() creates it on demand and every consumer tolerates null.
  await startupStep('panel-window', createPanelWindow)
  syncWindowsFullscreenTargets()
  if (startupResults.some(result => !result.ok)) {
    // Services start independently; only offer retry/quit when nothing visible could be created.
    if (!mainState.petWindow) await showStartupFailureDialog()
  }
}

app.whenReady().then(bootstrapApp).catch(async error => {
  markIpcReady()
  startupLog('error', 'Application bootstrap failed', error)
  hookStartupMarker.clear()
  try {
    if (!mainState.petWindow) createPetWindow()
  } catch (windowError) {
    startupLog('error', 'Fallback pet window failed', windowError)
  }
  await showStartupFailureDialog()
})

function teardownMainServices(): void {
  mainState.isQuitting = true
  runMarker.clear()
  hookStartupMarker.clear()
  flushMainLog()
  pluginRuntime.dispose()
  mainState.windowsFullscreenDetector?.stop()
  mainState.windowsFullscreenDetector = null
  if (mainState.panelBlurHideHandle) clearTimeout(mainState.panelBlurHideHandle)
  mainState.panelBlurHideHandle = null
  mainState.windowsFullscreenAutoHiddenPet = false
  mainState.windowsFullscreenAutoHiddenPanel = false
  historyRuntime.dispose()
  pluginCatalogRuntime.dispose()
  appUpdateRuntime.dispose()
  if (mainState.localUsageScanTimer) clearInterval(mainState.localUsageScanTimer)
  mainState.localUsageScanTimer = null
  mainState.localUsageReader = null
  mainState.localUsageScanPromise = null
  mainState.presentationController?.clear()
  mainState.permissionBroker?.shutdown()
  growth.dispose()
  mainState.historyStore?.close()
  mainState.historyStore = null
  mainState.projectRoutingStore?.close()
  mainState.projectRoutingStore = null
  petWindowModes.dispose()
  disposeMainTimers(mainState)
}

const shutdown = createShutdownCoordinator({
  // Debounced position writes must land before the stores close or the app exits.
  flush: () => {
    if (mainState.persistBoundsHandle || mainState.shimejiPersistHandle) persistCurrentPetWindowState()
  },
  pendingWork: () => mainState.localUsageScanPromise,
  teardown: teardownMainServices,
  quit: () => app.quit(),
  log: (message, error) => console.error(message, error),
})

app.on('before-quit', event => {
  mainState.isQuitting = true
  shutdown.onBeforeQuit(event)
})

app.on('will-quit', () => {
  unregisterPermissionHotkeys()
  mainState.permissionRelay?.shutdown()
  mainState.permissionRelay = null
  mainState.permissionBroker = null
  mainState.permissionAdapterServer?.closeAllConnections?.()
  mainState.permissionAdapterServer?.close()
  mainState.permissionAdapterServer = null
  mainState.desktopNotifications?.destroy()
  mainState.desktopNotifications = null
  mainState.desktopTray?.destroy()
  mainState.desktopTray = null
  mainState.presentationMcpServer?.closeAllConnections?.()
  mainState.presentationMcpServer?.close()
  mainState.presentationMcpServer = null
  mainState.presentationController = null
  turnEndWatcher?.stop()
  turnEndWatcher = null
  mainState.eventServer?.closeAllConnections?.()
  mainState.eventServer?.close()
  mainState.eventServer = null
})

let turnEndWatcher: TurnEndWatcher | null = null

// Agent Pets is a tray application on every supported desktop platform.
// Hiding or closing its windows must not stop hooks or background status.
app.on('window-all-closed', () => {
})
