import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { HistorySessionDetail } from '#shared/types/history.ts'
import { backend } from '#src/backend.ts'

/** 依目前選取的工作階段載入明細；切換時丟掉過期回應，歷史更新時靜默重讀。 */
export function useHistorySessionDetail(sessionId: () => string | undefined) {
  const detail = shallowRef<HistorySessionDetail | null>(null)
  const loading = ref(false)
  const failed = ref(false)
  let requestSeq = 0
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  const REFRESH_DEBOUNCE_MS = 500

  async function load(id: string, silent = false): Promise<void> {
    const seq = ++requestSeq
    if (!silent) {
      detail.value = null
      failed.value = false
      loading.value = true
    }
    try {
      const result = await backend()?.getHistorySessionDetail(id)
      if (seq !== requestSeq) return
      if (result) {
        detail.value = result
        failed.value = false
      } else if (!silent) {
        failed.value = true
      }
    } catch {
      if (seq === requestSeq && !silent) failed.value = true
    } finally {
      if (seq === requestSeq) loading.value = false
    }
  }

  function cancelRefresh(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
  }

  watch(() => sessionId(), id => {
    cancelRefresh()
    if (id) {
      void load(id)
      return
    }
    requestSeq += 1
    detail.value = null
    failed.value = false
    loading.value = false
  }, { immediate: true })

  let cleanupHistoryUpdated: (() => void) | null = null
  onMounted(() => {
    cleanupHistoryUpdated = backend()?.onHistoryUpdated(() => {
      if (!sessionId()) return
      cancelRefresh()
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        const id = sessionId()
        if (id) void load(id, true)
      }, REFRESH_DEBOUNCE_MS)
    }) ?? null
  })
  onUnmounted(() => {
    cleanupHistoryUpdated?.()
    cancelRefresh()
    requestSeq += 1
  })

  return { detail, loading, failed }
}
