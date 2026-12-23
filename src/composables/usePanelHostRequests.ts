import { onMounted, onUnmounted, ref } from 'vue'
import type { PluginEventSourceStatusView } from '#shared/types/plugin.ts'
import { backend } from '#src/backend.ts'

/** 主程序對面板的要求（開設定、開某插件畫面）與插件事件來源狀態。 */
export function usePanelHostRequests(showPluginSettings: () => void) {
  const requestedPluginViewId = ref('')
  const pluginViewRequestNonce = ref(0)
  const pluginEventSourceStatuses = ref<PluginEventSourceStatusView[]>([])
  const cleanups: Array<() => void> = []

  onMounted(() => {
    const api = backend()
    const offSettings = api?.onPanelOpenSettings(() => {
      requestedPluginViewId.value = ''
      pluginViewRequestNonce.value += 1
    })
    const offPluginView = api?.onPanelOpenPluginView(pluginId => {
      showPluginSettings()
      requestedPluginViewId.value = pluginId
      pluginViewRequestNonce.value += 1
    })
    const offSources = api?.onPluginEventSourceChanged?.(statuses => {
      pluginEventSourceStatuses.value = statuses
    })
    for (const off of [offPluginView, offSettings, offSources]) if (off) cleanups.push(off)
    void api?.getPluginEventSourceStatuses().then(statuses => {
      pluginEventSourceStatuses.value = statuses
    }).catch(() => {})
  })

  onUnmounted(() => {
    for (const cleanup of cleanups) cleanup()
  })

  return { requestedPluginViewId, pluginViewRequestNonce, pluginEventSourceStatuses }
}
