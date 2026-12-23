import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PluginPanelViewClosedEvent } from '#shared/types/plugin.ts'
import { backend } from '#src/backend.ts'
import { useAgentStore } from '#src/stores/agentStore.ts'
import { isCurrentPluginPanelViewClose, pluginPanelViewCloseError } from '#src/utils/plugin-panel-view.ts'

export interface PluginTabViewTarget {
  readonly pluginId: string
  readonly active: boolean
  readonly hasPanelView: boolean
}

/**
 * 分頁內原生插件面板的生命週期：開啟、以序號丟棄過期回應、追蹤版面位置、關閉。
 * `frame` 與 `content` 由畫面掛上元素。
 */
export function usePluginTabView(target: () => PluginTabViewTarget) {
  const store = useAgentStore()
  const frame = ref<HTMLElement | null>(null)
  const content = ref<HTMLElement | null>(null)
  const openToken = ref(0)
  const viewError = ref('')
  const opening = ref(false)
  let sequence = 0
  let openTimer: ReturnType<typeof setTimeout> | null = null
  let observer: ResizeObserver | null = null
  let removeClosedListener: (() => void) | null = null

  function readBounds(): { frame: DOMRect; content: DOMRect } | null {
    const f = frame.value?.getBoundingClientRect()
    const c = content.value?.getBoundingClientRect()
    if (!f || !c || f.width < 1 || f.height < 1 || c.width < 1 || c.height < 1) return null
    return { frame: f, content: c }
  }

  function rect(r: DOMRect) {
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  }

  let boundsFrame = 0
  let lastSentKey = ''

  function sendBounds(): void {
    const token = openToken.value
    const bounds = readBounds()
    if (!token || !bounds) return
    const next = { frame: rect(bounds.frame), content: rect(bounds.content), viewport: { width: window.innerWidth, height: window.innerHeight } }
    const key = `${token}|${JSON.stringify(next)}`
    if (key === lastSentKey) return
    lastSentKey = key
    backend()?.setPluginPanelViewBounds(token, next.frame, next.content, next.viewport)
  }

  // Scroll / resize / ResizeObserver can fire many times per frame; send at most once per frame.
  function scheduleBounds(): void {
    if (boundsFrame) return
    boundsFrame = requestAnimationFrame(() => { boundsFrame = 0; sendBounds() })
  }

  function stopTracking(): void {
    observer?.disconnect()
    observer = null
    window.removeEventListener('resize', scheduleBounds)
    window.removeEventListener('scroll', scheduleBounds, true)
    if (boundsFrame) cancelAnimationFrame(boundsFrame)
    boundsFrame = 0
    lastSentKey = ''
  }

  function startTracking(): void {
    stopTracking()
    if (!frame.value || !content.value) return
    observer = new ResizeObserver(scheduleBounds)
    observer.observe(frame.value)
    observer.observe(content.value)
    window.addEventListener('resize', scheduleBounds)
    window.addEventListener('scroll', scheduleBounds, true)
  }

  // Closes the native view first so it can never linger over other UI.
  function closeView(): void {
    sequence += 1
    if (openTimer) clearTimeout(openTimer)
    openTimer = null
    stopTracking()
    const token = openToken.value
    openToken.value = 0
    opening.value = false
    if (token) backend()?.closePluginPanelView(token)
  }

  async function openView(): Promise<void> {
    if (!target().hasPanelView || !target().active) return
    const mySequence = ++sequence
    viewError.value = ''
    opening.value = true
    const previous = openToken.value
    openToken.value = 0
    if (previous) backend()?.closePluginPanelView(previous)
    await nextTick()
    if (mySequence !== sequence) return
    const bounds = readBounds()
    if (!bounds) { opening.value = false; viewError.value = 'panel_unavailable'; return }
    try {
      const result = await backend()?.openPluginPanelView(target().pluginId, rect(bounds.frame), rect(bounds.content))
      if (mySequence !== sequence) {
        if (result?.ok) backend()?.closePluginPanelView(result.value.openToken)
        return
      }
      opening.value = false
      if (!result?.ok) { viewError.value = result && !result.ok ? result.error : 'plugin_service_unavailable'; return }
      openToken.value = result.value.openToken
      startTracking()
      await nextTick()
      sendBounds()
    } catch {
      if (mySequence !== sequence) return
      opening.value = false
      viewError.value = 'plugin_service_unavailable'
    }
  }

  // Arrow-key browsing across tabs must not spin up a native view per stop.
  function scheduleOpen(): void {
    if (openTimer) clearTimeout(openTimer)
    openTimer = setTimeout(() => { openTimer = null; void openView() }, 150)
  }

  function onViewClosed(event: PluginPanelViewClosedEvent): void {
    if (!isCurrentPluginPanelViewClose(event, target().pluginId, openToken.value)) return
    sequence += 1
    stopTracking()
    openToken.value = 0
    const error = pluginPanelViewCloseError(event.reason)
    // A view hidden with the panel window is reopened the next time the panel opens.
    viewError.value = error === 'hidden' ? '' : error
  }

  watch(() => [target().active, target().hasPanelView] as const, ([active, panel]) => {
    if (active && panel) scheduleOpen()
    else closeView()
  }, { immediate: true })

  watch(() => store.panelOpenCount, () => {
    if (target().active && target().hasPanelView && !openToken.value && !opening.value) scheduleOpen()
  })

  onMounted(() => {
    removeClosedListener = backend()?.onPluginPanelViewClosed(onViewClosed) ?? null
  })
  onBeforeUnmount(() => {
    closeView()
    removeClosedListener?.()
  })

  return { frame, content, openToken, viewError, opening, openView, closeView }
}
