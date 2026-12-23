import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createAgentStoreHarness, type AgentStoreHarness } from './support/agent-store-harness.mts'
import type { AgentStatusEvent } from '#shared/types/agent.ts'
import type { PermissionNotice } from '#shared/types/capabilities.ts'

let harness: AgentStoreHarness | null = null

function open(options: Parameters<typeof createAgentStoreHarness>[0] = {}): AgentStoreHarness {
  harness = createAgentStoreHarness(options)
  return harness
}

afterEach(() => {
  harness?.dispose()
  harness = null
})

function event(sessionId: string, state: AgentStatusEvent['state'], extra: Partial<AgentStatusEvent> = {}): AgentStatusEvent {
  return { source: 'claude', sessionId, state, timestamp: Date.now(), ...extra }
}

const notice: PermissionNotice = { responseMode: 'external_only' }

test('a dismissed permission notice comes back after the session finished and asks again', () => {
  const { store, tick } = open()
  store.handleEvent(event('s', 'waiting-permission', { permissionNotice: notice }))
  store.dismissPermissionNotice()
  tick(1_000)
  store.handleEvent(event('s', 'success'))
  tick(1_000)
  store.handleEvent(event('s', 'waiting-permission', { permissionNotice: notice }))
  assert.equal(store.permissionNotice?.items.length, 1)
})

test('a removed session does not leave its dismissal behind', () => {
  const { store } = open()
  store.handleEvent(event('s', 'waiting-permission', { permissionNotice: notice }))
  store.dismissPermissionNotice()
  store.removeSession('claude:s')
  store.handleEvent(event('s', 'waiting-permission', { permissionNotice: notice }))
  assert.equal(store.permissionNotice?.items.length, 1)
})
