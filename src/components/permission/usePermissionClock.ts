import { NOW_INTERVAL_MS } from '#src/composables/useNow.ts'

/** 倒數條的 width transition 以同一個間隔補間（PermissionCountdown.vue）。 */
export const PERMISSION_CLOCK_INTERVAL_MS = NOW_INTERVAL_MS

export { useNow as usePermissionClock } from '#src/composables/useNow.ts'
