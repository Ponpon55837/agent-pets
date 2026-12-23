import * as fs from 'fs'
import * as path from 'path'
import { app, screen, shell, Menu } from 'electron'
import { join } from 'path'
import { getQuotaUsage } from '../quota.ts'
import { writeJsonAtomic } from '../desktop-preferences.ts'
import { installProjectMcp, planProjectMcp, removeProjectMcp } from '../project-mcp-setup.ts'
import { PLUGIN_ARCHIVE_SKIN_IMAGE_MAX_BYTES } from '../plugin-registry.ts'
import { locale, t } from '../i18n.ts'
import { createPluginSkinPetId } from '#shared/utils/pet-id.ts'
import { clampWindowBounds } from '../pet-window-mode.ts'
import { hookScriptDeployPath, presentationMcpScriptPath } from '../integrations/paths.ts'
import { installIntegration, uninstallIntegration } from '../integrations/registry.ts'
import { ensurePresentationMcpScript } from '../integrations/hook-script.ts'
import { requireNodeBin, resolveNodeBin } from '../integrations/node-runtime.ts'
import { parsePetBehaviorManifest } from '../pet-behavior-manifest.ts'
import { ensureDirectoryWithin, writeFileWithin } from '../ipc/pet-assets-fs.ts'
import { pruneCorruptCopies } from './db-recovery.ts'
import { agentConfigEnvReady } from '../agent-config-dirs.ts'
import { isSupportedRasterImage, rasterContentType } from '#shared/utils/pet-sprite-validation.ts'
import { isIntegrationTarget } from '../ipc/integrations.ts'
import { OnboardingStore } from '../onboarding-state.ts'
import { mainState } from './state.ts'
import { appUserDataPaths } from './app-user-data.ts'
import { relaunchApp } from '../relaunch.ts'
import { logMain } from '../diagnostics/main-log.ts'
import { MAX_PET_IMAGE_BYTES, MAX_PET_JSON_BYTES, MAX_PET_UNCOMPRESSED_BYTES, MAX_PET_ZIP_BYTES, MAX_PET_ZIP_ENTRIES, animateBounds, applyNormalPetBounds, availablePetIds, broadcastDesktopPreferences, broadcastHistoryUpdated, clearEdgeDwell, currentDesktopPreferences, currentHistorySummary, currentPowerSaveState, displayForBounds, enabledPluginRoot, finiteNumber, getPetsJsonPath, hidePetWindow, appUpdateRuntime, isProgressionPetId, persistCurrentPetWindowState, persistPetBounds, petModeState, readRegularFileWithin, refreshLocalUsage, repositionVisiblePanel, safeJoin, sanitizePetId, scheduleEdgeDwell, scheduleShimejiPositionPersist, sendIntegrationTestEvent, setActiveProgressionPet, growth, dbMaintenance, nativeDialogs, reloadPetRenderers, exportDiagnostics, serverHealthTracker, setPetWindowMode, showPanelWindow, updateDesktopPreferences, waitForIntegrationTestReceipt, scheduleEdgeRedock, listPermissionAuditEntries, clearPermissionAuditLog, toggleMiniMode, requestPanelMinimum, resetPanelSize } from './runtime.ts'
import { createSessionJumpIpc } from '../ipc/session-jump.ts'
import { createReliabilityIpc } from '../ipc/reliability.ts'
import { createPetMotionIpc } from '../ipc/pet-motion.ts'
import { createPetContextMenuIpc } from '../ipc/pet-context-menu.ts'
import { createWindowControlsIpc } from '../ipc/window-controls.ts'
import { createDesktopIpc } from '../ipc/desktop.ts'
import { createAppUpdateIpc } from '../ipc/app-update.ts'
import { createProgressionIpc } from '../ipc/progression.ts'
import { createGrowthMaintenanceIpc } from '../ipc/growth-maintenance.ts'
import { createPermissionIpc } from '../ipc/permission.ts'
import { createAdapterIpc } from '../ipc/adapters.ts'
import { createQuotaIpc } from '../ipc/quota.ts'
import { createHistoryIpc } from '../ipc/history.ts'
import { createIntegrationIpc } from '../ipc/integrations.ts'
import { createProjectPetsIpc } from '../ipc/project-pets.ts'
import { createOnboardingIpc } from '../ipc/onboarding.ts'
import { createProjectMcpIpc } from '../ipc/project-mcp.ts'
import { createPetsIpc } from '../ipc/pets.ts'
import { createPetAssetIpc } from '../ipc/pet-assets.ts'
import type { IpcHandlers } from '../ipc/register.ts'
import { createPluginIpcHandlers } from './plugin-ipc-handlers.ts'

// Fixed pane URL; the renderer never supplies a target.
const MACOS_LOGIN_ITEMS_SETTINGS_URL = 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension'

/** 把服務接到契約表；漏掉任何一個成員都無法編譯。 */
export function createIpcHandlers(options: { exit(code: number): void }): IpcHandlers {
  const onboardingStore = new OnboardingStore(appUserDataPaths().onboarding)
  return {
    ...createPluginIpcHandlers(),
    sessionJump: createSessionJumpIpc({
      runSessionJump: async (action, key) => mainState.sessionJump?.run(action, key) ?? { ok: false, error: 'unsupported' },
    }),

    reliability: createReliabilityIpc({
      reportRendererError: report => {
        mainState.rendererErrorCount += 1
        logMain('error', `renderer:${report.window}`, `${report.kind}: ${report.message}`, report.stack)
      },
      reloadRenderers: reloadPetRenderers,
      getServerHealth: () => serverHealthTracker().snapshot(),
      getSessionSnapshot: () => mainState.sessionSnapshot.list(),
      exportDiagnostics,
      retryServer: id => serverHealthTracker().retry(id),
    }),

    petMotion: createPetMotionIpc({
      getPetWindow: () => mainState.petWindow,
      clearEdgeDwell,
      clearShimejiPersist: () => {
        if (mainState.shimejiPersistHandle) clearTimeout(mainState.shimejiPersistHandle)
        mainState.shimejiPersistHandle = null
      },
      getDragPollHandle: () => mainState.dragPollHandle,
      setDragPollHandle: handle => { mainState.dragPollHandle = handle },
      setInterval: (callback, delay) => setInterval(callback, delay),
      clearInterval: handle => clearInterval(handle),
      getCursorScreenPoint: () => screen.getCursorScreenPoint(),
      getPetWindowMode: () => mainState.petWindowMode,
      applyNormalPetBounds,
      setEdgeRestoreBounds: bounds => { mainState.edgeRestoreBounds = bounds },
      setAnchorBottomCenter: anchor => { mainState.anchorBottomCenter = anchor },
      getPanelWindow: () => mainState.panelWindow,
      persistCurrentPetWindowState,
      scheduleEdgeDwell,
      getDesktopPreferences: currentDesktopPreferences,
      hasActivePermissionRequests: () => mainState.permissionBroker?.hasActiveRequests() ?? false,
      currentPowerSaveState,
      displayForBounds,
      clampWindowBounds,
      setNormalPetBounds: bounds => { mainState.normalPetBounds = bounds },
      scheduleShimejiPositionPersist,
      repositionVisiblePanel,
      scheduleEdgeRedock,
      smoothWalk: true,
    }),

    petContextMenu: createPetContextMenuIpc({
      getPetWindow: () => mainState.petWindow,
      actions: {
        isDndEnabled: () => currentDesktopPreferences().dndEnabled,
        setDnd: enabled => { updateDesktopPreferences({ dndEnabled: enabled }) },
        getPetMode: () => mainState.petWindowMode,
        toggleMiniMode,
        openPanel: () => showPanelWindow('restore'),
        openSettings: () => showPanelWindow('settings'),
        hidePet: hidePetWindow,
        quit: () => app.quit(),
      },
      labels: () => ({
        dnd: t('dnd'),
        miniMode: t('miniMode'),
        openPanel: t('openControlPanel'),
        openSettings: t('openSettings'),
        hidePet: t('hidePets'),
        quit: t('quit'),
      }),
      popup: (template, window) => { Menu.buildFromTemplate(template).popup({ window }) },
    }),

    windowControls: createWindowControlsIpc({
      getPetWindow: () => mainState.petWindow,
      getPanelWindow: () => mainState.panelWindow,
      getDesktopPreferences: currentDesktopPreferences,
      getPetWindowMode: () => mainState.petWindowMode,
      getNormalPetBounds: () => mainState.normalPetBounds,
      setNormalPetBounds: value => { mainState.normalPetBounds = value },
      getEdgeRestoreBounds: () => mainState.edgeRestoreBounds,
      setEdgeRestoreBounds: value => { mainState.edgeRestoreBounds = value },
      getAnchorBottomCenter: () => mainState.anchorBottomCenter,
      setAnchorBottomCenter: value => { mainState.anchorBottomCenter = value },
      getPetContentHeight: () => mainState.petContentHeight,
      setPetContentHeight: value => { mainState.petContentHeight = value },
      setPanelFullscreenAutoHidden: value => { mainState.windowsFullscreenAutoHiddenPanel = value },
      setPanelBlurLock: lock => {
        if (lock.pinned !== undefined) mainState.panelPinned = lock.pinned
        if (lock.modal !== undefined) mainState.panelModalOpen = lock.modal
      },
      finiteNumber,
      requestPanelMinimum,
      resetPanelSize,
      getDisplayWorkArea: bounds => screen.getDisplayMatching(bounds).workArea,
      animateBounds,
      persistPetBounds,
      persistCurrentPetWindowState,
      repositionVisiblePanel,
      hidePetWindow,
      showPanelWindow: view => showPanelWindow(view),
      quit: () => app.quit(),
      relaunch: () => relaunchApp(app),
      exit: options.exit,
      setPresentationStatus: status => { mainState.presentationStatusProjection = status },
      updatePluginAgentStatus: status => { mainState.pluginAgentStatusController?.update(status) },
    }),

    desktop: createDesktopIpc({
      getDesktopPreferences: () => mainState.desktopPreferences,
      getDesktopTray: () => mainState.desktopTray,
      broadcastDesktopPreferences,
      updateDesktopPreferences,
      currentPowerSaveState,
      petModeState,
      setPetWindowMode,
      openLoginItemsSettings: async () => {
        if (process.platform !== 'darwin') return false
        try {
          await shell.openExternal(MACOS_LOGIN_ITEMS_SETTINGS_URL)
          return true
        } catch {
          return false
        }
      },
    }),

    appUpdate: createAppUpdateIpc({
      getState: appUpdateRuntime.getState,
      setEnabled: appUpdateRuntime.setEnabled,
      checkNow: appUpdateRuntime.checkNow,
      openRelease: appUpdateRuntime.openRelease,
    }),

    progression: createProgressionIpc({
      isProgressionPetId,
      setActiveProgressionPet,
      getProgressionStore: () => mainState.progressionStore,
      getAchievementStore: () => mainState.achievementStore,
    }),

    growthMaintenance: createGrowthMaintenanceIpc({
      resetGrowth: growth.resetGrowth,
      runDbMaintenance: dbMaintenance.run,
    }),

    permission: createPermissionIpc({
      getPermissionBroker: () => mainState.permissionBroker,
      listAudit: limit => listPermissionAuditEntries(limit),
      clearAudit: () => clearPermissionAuditLog(),
    }),

    adapters: createAdapterIpc({
      getAgentAdapterRegistry: () => mainState.agentAdapterRegistry,
    }),

    quota: createQuotaIpc({
      getQuotaUsage,
      getHistoryStore: () => mainState.historyStore,
      broadcastHistoryUpdated,
      getWindows: () => [mainState.petWindow, mainState.panelWindow],
      logError: (message, error) => console.error(message, error),
    }),

    history: createHistoryIpc({
      getPanelWindow: () => mainState.panelWindow,
      getHistoryStore: () => mainState.historyStore,
      refreshLocalUsage,
      currentHistorySummary,
      broadcastHistoryUpdated,
      onHistoryCleared: () => pruneCorruptCopies(appUserDataPaths().history, 0),
      documentsPath: () => app.getPath('documents'),
      joinPath: join,
      showSaveDialog: (window, options) => nativeDialogs.showSaveDialog(window, options),
      writeJsonAtomic,
      writeTextFile: (filePath, text) => fs.writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o600 }),
      revealPath: filePath => shell.showItemInFolder(filePath),
      growthExport: petId => ({
        progression: mainState.progressionStore?.getSnapshot(petId) ?? null,
        achievements: (mainState.achievementStore?.getSnapshot(petId, mainState.progressionStore?.getSnapshot(petId))
          .achievements ?? []).filter(item => item.unlocked).map(item => ({ id: item.id, unlockedAt: item.unlockedAt ?? null })),
      }),
      activePetId: () => mainState.progressionStore?.getActivePetId() ?? null,
    }),

    integrations: createIntegrationIpc({
      sendIntegrationTestEvent,
      waitForIntegrationTestReceipt,
      installIntegration,
      uninstallIntegration,
      isIntegrationTarget,
      agentConfigReady: agentConfigEnvReady,
    }),

    projectPets: createProjectPetsIpc({
      getPanelWindow: () => mainState.panelWindow,
      getPetWindow: () => mainState.petWindow,
      getStore: () => mainState.projectRoutingStore,
      availablePetIds,
      isDialogOpen: () => nativeDialogs.isOpen(),
      showOpenDialog: (window, options) => nativeDialogs.showOpenDialog(window, options),
      chooseProjectPetTitle: () => t('chooseProjectPet'),
      chooseProjectPetHelp: () => t('chooseProjectPetHelp'),
      logError: (message, error) => console.error(message, error),
    }),

    onboarding: createOnboardingIpc({
      getStore: () => onboardingStore,
    }),

    projectMcp: createProjectMcpIpc({
      getPanelWindow: () => mainState.panelWindow,
      getPetWindow: () => mainState.petWindow,
      isDialogOpen: () => nativeDialogs.isOpen(),
      showOpenDialog: (window, options) => nativeDialogs.showOpenDialog(window, options),
      ensurePresentationMcpScript,
      installOptions: (write) => ({ nodeExecutable: write ? requireNodeBin() : resolveNodeBin(), bridgePath: presentationMcpScriptPath() }),
      getRegistry: () => mainState.projectMcpRegistry,
      getLocale: () => currentDesktopPreferences().locale,
      installProjectMcp,
      planProjectMcp,
      removeProjectMcp,
    }),

    pets: createPetsIpc({
      fs: fs.promises,
      path,
      builtinPetsPath: getPetsJsonPath,
      customPetsPath: hookScriptDeployPath,
      parseBehaviorManifest: parsePetBehaviorManifest,
      sanitizePetId,
      safeJoin,
      pluginsEnabled: () => mainState.pluginPreferencesSnapshot?.pluginsEnabled === true,
      pluginContexts: () => mainState.pluginRuntimeContexts,
      enabledPluginRoot,
      createPluginSkinPetId,
      readRegularFileWithin,
      rasterContentType,
      pluginSkinImageMaxBytes: PLUGIN_ARCHIVE_SKIN_IMAGE_MAX_BYTES,
      locale: () => locale.value,
      pluginVersion: pluginId => mainState.pluginRegistry?.list().find(entry => entry.id === pluginId)?.currentVersion ?? '',
    }),

    petAssets: createPetAssetIpc({
      getPanelWindow: () => mainState.panelWindow,
      getPetWindow: () => mainState.petWindow,
      showOpenDialog: (window, options) => nativeDialogs.showOpenDialog(window, options),
      customPetsRoot: hookScriptDeployPath,
      safeJoin,
      sanitizePetId,
      ensureDir: directory => ensureDirectoryWithin(hookScriptDeployPath(), directory),
      writeFileEnsured: (filePath, contents) => writeFileWithin(hookScriptDeployPath(), filePath, contents),
      parsePetBehaviorManifest,
      isSupportedRasterImage,
      petImport: mainState.petImport!,
      fs: fs.promises,
      path,
      customPetDescription: () => t('customPet'),
      maxPetZipBytes: MAX_PET_ZIP_BYTES,
      maxPetZipEntries: MAX_PET_ZIP_ENTRIES,
      maxPetUncompressedBytes: MAX_PET_UNCOMPRESSED_BYTES,
      maxPetJsonBytes: MAX_PET_JSON_BYTES,
      maxPetImageBytes: MAX_PET_IMAGE_BYTES,
    }),
  }
}
