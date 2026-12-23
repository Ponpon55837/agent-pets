interface PluginMemory {
  clearPlugin(pluginId: string): void
}

export interface PluginMemories {
  hostGrants: PluginMemory
  localPorts: PluginMemory
  externalLinks: PluginMemory
  network: PluginMemory
  commands: PluginMemory
  messageGuard: PluginMemory
  themes: { removePlugin(pluginId: string): void }
}

/** 插件移除後，各控制器不留任何以它的 id 記住的限流、冷卻或佈景；重新安裝等於第一次安裝。 */
export function forgetPlugin(suite: PluginMemories, pluginId: string): void {
  const { hostGrants, localPorts, externalLinks, network, commands, messageGuard, themes } = suite
  for (const memory of [hostGrants, localPorts, externalLinks, network, commands, messageGuard]) memory.clearPlugin(pluginId)
  themes.removePlugin(pluginId)
}
