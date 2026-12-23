import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { isAgentSource } from '#shared/types/agent.ts'
import { isSessionJumpAction, type SessionJumpAction, type SessionJumpResult } from '#shared/types/session-jump.ts'
import { sessionJumpKey } from '../session-jump.ts'
import { IPC_CHANNELS } from './channels.ts'
import { MAX_SESSION_ID_LENGTH } from '../event-normalizer.ts'
import { asRecord } from '#shared/utils/value-guards.ts'


export interface SessionJumpIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertTrustedIpcSender(event: IpcMainInvokeEvent): void
  runSessionJump(action: SessionJumpAction, key: string): Promise<SessionJumpResult>
}

function isValidSessionJumpRequest(value: unknown): value is { action: SessionJumpAction; source: string; sessionId: string } {
  const raw = asRecord(value)
  if (!raw) return false
  if (Object.keys(raw).length !== 3) return false
  return isSessionJumpAction(raw.action)
    && isAgentSource(raw.source)
    && typeof raw.sessionId === 'string' && raw.sessionId.length > 0 && raw.sessionId.length <= MAX_SESSION_ID_LENGTH
}

export function registerSessionJumpIpc(deps: SessionJumpIpcDependencies): void {
  deps.ipcMain.handle(IPC_CHANNELS.sessionJump, async (event, payload: unknown): Promise<SessionJumpResult> => {
    deps.assertTrustedIpcSender(event)
    if (!isValidSessionJumpRequest(payload)) return { ok: false, error: 'invalid_request' }
    return deps.runSessionJump(payload.action, sessionJumpKey(payload.source, payload.sessionId))
  })
}
