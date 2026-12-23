import * as fs from 'fs'
import * as path from 'path'
import { app, shell, Menu } from 'electron'
import { getQuotaUsage } from '../quota.ts'
import { writeJsonAtomic } from '../storage/json-file.ts'
import { installProjectMcp, planProjectMcp, removeProjectMcp } from '../project-mcp-setup.ts'
import { PLUGIN_ARCHIVE_SKIN_IMAGE_MAX_BYTES } from '../plugin-registry.ts'
import { locale, t } from '../i18n.ts'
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
import { appUserDataPaths } from './app-user-data.ts'
import { relaunchApp } from '../relaunch.ts'
import { logMain } from '../diagnostics/main-log.ts'
import { isValidPetId, createPluginSkinPetId, DEFAULT_PET_ID } from '#shared/utils/pet-id.ts'
import { MAX_PET_IMAGE_BYTES, MAX_PET_JSON_BYTES, MAX_PET_UNCOMPRESSED_BYTES, MAX_PET_ZIP_BYTES, MAX_PET_ZIP_ENTRIES } from '../pet-file-limits.ts'
import { sanitizePetId } from '../pet-id.ts'
import { readRegularFileWithin, safeJoin } from '../regular-file.ts'
import type { MainServices } from './services.ts'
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
export function createIpcHandlers(services: MainServices, options: { exit(code: number): void }): IpcHandlers {
  const { windows, dialogs, preferences, placement, presence, geometry, permission, plugins, growth, history, petCatalog, desktopShell } = services
  const onboardingStore = new OnboardingStore(appUserDataPaths().onboarding)
  const activePetId = () => growth.progression()?.getActivePetId() ?? null
  return {
    ...createPluginIpcHandlers(services),
    sessionJump: createSessionJumpIpc({
      runSessionJump: (action, key) => services.sessionJump.run(action, key),
    }),

    reliability: createReliabilityIpc({
      reportRendererError: report => {
        services.countRendererError()
        logMain('error', `renderer:${report.window}`, `${report.kind}: ${report.message}`, report.stack)
      },
      reloadRenderers: windows.reloadRenderers,
      getServerHealth: services.servers.snapshot,
      getSessionSnapshot: services.events.sessions,
      exportDiagnostics: services.diagnostics.exportReport,
      retryServer: services.servers.retry,
    }),

    petMotion: createPetMotionIpc(services.motion),

    petContextMenu: createPetContextMenuIpc({
      getPetWindow: windows.pet,
      actions: {
        isDndEnabled: () => preferences.current().dndEnabled,
        setDnd: enabled => { preferences.update({ dndEnabled: enabled }) },
        getPetMode: placement.mode,
        toggleMiniMode: placement.toggleMini,
        openPanel: () => presence.showPanel('restore'),
        openSettings: () => presence.showPanel('settings'),
        hidePet: presence.hidePet,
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
      getPetWindow: windows.pet,
      getDesktopPreferences: preferences.current,
      setPanelBlurLock: presence.setBlurLock,
      requestPanelMinimum: geometry.requestPanelMinimum,
      resetPanelSize: geometry.resetPanelSize,
      resizePet: services.motion.resize,
      setPetContentHeight: geometry.setPetContentHeight,
      hidePetWindow: presence.hidePet,
      togglePanel: presence.togglePanel,
      hidePanel: presence.hidePanel,
      quit: () => app.quit(),
      relaunch: () => relaunchApp(app),
      exit: options.exit,
      publishPresentationStatus: status => {
        services.presentation.setStatus(status)
        plugins.suite()?.agentStatus.update(status)
      },
    }),

    desktop: createDesktopIpc({
      initializeLegacySound: preferences.initializeLegacySound,
      rebuildTray: desktopShell.rebuildTray,
      broadcastDesktopPreferences: services.broadcasts.preferences,
      updateDesktopPreferences: preferences.update,
      currentPowerSaveState: services.isOnBatteryPower,
      petModeState: placement.modeState,
      setPetWindowMode: placement.setMode,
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

    appUpdate: createAppUpdateIpc(services.appUpdate),

    progression: createProgressionIpc({
      isProgressionPetId: (value): value is string => isValidPetId(value, 128),
      setActiveProgressionPet: growth.setActivePet,
      getProgressionStore: growth.progression,
      getAchievementStore: growth.achievements,
    }),

    growthMaintenance: createGrowthMaintenanceIpc({
      resetGrowth: growth.resetGrowth,
      runDbMaintenance: services.dbMaintenance.run,
    }),

    permission: createPermissionIpc({
      getPermissionBroker: permission.broker,
      listAudit: permission.listAudit,
      clearAudit: permission.clearAudit,
    }),

    adapters: createAdapterIpc({
      getAgentAdapterRegistry: () => services.adapters,
    }),

    quota: createQuotaIpc({
      getQuotaUsage,
      getHistoryStore: history.store,
      broadcastHistoryUpdated: services.historyBroadcast.updated,
      getWindows: windows.all,
      logError: (message, error) => console.error(message, error),
    }),

    history: createHistoryIpc({
      getPanelWindow: windows.panel,
      getHistoryStore: history.store,
      refreshLocalUsage: history.refreshLocalUsage,
      currentHistorySummary: (projectId, rangeDays) => history.summary(activePetId() ?? DEFAULT_PET_ID, projectId, rangeDays),
      broadcastHistoryUpdated: services.historyBroadcast.updated,
      onHistoryCleared: () => pruneCorruptCopies(appUserDataPaths().history, 0),
      documentsPath: () => app.getPath('documents'),
      joinPath: path.join,
      showSaveDialog: dialogs.showSaveDialog,
      writeJsonAtomic,
      writeTextFile: (filePath, text) => fs.writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o600 }),
      revealPath: filePath => shell.showItemInFolder(filePath),
      growthExport: petId => {
        const progression = growth.progression()?.getSnapshot(petId)
        const achievements = growth.achievements()?.getSnapshot(petId, progression).achievements ?? []
        return {
          progression: progression ?? null,
          achievements: achievements.filter(item => item.unlocked).map(item => ({ id: item.id, unlockedAt: item.unlockedAt ?? null })),
        }
      },
      activePetId,
    }),

    integrations: createIntegrationIpc({
      sendIntegrationTestEvent: services.events.sendTestEvent,
      waitForIntegrationTestReceipt: services.events.waitForTestReceipt,
      installIntegration,
      uninstallIntegration,
      isIntegrationTarget,
      agentConfigReady: agentConfigEnvReady,
    }),

    projectPets: createProjectPetsIpc({
      getPanelWindow: windows.panel,
      getPetWindow: windows.pet,
      getStore: services.projectRouting.store,
      availablePetIds: petCatalog.availableIds,
      isDialogOpen: dialogs.isOpen,
      showOpenDialog: dialogs.showOpenDialog,
      chooseProjectPetTitle: () => t('chooseProjectPet'),
      chooseProjectPetHelp: () => t('chooseProjectPetHelp'),
      logError: (message, error) => console.error(message, error),
    }),

    onboarding: createOnboardingIpc({
      getStore: () => onboardingStore,
    }),

    projectMcp: createProjectMcpIpc({
      getPanelWindow: windows.panel,
      getPetWindow: windows.pet,
      isDialogOpen: dialogs.isOpen,
      showOpenDialog: dialogs.showOpenDialog,
      ensurePresentationMcpScript,
      installOptions: (write) => ({ nodeExecutable: write ? requireNodeBin() : resolveNodeBin(), bridgePath: presentationMcpScriptPath() }),
      getRegistry: () => services.projectMcpRegistry,
      getLocale: () => preferences.current().locale,
      installProjectMcp,
      planProjectMcp,
      removeProjectMcp,
    }),

    pets: createPetsIpc({
      fs: fs.promises,
      path,
      builtinPetsPath: () => petCatalog.builtinPetsFile,
      customPetsPath: hookScriptDeployPath,
      parseBehaviorManifest: parsePetBehaviorManifest,
      sanitizePetId,
      safeJoin,
      pluginsEnabled: () => plugins.contexts.preferences()?.pluginsEnabled === true,
      pluginContexts: plugins.contexts.all,
      enabledPluginRoot: plugins.contexts.root,
      createPluginSkinPetId,
      readRegularFileWithin,
      rasterContentType,
      pluginSkinImageMaxBytes: PLUGIN_ARCHIVE_SKIN_IMAGE_MAX_BYTES,
      locale: () => locale.value,
      pluginVersion: plugins.contexts.version,
    }),

    petAssets: createPetAssetIpc({
      getPanelWindow: windows.panel,
      getPetWindow: windows.pet,
      showOpenDialog: dialogs.showOpenDialog,
      customPetsRoot: hookScriptDeployPath,
      safeJoin,
      sanitizePetId,
      ensureDir: directory => ensureDirectoryWithin(hookScriptDeployPath(), directory),
      writeFileEnsured: (filePath, contents) => writeFileWithin(hookScriptDeployPath(), filePath, contents),
      parsePetBehaviorManifest,
      isSupportedRasterImage,
      petImport: services.petImport,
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
