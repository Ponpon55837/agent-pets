import { computed, ref, type ComputedRef } from 'vue'
import { t } from '#src/i18n.ts'
import type { TranslationKey } from '#shared/i18n.ts'
import { lookupOwn } from '#src/utils/own-lookup.ts'
import type { PluginNotifyInput, PluginToastAction } from '#src/composables/plugin/usePluginNotify.ts'

export function pluginScope(pluginId: string): string {
  return `plugin:${pluginId}`
}

export interface PluginBusyScopes {
  busy: ComputedRef<boolean>
  isBusy(scope: string): boolean
  pluginBusy(pluginId: string): boolean
  setBusy(scope: string, on: boolean): void
}

export function createBusyScopes(): PluginBusyScopes {
  const busyCounts = ref(new Map<string, number>())
  const busy = computed(() => [...busyCounts.value.keys()].some(scope => !scope.startsWith('plugin:')))

  function isBusy(scope: string): boolean {
    return busyCounts.value.has(scope)
  }

  function pluginBusy(pluginId: string): boolean {
    return busyCounts.value.has(pluginScope(pluginId)) || busyCounts.value.has('global')
  }

  function setBusy(scope: string, on: boolean): void {
    const next = new Map(busyCounts.value)
    const count = (next.get(scope) ?? 0) + (on ? 1 : -1)
    if (count > 0) next.set(scope, count)
    else next.delete(scope)
    busyCounts.value = next
  }

  return { busy, isBusy, pluginBusy, setBusy }
}

// 以 lookupOwn 查表，`constructor` 之類的原型名稱不會被當成 key。
export const PLUGIN_ERROR_COPY = {
  disabled: 'pluginPanelUnavailable',
  host_unavailable: 'pluginCommandHostUnavailable',
  not_permitted: 'pluginCommandNotPermitted',
  rate_limited: 'pluginCommandRateLimited',
  panel_unavailable: 'pluginPanelViewUnavailable',
  panel_load_failed: 'pluginPanelViewLoadFailed',
  panel_crashed: 'pluginPanelViewCrashed',
  panel_closed: 'pluginPanelViewClosed',
  preferences_unsafe: 'pluginPreferencesUnsafe',
  plugin_service_unavailable: 'pluginServiceUnavailable',
  archive_too_large: 'pluginArchiveTooLarge',
  signature_invalid: 'pluginSignatureInvalid',
  signature_confirmation_required: 'pluginSignatureConfirmationRequired',
  invalid_archive: 'pluginInvalidArchive',
  invalid_manifest: 'pluginInvalidArchive',
  invalid_panel_theme: 'plugins.errInvalidPanelTheme',
  incompatible: 'pluginIncompatible',
  permission_reconsent_required: 'pluginReconsentRequired',
  filesystem_unsafe: 'pluginFilesystemUnsafe',
  plan_not_found: 'pluginPlanExpired',
  plugin_not_found: 'pluginNotFound',
  report_unavailable: 'pluginReportUnavailable',
  invalid_request: 'plugins.errInvalidRequest',
  secret_unavailable: 'pluginSecretUnavailable',
  secret_not_found: 'pluginSecretNotFound',
  secret_consent_required: 'pluginSecretConsentRequired',
  settings_invalid: 'pluginSettingsInvalid',
  dialog_unavailable: 'plugins.errDialogUnavailable',
  install_failed: 'plugins.errInstallFailed',
  registry_unavailable: 'plugins.errRegistryUnavailable',
  catalog_disabled: 'pluginCatalogDisabledError',
  catalog_url_invalid: 'pluginCatalogUrlInvalid',
  catalog_unavailable: 'pluginCatalogUnavailable',
  catalog_not_found: 'pluginCatalogNotFound',
  catalog_invalid: 'pluginCatalogInvalid',
  download_mismatch: 'pluginCatalogDownloadMismatch',
  signature_mismatch: 'pluginCatalogSignatureMismatch',
  plugin_not_in_catalog: 'pluginCatalogUnavailable',
  host_not_allowed: 'pluginCatalogHostNotAllowed',
} as const satisfies Record<string, TranslationKey>

export interface PluginPanelFeedback {
  notify(input: PluginNotifyInput): number
  localizedError(code: string): string
  /** 只帶錯誤碼與已清理的提示，不帶使用者輸入的值。 */
  setError(code: string, retry?: () => void, diagnostic?: string): void
  setStatus(text: string, action?: PluginToastAction): void
}

export function createPluginPanelFeedback(
  notify: (input: PluginNotifyInput) => number,
  maxEnabledPlugins: () => number,
): PluginPanelFeedback {
  function localizedError(code: string): string {
    if (code === 'too_many_enabled') return t('pluginTooManyEnabled', { limit: String(maxEnabledPlugins()) })
    return t(lookupOwn(PLUGIN_ERROR_COPY, code) ?? 'pluginActionFailed')
  }

  function setError(code: string, retry?: () => void, diagnostic?: string): void {
    notify({
      tone: 'error',
      text: localizedError(code),
      detail: diagnostic ? `${code}: ${diagnostic}` : code,
      action: retry ? { label: t('plugins.retry'), run: retry } : undefined,
    })
  }

  function setStatus(text: string, action?: PluginToastAction): void {
    notify({ tone: 'success', text, action })
  }

  return { notify, localizedError, setError, setStatus }
}
