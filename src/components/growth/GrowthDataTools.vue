<script setup lang="ts">
import { computed, ref } from 'vue'
import { backend } from '#src/backend.ts'
import { t } from '#src/i18n.ts'
import type { TranslationKey } from '#shared/i18n.ts'
import type { DbMaintenanceResult, DbMaintenanceSuccess, GrowthResetResult } from '#shared/types/growth-maintenance.ts'
import { formatBytes } from '#src/utils/bytes-format.ts'
import Button from '#src/components/ui/Button.vue'
import Card from '#src/components/ui/Card.vue'
import ConfirmDialog from '#src/components/ui/ConfirmDialog.vue'

const confirmReset = ref(false)
const resetting = ref(false)
const resetMessage = ref('')
const resetFailed = ref(false)

const compacting = ref(false)
const compactResult = ref<DbMaintenanceSuccess | null>(null)
const compactMessage = ref('')

const RESET_ERRORS: Record<string, TranslationKey> = {
  unavailable: 'growth.resetUnavailable',
  rate_limited: 'growth.maintenanceRateLimited',
}
const COMPACT_ERRORS: Record<string, TranslationKey> = {
  busy: 'growth.compactBusy',
  scanning: 'growth.compactScanning',
  unavailable: 'growth.resetUnavailable',
  rate_limited: 'growth.maintenanceRateLimited',
}

async function performReset(): Promise<void> {
  confirmReset.value = false
  if (resetting.value) return
  resetting.value = true
  resetMessage.value = ''
  try {
    // 確認後才向主程序申請一次性 token。
    const armed = await backend()?.armGrowthReset()
    const result: GrowthResetResult | undefined = armed?.ok
      ? await backend()?.resetGrowth(armed.token)
      : armed
    resetFailed.value = !result?.ok
    resetMessage.value = result?.ok
      ? t('growth.resetDone')
      : t(RESET_ERRORS[result?.error ?? ''] ?? 'growth.resetFailed')
  } catch {
    resetFailed.value = true
    resetMessage.value = t('growth.resetFailed')
  } finally {
    resetting.value = false
  }
}

async function compactDatabases(): Promise<void> {
  if (compacting.value) return
  compacting.value = true
  compactResult.value = null
  compactMessage.value = ''
  try {
    const result: DbMaintenanceResult | undefined = await backend()?.runDbMaintenance()
    if (result?.ok) compactResult.value = result
    else if (result?.error === 'insufficient_space') {
      compactMessage.value = t('growth.compactInsufficientSpace', {
        needed: formatBytes(result.neededBytes),
        available: formatBytes(result.availableBytes),
      })
    } else compactMessage.value = t(COMPACT_ERRORS[result?.error ?? ''] ?? 'growth.compactFailed')
  } catch {
    compactMessage.value = t('growth.compactFailed')
  } finally {
    compacting.value = false
  }
}

const compactSummary = computed(() => {
  const result = compactResult.value
  if (!result) return ''
  return t('growth.compactDone', {
    before: formatBytes(result.beforeBytes),
    after: formatBytes(result.afterBytes),
    freed: formatBytes(result.freedBytes),
  })
})
</script>

<template>
  <Card :title="t('growth.compactTitle')">
    <p class="section-copy">{{ t('growth.compactHelp') }}</p>
    <Button variant="secondary" size="sm" block :disabled="compacting" :loading="compacting" @click="compactDatabases">
      {{ compacting ? t('growth.compactRunning') : t('growth.compactAction') }}
    </Button>
    <p v-if="compactSummary" class="section-copy" role="status">{{ compactSummary }}</p>
    <p v-else-if="compactMessage" class="section-copy" role="status">{{ compactMessage }}</p>
  </Card>
  <Card tone="warn" :title="t('growth.resetTitle')">
    <p class="section-copy">{{ t('growth.resetHelp') }}</p>
    <Button variant="danger" size="sm" block :disabled="resetting" @click="confirmReset = true">{{ t('growth.resetAction') }}</Button>
    <p v-if="resetMessage" class="section-copy" role="status" :data-failed="resetFailed || undefined">{{ resetMessage }}</p>
  </Card>
  <ConfirmDialog
    :open="confirmReset"
    :title="t('growth.resetConfirmTitle')"
    :message="t('growth.resetConfirmDetail')"
    :confirm-label="t('growth.resetConfirmAction')"
    tone="danger"
    focus-cancel
    @confirm="performReset"
    @cancel="confirmReset = false"
  />
</template>
