import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, nextTick, ref } from 'vue'
import { findAll, fire, mountComponent, textOf } from './support/sfc-mount.mts'
import { PLUGIN_PANEL_CONTROLLER } from '../src/composables/plugin/context.ts'

const { default: PluginNotificationInbox } = await import('../src/components/plugin-panel/PluginNotificationInbox.vue')

test('the inbox falls back to all plugins when the filtered plugin is cleared', async () => {
  const record = (id: string) => ({
    item: { id, pluginId: id, pluginName: { 'zh-TW': id, 'en-US': id }, title: `title-${id}`, body: '', createdAt: 1 },
    read: false,
  })
  const records = ref([record('alpha'), record('beta')])
  const cleared: (string | undefined)[] = []
  const { root, unmount } = mountComponent(PluginNotificationInbox, {}, app => app.provide(PLUGIN_PANEL_CONTROLLER, {
    visibleNotifications: computed(() => records.value),
    notificationSource: (entry: ReturnType<typeof record>) => entry.item.pluginId,
    markNotificationRead() {}, markAllNotificationsRead() {}, openNotificationLink() {},
    clearNotifications: (pluginId?: string) => {
      cleared.push(pluginId)
      records.value = records.value.filter(entry => pluginId && entry.item.pluginId !== pluginId)
    },
  } as never))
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
