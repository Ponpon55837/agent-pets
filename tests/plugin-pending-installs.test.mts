import assert from 'node:assert/strict'
import test from 'node:test'
import { createPendingPluginInstalls } from '../electron/plugin-pending-installs.ts'

test('pending installs keep the newest twenty and drop plan and folder together', () => {
  const pending = createPendingPluginInstalls()
  for (let index = 0; index < 20; index += 1) pending.remember(`t${index}`, { pluginId: `p${index}`, sourceFolder: `/dev/${index}` })
  pending.remember('t0', { pluginId: 'p0' })
  pending.remember('t20', { pluginId: 'p20' })
  assert.deepEqual(pending.get('t0'), { pluginId: 'p0' })
  assert.equal(pending.get('t1'), undefined)
  assert.deepEqual(pending.get('t2'), { pluginId: 'p2', sourceFolder: '/dev/2' })
  pending.forget('t2')
  assert.equal(pending.get('t2'), undefined)
})
