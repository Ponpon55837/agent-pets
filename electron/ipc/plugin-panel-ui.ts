import type { BrowserWindow } from 'electron'
import type { PluginPanelResult, PluginPanelSnapshot } from '#shared/types/plugin.ts'
import { pluginPanelViewInsets, type PluginPanelInsets, type PluginPanelRect, type PluginPanelSize } from '../plugin-panel-window.ts'
import type { IpcGroupHandlers } from './register.ts'
import { isRecord, recordOrEmpty } from '#shared/utils/value-guards.ts'

const MAX_VIEWPORT_SIZE = 16_384

type PanelBounds = { x: number; y: number; width: number; height: number }
type PanelWindowPort = Pick<BrowserWindow, 'isDestroyed' | 'isVisible' | 'getContentBounds'>
type PanelViewControllerPort = {
  onPanelWindowHidden(): void
  close(reason: 'closed' | 'renderer_unavailable', openToken?: number): void
  setLayout(openToken: number, insets: PluginPanelInsets, windowSize: PluginPanelSize): boolean
}
type PluginPanelContextPort = {
  pluginsEnabled: boolean
  enabled: boolean
  manifest: { contributes: { panelView?: unknown } }
}

export interface PluginPanelUiIpcDependencies {
  isPluginPanelPluginId(value: unknown): value is string
  getPluginPanelSnapshot(): PluginPanelResult<PluginPanelSnapshot> | Promise<PluginPanelResult<PluginPanelSnapshot>>
  invokePluginCommand(pluginId: unknown, commandId: unknown): PluginPanelResult<{ accepted: true }> | Promise<PluginPanelResult<{ accepted: true }>> | undefined
  openSequence: { value: number }
  openPluginPanelView(pluginId: string, openToken: number, frame: unknown, content: unknown): Promise<PluginPanelResult<{ opened: true; openToken: number }>>
  getPluginPanelContext(pluginId: string): PluginPanelContextPort | null
  enabledPluginRoot(pluginId: string): string | null
  showPanelWindow(view: 'settings', pluginViewPluginId: string): void
  getPanelWindow(): PanelWindowPort | null
  getPluginPanelViewController(): PanelViewControllerPort | null
  finiteNumber(value: unknown): number | null
  readPluginPanelRect(value: unknown): PluginPanelRect | null
  validateBounds(
    frame: PanelBounds,
    content: PanelBounds,
    size: { width: number; height: number },
  ): PluginPanelRect | null
}

export function createPluginPanelUiIpc(deps: PluginPanelUiIpcDependencies): IpcGroupHandlers<'pluginPanelView'> {
  return {
    getPluginPanelSnapshot: () => {
      return deps.getPluginPanelSnapshot()
    },

    invokePluginCommand: (_context, pluginId, commandId) => {
      return deps.invokePluginCommand(pluginId, commandId) ?? { ok: false, error: 'disabled' }
    },

    openPluginPanelView: async (_context, pluginId, payload) => {
      if (!deps.isPluginPanelPluginId(pluginId) || !isRecord(payload)
        || deps.openSequence.value >= Number.MAX_SAFE_INTEGER) return { ok: false, error: 'invalid_request' }
      const openToken = ++deps.openSequence.value
      return deps.openPluginPanelView(pluginId, openToken, payload.frame, payload.content)
    },

    openPluginPanelFromPet: (_context, pluginId) => {
      if (!deps.isPluginPanelPluginId(pluginId)) return false
      const context = deps.getPluginPanelContext(pluginId)
      if (!context?.pluginsEnabled || !context.enabled || !context.manifest.contributes.panelView
        || !deps.enabledPluginRoot(pluginId)) return false
      deps.showPanelWindow('settings', pluginId)
      return true
    },

    setPluginPanelViewBounds: (_context, payload) => {
      const panelWindow = deps.getPanelWindow()
      const controller = deps.getPluginPanelViewController()
      if (!panelWindow || panelWindow.isDestroyed() || !controller) return
      const data = recordOrEmpty(payload)
      const openToken = deps.finiteNumber(data.openToken)
      if (openToken === null || !Number.isSafeInteger(openToken)) return
      if (!panelWindow.isVisible()) {
        controller.onPanelWindowHidden()
        return
      }
      // 以 renderer 量測當下的 viewport 驗證，避免縮放途中尺寸不同步而誤關插件；實際邊界仍由主行程重新計算。
      const viewportData = data.viewport && typeof data.viewport === 'object' ? data.viewport as Record<string, unknown> : {}
      const viewportWidth = deps.finiteNumber(viewportData.width)
      const viewportHeight = deps.finiteNumber(viewportData.height)
      if (viewportWidth === null || viewportHeight === null || viewportWidth < 1 || viewportHeight < 1
        || viewportWidth > MAX_VIEWPORT_SIZE || viewportHeight > MAX_VIEWPORT_SIZE) return
      const viewport = { width: viewportWidth, height: viewportHeight }
      const bounds = deps.validateBounds(
        deps.readPluginPanelRect(data.frame) ?? { x: -1, y: -1, width: 0, height: 0 },
        deps.readPluginPanelRect(data.content) ?? { x: -1, y: -1, width: 0, height: 0 },
        viewport,
      )
      if (!bounds) return
      const contentBounds = panelWindow.getContentBounds()
      controller.setLayout(openToken, pluginPanelViewInsets(bounds, viewport), {
        width: contentBounds.width,
        height: contentBounds.height,
      })
    },

    closePluginPanelView: (_context, openToken) => {
      if (typeof openToken === 'number' && Number.isSafeInteger(openToken)) {
        deps.getPluginPanelViewController()?.close('closed', openToken)
      }
    },
  }
}
