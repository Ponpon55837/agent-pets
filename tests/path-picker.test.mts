import assert from 'node:assert/strict'
import test from 'node:test'
import { createPathPicker } from '../electron/ipc/path-picker.ts'
import { fakeBrowserWindow } from './support/fake-electron.mts'

function picker(options: { open?: boolean; canceled?: boolean; paths?: string[]; error?: Error } = {}) {
  let shown = 0
  const answer = async () => {
    shown += 1
    if (options.error) throw options.error
    return { canceled: options.canceled ?? false, filePaths: options.paths ?? ['/a'], filePath: options.paths?.[0] ?? '/a' }
  }
  return { paths: createPathPicker({ isOpen: () => options.open ?? false, showOpenDialog: answer, showSaveDialog: answer }), shown: () => shown }
}

const window = fakeBrowserWindow({ isDestroyed: () => false })

test('path picker reports every outcome the same way for open and save', async () => {
  const error = new Error('no dialog')
  for (const kind of ['open', 'save'] as const) {
    assert.deepEqual(await picker().paths[kind](window, {}), { status: 'picked', path: '/a' })
    assert.deepEqual(await picker({ canceled: true }).paths[kind](window, {}), { status: 'cancelled' })
    assert.deepEqual(await picker({ error }).paths[kind](window, {}), { status: 'failed', error })
  }
  assert.deepEqual(await picker({ paths: [] }).paths.open(window, {}), { status: 'cancelled' })
})

test('path picker never shows a dialog without a live window or while another one is open', async () => {
  const destroyed = fakeBrowserWindow({ isDestroyed: () => true })
  const idle = picker()
  assert.deepEqual(await idle.paths.open(null, {}), { status: 'no_window' })
  assert.deepEqual(await idle.paths.open(destroyed, {}), { status: 'no_window' })
  const busy = picker({ open: true })
  assert.deepEqual(await busy.paths.open(window, {}), { status: 'busy' })
  assert.deepEqual([idle.shown(), busy.shown()], [0, 0])
})
