// 只剩範圍外的 scripts/bench/phase-18.mjs 在用；它改用 evictionCandidate 後整檔刪除。
import type { AgentSession } from '#shared/types/agent.ts'
import { evictionCandidate } from '#src/utils/session-eviction.ts'

export class AgentSessionIndex<T extends AgentSession = AgentSession> {
  private readonly sessions: Map<string, T>

  constructor(sessions: Map<string, T>) {
    this.sessions = sessions
  }

  get(key: string): T | undefined {
    return this.sessions.get(key)
  }

  values(): IterableIterator<T> {
    return this.sessions.values()
  }

  upsert(session: T, maximum: number): void {
    if (!this.sessions.has(session.key) && this.sessions.size >= maximum) {
      const victim = evictionCandidate(this.sessions.values())
      if (victim) this.sessions.delete(victim.key)
    }
    this.sessions.set(session.key, session)
  }

  updatePriority(): void {}
}
