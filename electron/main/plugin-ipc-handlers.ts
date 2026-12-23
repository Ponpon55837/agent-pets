import * as fs from 'node:fs'
import { readUserPanelThemeImportFile, writeUserPanelThemeExportFile } from '../panel-theme-user-store.ts'
import { deleteUserImage, prepareUserImage, readUserImageSource, storeUserImage } from '../panel-theme-images.ts'
import { emptyPanelThemeState } from '#shared/panel-theme/panel-themes.ts'
import { PLUGIN_ARCHIVE_SKIN_MAX_BYTES } from '../plugin-registry.ts'
import { DEFAULT_PLUGIN_ISSUE_REPORT_URL } from '../plugin-report.ts'
import { catalogFingerprintMatches, isPluginCatalogUrl, selectLatestCompatiblePluginVersion } from '../plugin-catalog.ts'
import { buildPluginCatalogPanelItems } from '../plugin-catalog-updates.ts'
import { validatePluginPanelViewBounds } from '../plugin-panel-window.ts'
import { isPluginPanelInstallConfirmation, isPluginPanelPluginId, isPluginPanelPreferencePatch } from '../plugin-panel-validation.ts'
import { isPluginSkinPetId } from '#shared/utils/pet-id.ts'
import { app, shell } from 'electron'
import { locale, t } from '../i18n.ts'
import { mainState } from './state.ts'
import { appUserDataPaths } from './app-user-data.ts'
import { pluginPanelSnapshot, openPluginPanelViewForPlugin, enabledPluginRoot, showPanelWindow, finiteNumber, readPluginPanelRect, pluginPanelError, syncPluginHost, createMainPluginCatalogGateway, enabledPluginSkinRecords, broadcastPluginFeedUnreadCount, isPluginLinkHostAllowed, nativeDialogs } from './runtime.ts'
import { createPluginFeedIpc } from '../ipc/plugin-feed.ts'
import { createPluginPanelUiIpc } from '../ipc/plugin-panel-ui.ts'
import { createPluginSettingsIpc } from '../ipc/plugin-settings.ts'
import { createPluginPreferencesIpc } from '../ipc/plugin-preferences.ts'
import { createPluginCatalogIpc } from '../ipc/plugin-catalog.ts'
import { createPluginInstallIpc } from '../ipc/plugin-install.ts'
import { createPanelThemeIpc } from '../ipc/panel-theme.ts'
import { createUserPanelThemeIpc } from '../ipc/panel-theme-user.ts'
import type { IpcHandlers } from '../ipc/register.ts'

type PluginGroups = 'pluginFeed' | 'pluginPanelView' | 'pluginSettings' | 'pluginPreferences' | 'pluginCatalog' | 'pluginInstall' | 'panelTheme' | 'userPanelTheme'

export function createPluginIpcHandlers(): Pick<IpcHandlers, PluginGroups> {
  return {
    pluginFeed: createPluginFeedIpc({
      getPluginFeedController: () => mainState.pluginFeedController,
      getPluginBadgeController: () => mainState.pluginBadgeController,
      getPluginEventSourceController: () => mainState.pluginEventSourceController,
      isPluginPanelPluginId,
      isPluginSkinPetId,
      getPendingSkinFallbacks: () => mainState.pendingPluginSkinFallbacks,
      getEnabledPluginSkinIds: () => new Set(enabledPluginSkinRecords().keys()),
      fallbackCopy: info => ({
        title: t('pluginSkinFallbackTitle'),
        body: t('pluginSkinFallbackBody', {
          plugin: info.pluginName[locale.value],
          skin: info.skinName[locale.value],
        }),
      }),
      addSystemNotification: (pluginId, pluginName, title, body) => (
        mainState.pluginFeedController?.addSystemNotification(pluginId, pluginName, title, body) ?? false
      ),
      broadcastUnreadCount: () => broadcastPluginFeedUnreadCount(),
      hasPluginContext: pluginId => mainState.pluginRuntimeContexts.has(pluginId),
      isPluginLinkHostAllowed,
      openExternal: url => shell.openExternal(url),
    }),

    pluginPanelView: createPluginPanelUiIpc({
      isPluginPanelPluginId,
      getPluginPanelSnapshot: pluginPanelSnapshot,
      invokePluginCommand: (pluginId, commandId) => mainState.pluginCommandController?.invoke(pluginId, commandId),
      openSequence: {
        get value() { return mainState.pluginPanelViewOpenSequence },
        set value(value: number) { mainState.pluginPanelViewOpenSequence = value },
      },
      openPluginPanelView: openPluginPanelViewForPlugin,
      getPluginPanelContext: pluginId => mainState.pluginRuntimeContexts.get(pluginId) ?? null,
      enabledPluginRoot,
      showPanelWindow: (view, pluginViewPluginId) => showPanelWindow(view, pluginViewPluginId),
      getPanelWindow: () => mainState.panelWindow,
      getPluginPanelViewController: () => mainState.pluginPanelViewController,
      finiteNumber,
      readPluginPanelRect,
      validateBounds: validatePluginPanelViewBounds,
    }),

    pluginSettings: createPluginSettingsIpc({
      isPluginPanelPluginId,
      getPluginContext: pluginId => mainState.pluginRuntimeContexts.get(pluginId) ?? null,
      getSettingsStore: () => mainState.pluginSettingsStore,
      getSecretsStore: () => mainState.pluginSecretsStore,
      getSecretConsentStore: () => mainState.pluginSecretConsentStore,
      notifySettingsChanged: (pluginId, values) => mainState.pluginHostWindow?.notifySettingsChanged(pluginId, values),
      pluginPanelError,
    }),

    pluginPreferences: createPluginPreferencesIpc({
      isPluginPanelPluginId,
      isPluginPanelPreferencePatch,
      getPreferencesStore: () => mainState.pluginPreferences,
      getRegistry: () => mainState.pluginRegistry,
      enabledPluginContext: pluginId => mainState.pluginRuntimeContexts.get(pluginId)?.enabled === true,
      enabledPluginCount: () => [...mainState.pluginRuntimeContexts.values()].filter(context => context.enabled).length,
      maxEnabledPlugins: () => mainState.pluginPreferencesSnapshot?.resources.maxEnabledPlugins ?? 0,
      pluginEnableOrder: mainState.pluginEnableOrder,
      nextPluginEnableOrder: {
        get value() { return mainState.nextPluginEnableOrder },
        set value(value: number) { mainState.nextPluginEnableOrder = value },
      },
      onCatalogPreferencesChanged: (previous, next) => {
        if (!next.onlineCatalogEnabled || next.catalogUrl !== previous.catalogUrl) mainState.pluginCatalogCache = null
      },
      checkCatalogIfDue: () => {
        if (mainState.pluginCatalogAutoCheckSchedule) void mainState.pluginCatalogAutoCheckSchedule.checkIfDue()
      },
      syncPluginHost,
      pluginPanelError,
    }),

    pluginCatalog: createPluginCatalogIpc({
      getRegistry: () => mainState.pluginRegistry,
      getPreferencesStore: () => mainState.pluginPreferences,
      getCatalogCache: () => mainState.pluginCatalogCache,
      setCatalogCache: value => { mainState.pluginCatalogCache = value },
      createCatalogGateway: createMainPluginCatalogGateway,
      buildCatalogItems: (document, installed) => buildPluginCatalogPanelItems(document, installed, app.getVersion()),
      isPluginCatalogUrl,
      selectLatestVersion: (plugin, apiVersion) => selectLatestCompatiblePluginVersion(plugin, apiVersion, app.getVersion()),
      catalogFingerprintMatches,
      pendingPlanIds: mainState.pendingPluginPlanIds,
      pendingDeveloperFolders: mainState.pendingDeveloperFolders,
      issueReportBaseUrl: () => {
        const e2e = (globalThis as typeof globalThis & { __agentPetsE2E?: { pluginIssueReportBaseUrl?: string } }).__agentPetsE2E
        return typeof e2e?.pluginIssueReportBaseUrl === 'string' ? e2e.pluginIssueReportBaseUrl : DEFAULT_PLUGIN_ISSUE_REPORT_URL
      },
      openExternal: url => shell.openExternal(url),
    }),

    pluginInstall: createPluginInstallIpc({
      getRegistry: () => mainState.pluginRegistry,
      getPreferencesStore: () => mainState.pluginPreferences,
      getPanelWindow: () => mainState.panelWindow,
      isDialogOpen: () => nativeDialogs.isOpen(),
      showOpenDialog: (window, options) => nativeDialogs.showOpenDialog(window, options),
      translate: key => t(key),
      fs: fs.promises,
      maxArchiveBytes: PLUGIN_ARCHIVE_SKIN_MAX_BYTES,
      pendingPlanIds: mainState.pendingPluginPlanIds,
      pendingDeveloperFolders: mainState.pendingDeveloperFolders,
      developerSourceFolders: mainState.developerSourceFolders,
      getDeveloperModeWatcher: () => mainState.pluginDeveloperModeWatcher,
      getSecretsStore: () => mainState.pluginSecretsStore,
      getPluginBroker: () => mainState.pluginBroker,
      getPluginHostGrantController: () => mainState.pluginHostGrantController,
      getPluginLocalPortsController: () => mainState.pluginLocalPortsController,
      getPluginFeedController: () => mainState.pluginFeedController,
      isInstallConfirmation: isPluginPanelInstallConfirmation,
      isPluginPanelPluginId,
      pluginPanelError,
      syncPluginHost,
      pluginPanelSnapshot,
      onPluginRemoved: pluginId => mainState.panelThemeRuntime?.removePlugin(pluginId),
    }),

    panelTheme: createPanelThemeIpc({
      setPanelAppearance: appearance => mainState.panelThemeRuntime?.setPanelAppearance(appearance),
      getPetStatus: () => mainState.panelThemeRuntime?.getPetStatus() ?? { light: null, dark: null },
      getStore: () => mainState.panelThemeRuntime?.store ?? null,
      getSources: () => mainState.panelThemeRuntime?.getSources() ?? [],
      getState: () => mainState.panelThemeRuntime?.getState() ?? emptyPanelThemeState(),
      publish: () => mainState.panelThemeRuntime?.publish(),
      getPanelWindow: () => mainState.panelWindow,
      isDialogOpen: () => nativeDialogs.isOpen(),
      showOpenDialog: (window, options) => nativeDialogs.showOpenDialog(window, options),
      translate: key => t(key),
      readUserImage: readUserImageSource,
      prepareUserImage,
      storeUserImage: (pluginId, prepared) => storeUserImage(appUserDataPaths().root, pluginId, prepared),
      deleteUserImage: (pluginId, file) => deleteUserImage(appUserDataPaths().root, pluginId, file),
      pluginPanelError,
      now: Date.now,
    }),

    userPanelTheme: createUserPanelThemeIpc({
      getRuntime: () => mainState.panelThemeRuntime,
      getPanelWindow: () => mainState.panelWindow,
      isDialogOpen: () => nativeDialogs.isOpen(),
      showOpenDialog: (window, options) => nativeDialogs.showOpenDialog(window, options),
      showSaveDialog: (window, options) => nativeDialogs.showSaveDialog(window, options),
      translate: key => t(key),
      readImportFile: readUserPanelThemeImportFile,
      writeExportFile: writeUserPanelThemeExportFile,
    }),
  }
}
