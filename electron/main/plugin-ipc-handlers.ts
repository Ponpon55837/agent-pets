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
import { appUserDataPaths } from './app-user-data.ts'
import { pluginPanelErrorCode as pluginPanelError } from '../plugin-panel-validation.ts'
import type { MainServices } from './services.ts'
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

export function createPluginIpcHandlers(services: MainServices): Pick<IpcHandlers, PluginGroups> {
  const { windows, dialogs, presence, plugins, pluginCatalog: catalog } = services
  const { contexts } = plugins
  const openSequence = { value: 0 }
  return {
    pluginFeed: createPluginFeedIpc({
      getPluginFeedController: () => plugins.suite()?.feed ?? null,
      getPluginBadgeController: () => plugins.suite()?.badges ?? null,
      getPluginEventSourceController: () => plugins.suite()?.eventSource ?? null,
      isPluginPanelPluginId,
      isPluginSkinPetId,
      getPendingSkinFallbacks: () => contexts.pendingSkinFallbacks,
      getEnabledPluginSkinIds: contexts.skinPetIds,
      fallbackCopy: info => ({
        title: t('pluginSkinFallbackTitle'),
        body: t('pluginSkinFallbackBody', {
          plugin: info.pluginName[locale.value],
          skin: info.skinName[locale.value],
        }),
      }),
      addSystemNotification: (pluginId, pluginName, title, body) => (
        plugins.suite()?.feed.addSystemNotification(pluginId, pluginName, title, body) ?? false
      ),
      broadcastUnreadCount: () => services.broadcasts.plugins.unreadCount(plugins.suite()?.feed.unreadCount() ?? 0),
      hasPluginContext: pluginId => contexts.get(pluginId) !== null,
      isPluginLinkHostAllowed: contexts.isLinkHostAllowed,
      openExternal: url => shell.openExternal(url),
    }),

    pluginPanelView: createPluginPanelUiIpc({
      isPluginPanelPluginId,
      getPluginPanelSnapshot: contexts.panelSnapshot,
      invokePluginCommand: (pluginId, commandId) => plugins.suite()?.commands.invoke(pluginId, commandId),
      openSequence,
      openPluginPanelView: plugins.openPanelView,
      getPluginPanelContext: contexts.get,
      enabledPluginRoot: contexts.root,
      showPanelWindow: presence.showPanel,
      getPanelWindow: windows.panel,
      getPluginPanelViewController: () => plugins.suite()?.panelView ?? null,
      validateBounds: validatePluginPanelViewBounds,
    }),

    pluginSettings: createPluginSettingsIpc({
      isPluginPanelPluginId,
      getPluginContext: contexts.get,
      getSettingsStore: () => plugins.suite()?.settings ?? null,
      getSecretsStore: () => plugins.suite()?.secrets ?? null,
      getSecretConsentStore: () => plugins.suite()?.secretConsent ?? null,
      notifySettingsChanged: (pluginId, values) => plugins.suite()?.host.notifySettingsChanged(pluginId, values),
      pluginPanelError,
    }),

    pluginPreferences: createPluginPreferencesIpc({
      isPluginPanelPluginId,
      isPluginPanelPreferencePatch,
      getPreferencesStore: () => plugins.suite()?.preferences ?? null,
      getRegistry: () => plugins.suite()?.registry ?? null,
      enabledPluginContext: pluginId => contexts.get(pluginId)?.enabled === true,
      enabledPluginCount: () => [...contexts.all().values()].filter(context => context.enabled).length,
      maxEnabledPlugins: () => contexts.preferences()?.resources.maxEnabledPlugins ?? 0,
      pluginEnableOrder: contexts.enableOrder,
      nextPluginEnableOrder: contexts.nextEnableOrder,
      onCatalogPreferencesChanged: (previous, next) => {
        if (!next.onlineCatalogEnabled || next.catalogUrl !== previous.catalogUrl) catalog.setCached(null)
      },
      checkCatalogIfDue: catalog.checkIfDue,
      syncPluginHost: plugins.sync,
      pluginPanelError,
    }),

    pluginCatalog: createPluginCatalogIpc({
      getRegistry: () => plugins.suite()?.registry ?? null,
      getPreferencesStore: () => plugins.suite()?.preferences ?? null,
      getCatalogCache: catalog.cached,
      setCatalogCache: catalog.setCached,
      createCatalogGateway: catalog.gateway,
      buildCatalogItems: (document, installed) => buildPluginCatalogPanelItems(document, installed, app.getVersion()),
      isPluginCatalogUrl,
      selectLatestVersion: (plugin, apiVersion) => selectLatestCompatiblePluginVersion(plugin, apiVersion, app.getVersion()),
      catalogFingerprintMatches,
      pendingPlanIds: plugins.pendingPlanIds,
      pendingDeveloperFolders: plugins.pendingDeveloperFolders,
      issueReportBaseUrl: () => {
        const e2e = (globalThis as typeof globalThis & { __agentPetsE2E?: { pluginIssueReportBaseUrl?: string } }).__agentPetsE2E
        return typeof e2e?.pluginIssueReportBaseUrl === 'string' ? e2e.pluginIssueReportBaseUrl : DEFAULT_PLUGIN_ISSUE_REPORT_URL
      },
      openExternal: url => shell.openExternal(url),
    }),

    pluginInstall: createPluginInstallIpc({
      getRegistry: () => plugins.suite()?.registry ?? null,
      getPreferencesStore: () => plugins.suite()?.preferences ?? null,
      getPanelWindow: windows.panel,
      isDialogOpen: dialogs.isOpen,
      showOpenDialog: dialogs.showOpenDialog,
      translate: key => t(key),
      fs: fs.promises,
      maxArchiveBytes: PLUGIN_ARCHIVE_SKIN_MAX_BYTES,
      pendingPlanIds: plugins.pendingPlanIds,
      pendingDeveloperFolders: plugins.pendingDeveloperFolders,
      developerSourceFolders: plugins.developerSourceFolders,
      getDeveloperModeWatcher: () => plugins.suite()?.developerWatcher ?? null,
      getSecretsStore: () => plugins.suite()?.secrets ?? null,
      getPluginBroker: () => plugins.suite()?.broker ?? null,
      getPluginHostGrantController: () => plugins.suite()?.hostGrants ?? null,
      getPluginLocalPortsController: () => plugins.suite()?.localPorts ?? null,
      getPluginFeedController: () => plugins.suite()?.feed ?? null,
      isInstallConfirmation: isPluginPanelInstallConfirmation,
      isPluginPanelPluginId,
      pluginPanelError,
      syncPluginHost: plugins.sync,
      pluginPanelSnapshot: contexts.panelSnapshot,
      onPluginRemoved: pluginId => plugins.suite()?.themes.removePlugin(pluginId),
    }),

    panelTheme: createPanelThemeIpc({
      setPanelAppearance: appearance => plugins.suite()?.themes.setPanelAppearance(appearance),
      getPetStatus: () => plugins.suite()?.themes.getPetStatus() ?? { light: null, dark: null },
      getStore: () => plugins.suite()?.themes.store ?? null,
      getSources: () => plugins.suite()?.themes.getSources() ?? [],
      getState: () => plugins.suite()?.themes.getState() ?? emptyPanelThemeState(),
      publish: () => plugins.suite()?.themes.publish(),
      getPanelWindow: windows.panel,
      isDialogOpen: dialogs.isOpen,
      showOpenDialog: dialogs.showOpenDialog,
      translate: key => t(key),
      readUserImage: readUserImageSource,
      prepareUserImage,
      storeUserImage: (pluginId, prepared) => storeUserImage(appUserDataPaths().root, pluginId, prepared),
      deleteUserImage: (pluginId, file) => deleteUserImage(appUserDataPaths().root, pluginId, file),
      pluginPanelError,
      now: Date.now,
    }),

    userPanelTheme: createUserPanelThemeIpc({
      getRuntime: () => plugins.suite()?.themes ?? null,
      getPanelWindow: windows.panel,
      isDialogOpen: dialogs.isOpen,
      showOpenDialog: dialogs.showOpenDialog,
      showSaveDialog: dialogs.showSaveDialog,
      translate: key => t(key),
      readImportFile: readUserPanelThemeImportFile,
      writeExportFile: writeUserPanelThemeExportFile,
    }),
  }
}
