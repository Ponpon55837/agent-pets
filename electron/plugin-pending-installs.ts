import { evictOldest } from '#shared/utils/bounded-map.ts'

const MAX_PENDING_INSTALLS = 20

export interface PendingPluginInstall {
  pluginId: string
  /** 只有從開發資料夾安裝時才有。 */
  sourceFolder?: string
}

/** 已檢查、等待使用者確認的安裝，以 token 查詢；放棄確認的不會通知主程序，所以超過上限時捨棄最舊的。 */
export interface PendingPluginInstalls {
  remember(token: string, install: PendingPluginInstall): void
  get(token: string): PendingPluginInstall | undefined
  forget(token: string): void
}

export function createPendingPluginInstalls(): PendingPluginInstalls {
  const installs = new Map<string, PendingPluginInstall>()
  return {
    remember(token, install) {
      installs.delete(token)
      installs.set(token, install)
      evictOldest(installs, MAX_PENDING_INSTALLS)
    },
    get: token => installs.get(token),
    forget: token => { installs.delete(token) },
  }
}
