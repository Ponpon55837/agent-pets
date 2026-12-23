import { onMounted, onUnmounted, ref, watch } from 'vue'
import type { HistoryRangeDays, HistorySummary } from '#shared/types/history.ts'
import { localDateKey } from '#shared/utils/local-date.ts'
import { backend } from '#src/backend.ts'
import { t } from '#src/i18n.ts'
import { useAgentStore } from '#src/stores/agentStore.ts'
import { readStored, writeStored } from '#src/utils/local-storage.ts'
import { STORAGE_KEYS } from '#src/utils/storage-keys.ts'

/** 歷史摘要的讀取、匯出、清除與自動更新（歷史事件、跨日）。 */
export function useHistorySummary(active: () => boolean) {
  const store = useAgentStore()
  let cleanupHistoryUpdated: (() => void) | null = null
  let actionTimer: ReturnType<typeof setTimeout> | null = null
  let dayWatchTimer: ReturnType<typeof setInterval> | null = null
  const historySummary = ref<HistorySummary | null>(null)
  const historyLoading = ref(false)
  const HISTORY_REFRESH_DEBOUNCE_MS = 500
  let historyRefreshTimer: ReturnType<typeof setTimeout> | null = null
  const historyError = ref('')
  const historyAction = ref('')
  const historyProjectFilter = ref('')
  const historyExporting = ref(false)
  const lastExportPath = ref('')
  const historyRange = ref<HistoryRangeDays>(readStored(STORAGE_KEYS.historyRange))

  function selectRange(days: HistoryRangeDays): void {
    if (historyRange.value === days) return
    historyRange.value = days
    writeStored(STORAGE_KEYS.historyRange, days)
    void refreshHistory()
  }

  async function refreshHistory(): Promise<void> {
    if (historyLoading.value) return
    historyLoading.value = true
    historyError.value = ''
    try {
      const summary = await backend()?.getHistorySummary(historyProjectFilter.value || undefined, historyRange.value)
      // Keep the previous numbers on screen if a refresh comes back empty.
      if (summary) historySummary.value = summary
      else if (!historySummary.value) historyError.value = t('historyDataUnavailable')
    } catch {
      if (!historySummary.value) historyError.value = t('historyDataUnavailable')
    } finally {
      historyLoading.value = false
    }
  }

  function onProjectChange(value: string): void {
    historyProjectFilter.value = value
    void refreshHistory()
  }

  function announce(message: string, path = ''): void {
    historyAction.value = message
    lastExportPath.value = path
    if (actionTimer) clearTimeout(actionTimer)
    actionTimer = setTimeout(() => { historyAction.value = ''; lastExportPath.value = '' }, 8_000)
  }

  function dismissAction(): void {
    historyAction.value = ''
    lastExportPath.value = ''
    if (actionTimer) clearTimeout(actionTimer)
  }

  async function exportHistory(format: 'json' | 'csv'): Promise<void> {
    dismissAction()
    historyExporting.value = true
    try {
      const result = await backend()?.exportHistory({
        format,
        rangeDays: historyRange.value,
        ...(historyProjectFilter.value ? { projectId: historyProjectFilter.value } : {}),
      })
      if (result?.ok) announce(t('growth.exportedTo', { path: result.path ?? '' }), result.path ?? '')
      else if (result?.error === 'cancelled') announce(t('historyExportCancelled'))
      else if (result?.error === 'write_failed') announce(t('growth.exportWriteFailed'))
      else if (result?.error === 'unavailable') announce(t('growth.exportUnavailable'))
      else announce(t('historyActionFailed'))
    } catch {
      announce(t('historyActionFailed'))
    } finally {
      historyExporting.value = false
    }
  }

  async function revealExport(): Promise<void> {
    try { await backend()?.revealHistoryExport() } catch { /* nothing to reveal */ }
  }

  const confirmClear = ref(false)

  async function performClearHistory(): Promise<void> {
    confirmClear.value = false
    dismissAction()
    try {
      const result = await backend()?.clearHistory()
      if (result?.ok) {
        announce(t('historyCleared'))
        await refreshHistory()
      } else announce(t('historyActionFailed'))
    } catch {
      announce(t('historyActionFailed'))
    }
  }

  watch(active, active => {
    if (active && !historySummary.value) void refreshHistory()
  })
  watch(() => store.projectPets, projects => {
    if (historyProjectFilter.value && !projects.some(project => project.projectId === historyProjectFilter.value)) {
      historyProjectFilter.value = ''
      if (active()) void refreshHistory()
    }
  })

  // A panel left open past midnight must not keep showing yesterday as "today".
  function refreshWhenDayChanges(): void {
    const summary = historySummary.value
    if (active() && summary && summary.localDate !== localDateKey(Date.now())) void refreshHistory()
  }

  onMounted(() => {
    dayWatchTimer = setInterval(refreshWhenDayChanges, 60_000)
    cleanupHistoryUpdated = backend()?.onHistoryUpdated(() => {
      if (!active()) return
      if (historyRefreshTimer) clearTimeout(historyRefreshTimer)
      historyRefreshTimer = setTimeout(() => { historyRefreshTimer = null; void refreshHistory() }, HISTORY_REFRESH_DEBOUNCE_MS)
    }) ?? null
  })
  onUnmounted(() => {
    cleanupHistoryUpdated?.()
    if (historyRefreshTimer) clearTimeout(historyRefreshTimer)
    if (actionTimer) clearTimeout(actionTimer)
    if (dayWatchTimer) clearInterval(dayWatchTimer)
  })

  return {
    historySummary, historyLoading, historyError, historyAction, historyProjectFilter, historyExporting, lastExportPath,
    historyRange, selectRange, onProjectChange, refreshHistory, dismissAction, exportHistory, revealExport,
    confirmClear, performClearHistory,
  }
}
