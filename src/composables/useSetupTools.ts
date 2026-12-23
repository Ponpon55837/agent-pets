import { onMounted, onUnmounted, ref } from 'vue'
import type { InstallOutcome } from '#shared/types/agent-adapter.ts'
import type { AgentAdapterId, AgentSource } from '#shared/types/agent.ts'
import { backend } from '#src/backend.ts'
import type { ToolStatus } from '#src/components/setup-wizard/setup-wizard-text.ts'
import { useRealEventWait } from '#src/composables/useRealEventWait.ts'
import { t, translateBackendError } from '#src/i18n.ts'

/** 偵測、安裝、移除與測試整合的狀態機；畫面只讀這裡的狀態。 */
export function useSetupTools() {
  const tools = ref<ToolStatus[]>([])

  const loading = ref(true)
  const error = ref('')
  const installing = ref<AgentAdapterId | 'all' | null>(null)
  const testing = ref<AgentSource | null>(null)
  const diagnosing = ref<AgentAdapterId | null>(null)

  const { waitingFor, waitRemainingMs, start: waitForRealEvent, cancel: cancelRealEventWait } = useRealEventWait()
  const installError = ref('')
  const removing = ref<AgentAdapterId | 'all' | null>(null)
  const pendingRemoval = ref<AgentAdapterId | 'all' | null>(null)
  const removalNotice = ref('')

  const elapsedMs = ref(0)
  let elapsedTimer: ReturnType<typeof setInterval> | null = null

  function startElapsedTimer() {
    const start = Date.now()
    elapsedMs.value = 0
    elapsedTimer = setInterval(() => { elapsedMs.value = Date.now() - start }, 100)
  }

  function stopElapsedTimer() {
    if (elapsedTimer) {
      clearInterval(elapsedTimer)
      elapsedTimer = null
    }
  }

  async function detectTools() {
    const firstLoad = tools.value.length === 0
    if (firstLoad) loading.value = true
    error.value = ''
    if (firstLoad) startElapsedTimer()
    try {
      const status = await Promise.race([
        backend()?.checkIntegration() ?? Promise.resolve(null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ])
      if (status) {
        const previous = new Map(tools.value.map(tool => [tool.id, tool]))
        tools.value = status.adapters.map((adapter) => {
          const old = previous.get(adapter.id)
          return {
            ...adapter,
            verifiedAt: old?.verifiedAt,
            testError: old?.testError,
            diagnosis: old?.diagnosis,
            outcome: old?.outcome,
          }
        })
      } else if (firstLoad) {
        error.value = t('couldNotDetectTools')
      }
    } catch {
      if (firstLoad) error.value = t('failedToDetectTools')
    }
    loading.value = false
    stopElapsedTimer()
  }

  const installSummary = ref('')

  async function install(target?: AgentAdapterId) {
    installing.value = target ?? 'all'
    installError.value = ''
    installSummary.value = ''
    let succeeded = 0
    let failed = 0
    try {
      const targets = target
        ? [target]
        : tools.value.filter(tool => tool.installable).map(tool => tool.id)
      for (const adapterId of targets) {
        const tool = tools.value.find(item => item.id === adapterId)
        if (tool) {
          tool.verifiedAt = undefined
          tool.testError = undefined
          tool.outcome = undefined
        }
        try {
          const result = await backend()?.installAdapter(adapterId)
          const outcome: InstallOutcome = result?.outcome ?? {
            adapterId,
            action: result?.ok ? 'installed' : 'failed',
            changedFiles: [],
            backupPaths: [],
            ...(result?.ok ? {} : { errorCode: 'unknown' as const }),
          }
          if (tool) tool.outcome = outcome
          if (outcome.action === 'failed') failed += 1
          else succeeded += 1
        } catch {
          failed += 1
          if (tool) tool.outcome = { adapterId, action: 'failed', changedFiles: [], backupPaths: [], errorCode: 'unknown' }
        }
      }
    } catch {
      installError.value = t('installFailed')
    }
    if (!target) installSummary.value = t('onboarding.installSummary', { ok: succeeded, failed })
    installing.value = null
    await detectTools()
  }

  function requestRemoval(target: AgentAdapterId | 'all') {
    if (installing.value !== null || removing.value !== null) return
    pendingRemoval.value = target
  }

  async function confirmRemoval() {
    const target = pendingRemoval.value
    pendingRemoval.value = null
    if (!target) return
    removing.value = target
    installError.value = ''
    removalNotice.value = ''
    try {
      const result = target === 'all'
        ? await backend()?.uninstallIntegrations('all')
        : await backend()?.uninstallAdapter(target)
      if (result && !result.ok) {
        installError.value = translateBackendError(result.error || t('onboarding.removeFailed'))
      } else {
        removalNotice.value = t(target === 'all' ? 'onboarding.cleanupDone' : 'onboarding.removeDone')
      }
    } catch {
      installError.value = t('onboarding.removeFailed')
    }
    removing.value = null
    await detectTools()
  }

  async function testIntegration(tool: ToolStatus) {
    if (!tool.testSource) return
    testing.value = tool.testSource
    tool.testError = undefined
    try {
      const result = await backend()?.testIntegration(tool.testSource)
      if (result?.ok && result.verifiedAt) {
        tool.verifiedAt = result.verifiedAt
      } else {
        tool.testError = translateBackendError(result?.error || t('liveEventTestFailed'))
      }
    } catch {
      tool.testError = t('liveEventTestFailed')
    }
    testing.value = null
  }

  async function diagnoseAdapter(tool: ToolStatus) {
    diagnosing.value = tool.id
    tool.testError = undefined
    try {
      const result = await backend()?.diagnoseAdapter(tool.id)
      if (result?.ok && result.report) {
        tool.diagnosis = result.report
      } else {
        tool.testError = translateBackendError(result?.error || t('diagnosisFailed'))
      }
    } catch {
      tool.testError = t('diagnosisFailed')
    }
    diagnosing.value = null
  }

  onMounted(() => {
    void detectTools()
  })

  onUnmounted(() => {
    stopElapsedTimer()
  })

  return {
    tools, loading, error, installing, testing, diagnosing, elapsedMs, detectTools,
    waitingFor, waitRemainingMs, waitForRealEvent, cancelRealEventWait,
    installError, installSummary, install, removing, pendingRemoval, removalNotice, requestRemoval, confirmRemoval,
    testIntegration, diagnoseAdapter,
  }
}
