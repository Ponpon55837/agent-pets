import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { computed, nextTick, ref } from 'vue'
import { FakeStorage } from './support/agent-store-harness.mts'
import { findAll, fire, mountComponent, textOf } from './support/sfc-mount.mts'
import { installBackend } from '../src/backend.ts'
import type { ElectronAPI } from '#shared/ipc/contract.ts'
import { PLUGIN_PANEL_CONTROLLER, type PluginPanelController } from '../src/composables/plugin/context.ts'

const { useAgentStore } = await import('../src/stores/agentStore.ts')
const { default: SettingsPets } = await import('../src/components/status-panel/SettingsPets.vue')
const { default: NumberField } = await import('../src/components/ui/NumberField.vue')
const { default: PluginNotificationInbox } = await import('../src/components/plugin-panel/PluginNotificationInbox.vue')

test('the inbox falls back to all plugins when the filtered plugin is cleared', async () => {
  const record = (id: string) => ({
    item: { id, pluginId: id, pluginName: { 'zh-TW': id, 'en-US': id }, title: `title-${id}`, body: '', createdAt: 1 },
    read: false,
  })
  const records = ref([record('alpha'), record('beta')])
  const cleared: (string | undefined)[] = []
  const { root, unmount } = mountComponent(PluginNotificationInbox, {}, app => app.provide(PLUGIN_PANEL_CONTROLLER, {
    notifications: {
    visibleNotifications: computed(() => records.value),
    notificationSource: (entry: ReturnType<typeof record>) => entry.item.pluginId,
    markNotificationRead() {}, markAllNotificationsRead() {}, openNotificationLink() {},
    clearNotifications: (pluginId?: string) => {
      cleared.push(pluginId)
      records.value = records.value.filter(entry => pluginId && entry.item.pluginId !== pluginId)
    },
    },
  // 只提供收件匣用到的成員。
  } as unknown as PluginPanelController))
  const [select] = findAll(root, node => node.type === 'select')
  for (const option of select.options) option.selected = option.props.value === 'alpha'
  fire(select, 'change')
  await nextTick()
  const clearButton = () => findAll(root, node => node.type === 'button').find(node => /清除|Clear/.test(textOf(node)))!
  fire(clearButton(), 'click')
  await nextTick()
  assert.deepEqual(cleared, ['alpha'])
  assert.match(textOf(root), /title-beta/)
  fire(clearButton(), 'click')
  assert.deepEqual(cleared, ['alpha', undefined])
  unmount()
})

function mountSettingsPets(api: Record<string, unknown> = {}) {
  Object.assign(globalThis, { localStorage: new FakeStorage() })
  installBackend(new Proxy(api, {
    get: (target, name: string) => target[name] ?? (/^on[A-Z]/.test(name) ? () => () => {} : () => Promise.resolve(undefined)),
  }) as unknown as ElectronAPI)
  const pinia = createPinia()
  setActivePinia(pinia)
  const mounted = mountComponent(SettingsPets, {}, app => app.use(pinia))
  return { ...mounted, store: useAgentStore() }
}

const settle = async () => {
  for (let round = 0; round < 8; round += 1) await nextTick()
}

test('closing pet settings releases every modal lock it took', async () => {
  let modal = false
  const { root, unmount, store } = mountSettingsPets({ setPanelBlurLock: (lock: { modal?: boolean }) => { modal = lock.modal ?? modal } })
  // 只提供寵物清單用到的欄位。
  store.pets.push({ id: 'extra', displayName: 'Extra', builtIn: false } as unknown as (typeof store.pets)[number])
  await settle()
  const remove = findAll(root, node => node.type === 'button' && /Extra/.test(String(node.props['aria-label'] ?? ''))).at(-1)!
  fire(remove, 'click')
  await settle()
  assert.equal(modal, true)
  unmount()
  await settle()
  assert.equal(modal, false)
  installBackend(undefined)
})

test('a rejected sprite import re-enables the button and says so', async () => {
  const { root, unmount } = mountSettingsPets({ importPetSprite: () => Promise.reject(new Error('boom')) })
  const [button] = findAll(root, node => node.type === 'button' && /匯入素材|Import asset/.test(textOf(node)))
  fire(button, 'click')
  await settle()
  assert.equal(button.props.disabled, false)
  assert.equal(findAll(root, node => node.props.role === 'alert').length, 1)
  unmount()
  installBackend(undefined)
})

test('a typed number is committed', () => {
  const commits: number[] = []
  const { root, unmount } = mountComponent(NumberField, {
    label: 'wait', modelValue: 30, onCommit: (value: number) => commits.push(value),
  })
  const [input] = findAll(root, node => node.type === 'input')
  input.value = '45'
  fire(input, 'input')
  fire(input, 'change')
  assert.deepEqual(commits, [45])
  unmount()
})

test('a number field shows the accepted value again when the parent keeps the old one', async () => {
  const commits: number[] = []
  const { root, unmount } = mountComponent(NumberField, {
    label: 'wait', modelValue: 30, onCommit: (value: number) => commits.push(value),
  })
  const [input] = findAll(root, node => node.type === 'input')
  const type = (text: string) => {
    input.value = text
    fire(input, 'input')
    fire(input, 'keydown', { key: 'Enter' })
    fire(input, 'change')
  }
  type('45')
  await settle()
  assert.equal(input.value, '30')
  type('45')
  assert.deepEqual(commits, [45, 45])
  unmount()
})

test('a rejected sprite import explains why, and a cancelled one says nothing', async () => {
  for (const [error, expected] of [['invalid_image', 1], ['too_large', 1], ['failed', 1], ['cancelled', 0], ['busy', 0]] as const) {
    const { root, unmount } = mountSettingsPets({ importPetSprite: () => Promise.resolve({ ok: false, error }) })
    const [button] = findAll(root, node => node.type === 'button' && /匯入素材|Import asset/.test(textOf(node)))
    fire(button, 'click')
    await settle()
    assert.equal(findAll(root, node => node.props.role === 'alert').length, expected, error)
    unmount()
    installBackend(undefined)
  }
})
