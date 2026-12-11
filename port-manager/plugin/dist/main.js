import {
  PREFS_KEY,
  WORKER_POLL_SECONDS,
  appearedEntries,
  errorCodeOf,
  isIgnored,
  notificationFor,
  pickLocale,
  ruleKey,
  sanitizePrefs,
  watchKeys,
} from './core.js'

const QUIET_CODES = new Set(['rate_limited', 'port_inventory_unavailable', 'disabled'])
const QUIET_NOTIFY_CODES = new Set([...QUIET_CODES, 'queue_full'])

// Worker 讀不到 App 的語言設定，只能用系統語系；面板也是同一個來源，所以兩邊一致。
export function workerLocale(scope = globalThis) {
  return pickLocale(scope.navigator?.language)
}

export function createPortWatcher({ ports, feed, log, storage, locale }) {
  let previous = null
  let ignoreKeys = new Set()
  const warn = message => Promise.resolve().then(() => log.warn(message)).catch(() => {})

  // 讀不到時沿用上一次的規則，不能因此停止輪詢。
  async function refreshIgnoreRules() {
    if (!storage) return
    try {
      const stored = await storage.get(PREFS_KEY)
      const { prefs } = sanitizePrefs(stored?.found ? stored.value : undefined)
      ignoreKeys = new Set(prefs.ignores.map(ruleKey))
    } catch (error) {
      const code = errorCodeOf(error)
      if (!QUIET_CODES.has(code)) await warn(`storage.get failed: ${code}`)
    }
  }

  return async function poll() {
    let snapshot
    try {
      snapshot = await ports.list()
    } catch (error) {
      const code = errorCodeOf(error)
      if (!QUIET_CODES.has(code)) await warn(`ports.list failed: ${code}`)
      return
    }
    await refreshIgnoreRules()
    // 基準用未過濾的清單：取消忽略後，仍在執行的服務不會被當成新出現而補發通知。
    const known = previous
    previous = watchKeys(snapshot.entries)
    if (known === null) return
    const fresh = appearedEntries(snapshot.entries, known).filter(entry => !isIgnored(entry, ignoreKeys))
    if (fresh.length === 0) return
    try {
      await feed.notify(notificationFor(fresh, snapshot.capturedAt, locale))
    } catch (error) {
      const code = errorCodeOf(error)
      if (!QUIET_NOTIFY_CODES.has(code)) await warn(`feed.notify failed: ${code}`)
    }
  }
}

export default {
  async activate(api) {
    const poll = createPortWatcher({ ports: api.ports, feed: api.feed, log: api.log, storage: api.storage, locale: workerLocale() })
    api.schedule.every(WORKER_POLL_SECONDS, poll)
    await poll()
  },
}
