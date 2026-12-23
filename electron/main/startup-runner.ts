import { runStartupStep, type CrashGuardOptions, type StartupStepResult } from './crash-guard.ts'
import type { NamedStep } from './lifecycle.ts'

/** 依序執行啟動步驟並記下結果與耗時；只有標為 critical 的步驟失敗才中止。 */
export function createStartupRunner(log: CrashGuardOptions['log']) {
  const results: StartupStepResult[] = []
  const timings = new Map<string, { startMs: number; durationMs: number }>()

  return {
    log,
    run: async (steps: readonly NamedStep[]): Promise<void> => {
      for (const { name, run, critical } of steps) {
        const startMs = performance.now()
        const ok = await runStartupStep(name, run, log, results)
        const durationMs = performance.now() - startMs
        performance.mark(`agent-pets:startup:${name}`)
        timings.set(name, { startMs: Math.round(startMs), durationMs: Math.round(durationMs * 10) / 10 })
        if (!ok && critical) throw results.at(-1)?.error
      }
    },
    report: () => results.map(({ name, ok }) => ({ name, ok, ...timings.get(name) })),
  }
}
