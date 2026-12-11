import { execFile } from 'node:child_process'
import path from 'node:path'
import { windowsRoot } from './port-inventory.ts'

const TASKKILL_TIMEOUT_MS = 5000

export interface ProcessControl {
  /** 送出結束要求；程序是否真的結束要用 isAlive 判斷，所以失敗不丟錯。 */
  signal(pid: number, force: boolean): Promise<void>
  isAlive(pid: number): boolean
}

export interface ProcessControlDependencies {
  platform?: NodeJS.Platform
  kill?: (pid: number, signal: NodeJS.Signals | 0) => void
  runTaskkill?: (file: string, args: readonly string[]) => Promise<void>
  systemRoot?: string
}

function defaultRunTaskkill(file: string, args: readonly string[]): Promise<void> {
  return new Promise(resolve => {
    execFile(file, [...args], { shell: false, windowsHide: true, timeout: TASKKILL_TIMEOUT_MS }, () => resolve())
  })
}

function isSignalablePid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 1
}

export function createProcessControl(deps: ProcessControlDependencies = {}): ProcessControl {
  const platform = deps.platform ?? process.platform
  const kill = deps.kill ?? ((pid, signal) => { process.kill(pid, signal) })
  const runTaskkill = deps.runTaskkill ?? defaultRunTaskkill
  const systemRoot = deps.systemRoot !== undefined ? deps.systemRoot : process.env.SystemRoot
  return {
    async signal(pid, force) {
      if (!isSignalablePid(pid)) return
      if (platform === 'win32') {
        // 不帶 /F 的 taskkill 對主控台程式通常回非零結束碼，代表程序還活著，不是錯誤。
        const file = path.win32.join(windowsRoot(systemRoot), 'System32', 'taskkill.exe')
        await runTaskkill(file, force ? ['/PID', String(pid), '/F'] : ['/PID', String(pid)])
        return
      }
      try { kill(pid, force ? 'SIGKILL' : 'SIGTERM') } catch {}
    },
    isAlive(pid) {
      if (!isSignalablePid(pid)) return false
      try {
        kill(pid, 0)
        return true
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
      }
    },
  }
}
