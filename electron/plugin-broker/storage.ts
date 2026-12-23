// 插件 storage：記憶體快取、大小記帳與延後落盤。
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { PluginErrorCode } from '#shared/types/plugin-errors.ts'
import { isWithinBounds, PLUGIN_RESOURCE_BOUNDS } from '#shared/types/plugin-resources.ts'
import { isRecord } from '#shared/utils/value-guards.ts'
import { isErrorCode, readRegularJson, writeJsonAtomic } from '../storage/json-file.ts'
import { pluginStorageDirectoryName } from '../plugin-storage-directory.ts'
import { isJsonValue } from '../plugin-json-value.ts'
import type { PluginBrokerContext } from './types.ts'

export const PLUGIN_STORAGE_KEY_MAX_LENGTH = 128
export const PLUGIN_STORAGE_FLUSH_DELAY_MS = 1_000

interface PluginStorageState {
  values: Record<string, unknown>
  loaded: boolean
  available: boolean
  directory: string
  maxBytes: number
  // 之後每次寫入只增減變動的那一筆：storage 可到 50 MiB，每次重新序列化整份會卡住主程序。
  size: { bytes: number; entries: number } | null
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function storageEntryBytes(key: string, serializedValue: string): number {
  return utf8Bytes(JSON.stringify(key)) + 1 + utf8Bytes(serializedValue)
}

function storageSize(state: PluginStorageState): { bytes: number; entries: number } {
  state.size ??= { bytes: utf8Bytes(JSON.stringify(state.values)), entries: Object.keys(state.values).length }
  return state.size
}

const STORAGE_KEY_FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor'])

function safeStorageKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PLUGIN_STORAGE_KEY_MAX_LENGTH
    && !/[\u0000-\u001f\u007f]/.test(value) && !STORAGE_KEY_FORBIDDEN.has(value)
}

function safeLimit(value: unknown): value is number {
  return isWithinBounds(value, PLUGIN_RESOURCE_BOUNDS.storageBytesPerPlugin)
}

export interface PluginStorageStoreOptions {
  userDataDirectory: string
  getContext: (pluginId: string) => PluginBrokerContext | null
  diagnose: (pluginId: string, code: PluginErrorCode, method?: string) => void
}

export class PluginStorageStore {
  private readonly pluginsDirectory: string
  private readonly getContext: PluginStorageStoreOptions['getContext']
  private readonly diagnose: PluginStorageStoreOptions['diagnose']
  private readonly states = new Map<string, PluginStorageState>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(options: PluginStorageStoreOptions) {
    if (!path.isAbsolute(options.userDataDirectory)) throw new TypeError('Plugin broker requires an absolute userData directory')
    this.pluginsDirectory = path.join(fs.realpathSync(options.userDataDirectory), 'plugins')
    this.getContext = options.getContext
    this.diagnose = options.diagnose
  }

  handle(pluginId: string, context: PluginBrokerContext, method: string, args: unknown[]): unknown {
    if (!context.manifest.permissions.storage || args.length !== (method === 'storage.set' ? 2 : 1)) {
      return { ok: false, error: context.manifest.permissions.storage ? 'invalid_request' : 'not_permitted' }
    }
    if (!safeLimit(context.storageBytesPerPlugin)) return { ok: false, error: 'disabled' }
    const key = args[0]
    if (!safeStorageKey(key)) return { ok: false, error: 'invalid_request' }
    const state = this.load(pluginId, context.storageBytesPerPlugin, pluginStorageDirectoryName(context.manifest))
    if (!state.available) return { ok: false, error: 'disabled' }
    if (method === 'storage.get') return { found: Object.hasOwn(state.values, key), value: state.values[key] ?? null }
    // 增減一筆時，總長只差該筆本身與一個逗號。
    const existed = Object.hasOwn(state.values, key)
    const size = storageSize(state)
    const previousBytes = existed ? storageEntryBytes(key, JSON.stringify(state.values[key])) : 0
    if (method === 'storage.remove') {
      if (!existed) return { removed: false }
      delete state.values[key]
      state.size = { bytes: size.bytes - previousBytes - (size.entries > 1 ? 1 : 0), entries: size.entries - 1 }
      this.scheduleFlush(pluginId)
      return { removed: true }
    }
    const value = args[1]
    if (!isJsonValue(value)) return { ok: false, error: 'invalid_request' }
    const serialized = JSON.stringify(value)
    const separatorBytes = existed || size.entries === 0 ? 0 : 1
    const nextBytes = size.bytes - previousBytes + storageEntryBytes(key, serialized) + separatorBytes
    if (nextBytes > context.storageBytesPerPlugin) return { ok: false, error: 'too_large' }
    state.values[key] = JSON.parse(serialized) as unknown
    state.size = { bytes: nextBytes, entries: existed ? size.entries : size.entries + 1 }
    this.scheduleFlush(pluginId)
    return { stored: true }
  }

  flush(pluginId: string): boolean {
    const state = this.states.get(pluginId)
    if (!state?.loaded || !state.available) return false
    let maxBytes = state.maxBytes
    try {
      const context = this.getContext(pluginId)
      if (context && context.manifest.id === pluginId && safeLimit(context.storageBytesPerPlugin)) {
        maxBytes = context.storageBytesPerPlugin
      }
    } catch {}
    if (!safeLimit(maxBytes)) return false
    const storageRoot = path.join(this.pluginsDirectory, pluginId, state.directory)
    const filePath = path.join(storageRoot, 'storage.json')
    try {
      this.assertStorageDirectories(pluginId, true, state.directory)
      if (fs.existsSync(filePath)) {
        const stat = fs.lstatSync(filePath)
        if (!stat.isFile() || stat.isSymbolicLink()) return false
      }
      if (Buffer.byteLength(JSON.stringify(state.values), 'utf8') > maxBytes) return false
      writeJsonAtomic(filePath, state.values)
      return true
    } catch {
      this.diagnose(pluginId, 'invalid_request', 'storage.flush')
      return false
    }
  }

  remove(pluginId: string, keepData: boolean): void {
    const timer = this.timers.get(pluginId)
    if (timer) clearTimeout(timer)
    this.timers.delete(pluginId)
    if (keepData) this.flush(pluginId)
    this.states.delete(pluginId)
  }

  destroy(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    for (const pluginId of this.timers.keys()) this.flush(pluginId)
    this.timers.clear()
  }

  private load(pluginId: string, maxBytes: number, directory: string): PluginStorageState {
    const existing = this.states.get(pluginId)
    if (existing?.loaded && existing.directory === directory) return existing
    if (existing?.loaded) this.flush(pluginId)
    const filePath = path.join(this.pluginsDirectory, pluginId, directory, 'storage.json')
    let values: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    let available = true
    try {
      this.assertStorageDirectories(pluginId, false, directory)
      const read = readRegularJson(filePath, maxBytes)
      if (read.status === 'ok' && isRecord(read.value) && isJsonValue(read.value)) {
        values = Object.assign(Object.create(null) as Record<string, unknown>, read.value)
      } else if (read.status !== 'missing') available = false
    } catch (error) {
      if (!isErrorCode(error, 'ENOENT')) available = false
    }
    const state: PluginStorageState = { values, loaded: true, available, directory, maxBytes, size: null }
    this.states.set(pluginId, state)
    if (!available) this.diagnose(pluginId, 'disabled', 'storage.read')
    return state
  }

  private assertStorageDirectories(pluginId: string, createDataDirectory: boolean, directory: string): void {
    const pluginDirectory = path.join(this.pluginsDirectory, pluginId)
    const dataDirectory = path.join(pluginDirectory, directory)
    for (const directory of [this.pluginsDirectory, pluginDirectory]) {
      const stat = fs.lstatSync(directory)
      if (!stat.isDirectory() || stat.isSymbolicLink()
        || path.resolve(fs.realpathSync(directory)) !== path.resolve(directory)) {
        throw new TypeError('unsafe plugin directory')
      }
    }
    if (createDataDirectory) {
      try { fs.mkdirSync(dataDirectory, { mode: 0o700 }) } catch (error) {
        if (!isErrorCode(error, 'EEXIST')) throw error
      }
    }
    try {
      const dataStat = fs.lstatSync(dataDirectory)
      if (!dataStat.isDirectory() || dataStat.isSymbolicLink()
        || path.resolve(fs.realpathSync(dataDirectory)) !== path.resolve(dataDirectory)) {
        throw new TypeError('unsafe plugin storage directory')
      }
    } catch (error) {
      if (!createDataDirectory && isErrorCode(error, 'ENOENT')) return
      throw error
    }
  }

  private scheduleFlush(pluginId: string): void {
    if (this.timers.has(pluginId)) return
    const timer = setTimeout(() => {
      this.timers.delete(pluginId)
      this.flush(pluginId)
    }, PLUGIN_STORAGE_FLUSH_DELAY_MS)
    this.timers.set(pluginId, timer)
  }
}
