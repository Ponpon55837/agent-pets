import { createPluginCatalogGateway, isPluginCatalogUrl, PLUGIN_CATALOG_ALLOWED_HOSTS, PLUGIN_CATALOG_MAX_PACKAGE_BYTES } from '../plugin-catalog.ts'
import { buildPluginCatalogPanelItems, PluginCatalogAutoCheckSchedule } from '../plugin-catalog-updates.ts'
import { isRecord } from '#shared/utils/value-guards.ts'
import type { PluginCatalogDocument } from '#shared/types/plugin-catalog.ts'
import type { PluginPreferencesStore } from '../plugin-preferences.ts'
import type { TranslationKey, TranslationParams } from '#shared/i18n.ts'
import type { PluginSuite } from './plugin-suite.ts'

export interface PluginCatalogCache {
  url: string
  document: PluginCatalogDocument
}

export interface PluginCatalogServiceDeps {
  plugins(): Pick<PluginSuite, 'network' | 'registry' | 'preferences' | 'feed'> | null
  appVersion(): string
  translate(key: TranslationKey, params?: TranslationParams): string
}

export interface PluginCatalogService {
  gateway(): ReturnType<typeof createPluginCatalogGateway>
  checkUpdates(): Promise<number>
  /** 排程尚未建立時不做事。 */
  checkIfDue(): void
  initializeAutoCheck(): void
  cached(): PluginCatalogCache | null
  setCached(value: PluginCatalogCache | null): void
  dispose(): void
}

export function decodeCatalogBase64(value: unknown): Uint8Array {
  if (typeof value !== 'string' || value.length === 0 || value.length > 36_000_000
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('Invalid catalog base64')
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64') !== value) throw new Error('Invalid catalog base64')
  return bytes
}

function isAutoCheckEnabled(preferences: ReturnType<PluginPreferencesStore['get']>): boolean {
  return preferences.onlineCatalogEnabled && preferences.dailyUpdateCheck && isPluginCatalogUrl(preferences.catalogUrl)
}

export function createPluginCatalogService(deps: PluginCatalogServiceDeps): PluginCatalogService {
  let schedule: PluginCatalogAutoCheckSchedule | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let cache: PluginCatalogCache | null = null

  function gateway() {
    return createPluginCatalogGateway({
      fetchRegistry: async (url, maxBytes) => {
        const e2eMode = Object.prototype.hasOwnProperty.call(globalThis, '__agentPetsE2E')
        const e2e = (globalThis as typeof globalThis & { __agentPetsE2E?: unknown }).__agentPetsE2E
        if (e2eMode) {
          if (!isRecord(e2e)) throw new Error('Catalog fixture unavailable')
          const fixture = e2e.catalogFixture
          if (!isRecord(fixture) || fixture.registry === undefined) throw new Error('Catalog fixture unavailable')
          return fixture.registry
        }
        const network = deps.plugins()?.network
        if (!network) throw new Error('Plugin network unavailable')
        const result = await network.fetch('agent-pets-catalog', url, undefined,
          PLUGIN_CATALOG_ALLOWED_HOSTS, { maxResponseBytes: maxBytes, timeoutMs: 15_000, requestsPerMinute: 10 })
        if (!result.ok) throw Object.assign(new Error('Catalog unavailable'), { code: result.error })
        if (result.value.status === 404) throw Object.assign(new Error('Catalog not found'), { code: 'catalog_not_found' })
        if (result.value.status < 200 || result.value.status >= 300) throw new Error('Catalog unavailable')
        return result.value.isBase64Encoded
          ? Buffer.from(decodeCatalogBase64(result.value.body)).toString('utf8')
          : result.value.body
      },
      downloadArchive: async (url, maxBytes) => {
        const e2eMode = Object.prototype.hasOwnProperty.call(globalThis, '__agentPetsE2E')
        const e2e = (globalThis as typeof globalThis & { __agentPetsE2E?: unknown }).__agentPetsE2E
        if (e2eMode) {
          if (!isRecord(e2e)) throw new Error('Catalog fixture unavailable')
          const fixture = e2e.catalogFixture
          const downloads = isRecord(fixture) && isRecord(fixture.downloads) ? fixture.downloads : null
          if (!downloads || !Object.prototype.hasOwnProperty.call(downloads, url)) throw new Error('Catalog fixture download unavailable')
          return decodeCatalogBase64(downloads[url])
        }
        const network = deps.plugins()?.network
        if (!network) throw new Error('Plugin network unavailable')
        const result = await network.fetch('agent-pets-catalog', url, undefined,
          PLUGIN_CATALOG_ALLOWED_HOSTS, { maxResponseBytes: Math.min(maxBytes, PLUGIN_CATALOG_MAX_PACKAGE_BYTES), timeoutMs: 15_000, requestsPerMinute: 10 })
        if (!result.ok) throw Object.assign(new Error('Package unavailable'), { code: result.error })
        if (result.value.status < 200 || result.value.status >= 300) throw new Error('Package unavailable')
        return result.value.isBase64Encoded
          ? decodeCatalogBase64(result.value.body)
          : Buffer.from(result.value.body, 'utf8')
      },
    })
  }

  async function checkUpdates(): Promise<number> {
    const plugins = deps.plugins()
    if (!plugins) throw new Error('Plugin catalog services unavailable')
    const preferences = plugins.preferences.get()
    if (!isAutoCheckEnabled(preferences)) throw new Error('Plugin catalog auto-check disabled')
    const result = await gateway().load(preferences.catalogUrl)
    if (!result.ok) throw new Error('Plugin catalog check failed')
    const items = buildPluginCatalogPanelItems(result.value, plugins.registry.list(), deps.appVersion())
    return items.filter(item => item.updateAvailable).length
  }

  function initializeAutoCheck(): void {
    if (!deps.plugins() || schedule) return
    const created = new PluginCatalogAutoCheckSchedule({
      isEnabled: () => {
        try {
          const preferences = deps.plugins()?.preferences.get()
          return preferences !== undefined && isAutoCheckEnabled(preferences)
        } catch { return false }
      },
      getLastCheckedDay: () => deps.plugins()?.preferences.getLastCatalogAutoCheckDay() ?? null,
      setLastCheckedDay: day => {
        const plugins = deps.plugins()
        if (!plugins) throw new Error('Plugin preferences unavailable')
        plugins.preferences.setLastCatalogAutoCheckDay(day)
      },
      check: checkUpdates,
      notify: updateCount => {
        deps.plugins()?.feed.addSystemNotification(
          'agent-pets-catalog',
          { 'zh-TW': 'Agent Pets', 'en-US': 'Agent Pets' },
          deps.translate('pluginCatalogAutoCheckTitle'),
          updateCount > 0
            ? deps.translate('pluginCatalogAutoCheckFound', { count: String(updateCount) })
            : deps.translate('pluginCatalogAutoCheckNone'),
        )
      },
    })
    schedule = created
    void created.checkIfDue()
    timer = setInterval(() => { void created.checkIfDue() }, 60 * 60 * 1_000)
    timer.unref?.()
  }

  return {
    gateway,
    checkUpdates,
    checkIfDue: () => { void schedule?.checkIfDue() },
    initializeAutoCheck,
    cached: () => cache,
    setCached: value => { cache = value },
    dispose: () => {
      if (timer) clearInterval(timer)
      timer = null
    },
  }
}
