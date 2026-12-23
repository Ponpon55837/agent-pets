import type { PluginProtocolRequestLike } from '../plugin-protocol.ts'
import type { PluginNoEgressProxy, PLUGIN_WEBRTC_IP_HANDLING_POLICY } from '../plugin-session-egress.ts'
import type { PluginPanelViewClosedEvent } from '#shared/types/plugin.ts'
import type { PluginThemeSnapshot } from '#shared/types/plugin-theme.ts'
import type { PluginUiMessageGuard } from '../plugin-ui-messages.ts'

export interface PluginPanelViewDescriptor {
  pluginId: string
  entry: string
  /** `pluginStorageDirectoryName(manifest)`：面板分割區與儲存目錄同一個鍵，能列出連接埠的版本與能連網的版本不共用瀏覽器儲存。 */
  storageDirectory: string
  revision: string
  openToken: number
  bounds: { x: number; y: number; width: number; height: number }
}

export interface PluginPanelViewWebPreferences {
  preload: string
  sandbox: true
  contextIsolation: true
  nodeIntegration: false
  webviewTag: false
  webSecurity: true
  partition: string
  devTools: false
}

export interface PluginPanelViewCancelableEvent {
  preventDefault: () => void
}

export interface PluginPanelViewSession {
  protocol: {
    handle: (scheme: string, handler: (request: PluginProtocolRequestLike) => Response | Promise<Response>) => void | Promise<void>
  }
  webRequest: {
    onBeforeRequest: (
      filter: { urls: string[] },
      listener: (details: { url: string; method?: string }, callback: (decision: { cancel: boolean }) => void) => void,
    ) => void
  }
  setPermissionRequestHandler: (handler: (contents: unknown, permission: string, callback: (allowed: boolean) => void) => void) => void
  setPermissionCheckHandler: (handler: (...args: unknown[]) => boolean) => void
  setProxy: (config: PluginNoEgressProxy) => Promise<void>
  on: (event: 'will-download', listener: (event: PluginPanelViewCancelableEvent) => void) => void
}

export interface PluginPanelViewWebContents {
  setWebRTCIPHandlingPolicy: (policy: typeof PLUGIN_WEBRTC_IP_HANDLING_POLICY) => void
  setWindowOpenHandler: (handler: () => { action: 'deny' }) => void
  on: (event: string, listener: (event?: PluginPanelViewCancelableEvent) => void) => void
  loadURL: (url: string) => Promise<void>
  send: (channel: string, ...args: unknown[]) => void
  destroy: () => void
  isDestroyed: () => boolean
}

export interface PluginPanelNativeView {
  webContents: PluginPanelViewWebContents
  setBounds: (bounds: { x: number; y: number; width: number; height: number }) => void
  setVisible: (visible: boolean) => void
}

export interface PluginPanelViewParent {
  isDestroyed: () => boolean
  isVisible: () => boolean
  addChildView: (view: PluginPanelNativeView) => void
  removeChildView: (view: PluginPanelNativeView) => void
}

export interface PluginPanelViewControllerOptions {
  preloadPath: string
  tokensCss: string
  getParentWindow: () => PluginPanelViewParent | null
  createSession: (partition: string) => PluginPanelViewSession
  createView: (options: { webPreferences: PluginPanelViewWebPreferences }) => PluginPanelNativeView
  createToken: (pluginId: string) => string
  revokeToken: (pluginId: string, token: string) => void
  pluginRootForToken: (token: string) => string | null
  messageGuard: PluginUiMessageGuard
  onApiRequest: (pluginId: string, request: { id: string; method: string; args: unknown[] }) => unknown | Promise<unknown>
  getThemeSnapshot?: () => PluginThemeSnapshot | null
  onClosed?: (event: PluginPanelViewClosedEvent) => void
  onBlockedRequest?: (url: string) => void
  ackTimeoutMs?: number
  loadTimeoutMs?: number
}
