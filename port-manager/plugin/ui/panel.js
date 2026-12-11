import {
  TEXT,
  createRefreshController,
  describeError,
  describeResult,
  entryKey,
  entrySignature,
  errorCodeOf,
  formatAgo,
  isOpenable,
  isTerminable,
  pickLocale,
  sortEntries,
} from '../dist/core.js'

const api = window.agentPetsPlugin
const list = document.querySelector('#list')
const status = document.querySelector('#status')
const notice = document.querySelector('#notice')
const updated = document.querySelector('#updated')
const refreshButton = document.querySelector('#refresh')

const locale = pickLocale(navigator.language)
const text = TEXT[locale]
document.documentElement.lang = locale

const rows = new Map()
const currentIds = new Map()
const busyActions = new Set()
let lastSnapshotAt = null

const element = (tag, className, content) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (content !== undefined) node.textContent = content
  return node
}

function show(target, message, tone = 'info') {
  target.textContent = message
  target.hidden = message === ''
  target.dataset.tone = tone
}

function actionButton(key, action, label, onClick) {
  const button = element('button', `action ${action}`, label)
  button.type = 'button'
  button.dataset.key = key
  button.dataset.action = action
  button.addEventListener('click', () => onClick(key))
  return button
}

function startedText(entry) {
  return entry.startedAt === null ? '' : `${text.started} ${formatAgo(entry.startedAt, Date.now(), locale)}`
}

function buildRow(key, entry) {
  const row = element('li', 'port-row')
  row.dataset.key = key
  row.dataset.port = String(entry.port)
  const head = element('div', 'head')
  head.append(element('strong', 'port', `:${entry.port}`), element('span', 'name', entry.processName ?? text.unknownProcess))
  if (entry.pid !== null) head.append(element('span', 'pid', `pid ${entry.pid}`))
  row.append(head)

  const meta = element('div', 'meta')
  meta.append(element('span', 'bind', text.bind[entry.bind]))
  if (entry.via) meta.append(element('span', 'via', text.via[entry.via]))
  const started = element('span', 'started', startedText(entry))
  started.hidden = entry.startedAt === null
  meta.append(started)
  row.append(meta)

  if (entry.bind === 'all') row.append(element('div', 'warning', text.lan))
  if (entry.knownService) row.append(element('div', 'note', text.services[entry.knownService] ?? entry.knownService))

  const actions = element('div', 'actions')
  if (isOpenable(entry)) actions.append(actionButton(key, 'open', text.open, open))
  if (isTerminable(entry)) actions.append(actionButton(key, 'end', text.end, end))
  if (actions.childElementCount > 0) row.append(actions)
  return row
}

function focusedAction() {
  const active = document.activeElement
  return active instanceof HTMLElement && list.contains(active) && active.dataset.key
    ? { key: active.dataset.key, action: active.dataset.action }
    : null
}

function render(snapshot) {
  const entries = sortEntries(snapshot.entries)
  const nextKeys = entries.map(entryKey)
  const sameOrder = nextKeys.length === list.children.length
    && nextKeys.every((key, index) => list.children[index]?.dataset.key === key)

  currentIds.clear()
  let changed = !sameOrder
  const nextRows = new Map()
  for (const [index, entry] of entries.entries()) {
    const key = nextKeys[index]
    currentIds.set(key, entry.id)
    const signature = entrySignature(entry)
    const existing = rows.get(key)
    if (existing && existing.signature === signature) {
      existing.started.textContent = startedText(entry)
      nextRows.set(key, existing)
    } else {
      const node = buildRow(key, entry)
      nextRows.set(key, { node, signature, started: node.querySelector('.started') })
      changed = true
    }
  }

  if (changed) {
    const focus = focusedAction()
    const scroller = document.scrollingElement
    const scrollTop = scroller?.scrollTop ?? 0
    list.replaceChildren(...nextKeys.map(key => nextRows.get(key).node))
    if (scroller) scroller.scrollTop = scrollTop
    if (focus) list.querySelector(`[data-key="${CSS.escape(focus.key)}"][data-action="${CSS.escape(focus.action)}"]`)?.focus()
  }
  rows.clear()
  for (const [key, value] of nextRows) rows.set(key, value)

  lastSnapshotAt = Date.now()
  updateAgo()
  const notes = []
  if (entries.length === 0) notes.push(text.empty)
  if (snapshot.truncated) notes.push(text.truncated)
  if (snapshot.platformSupport === 'experimental') notes.push(text.experimental)
  show(status, notes.join(' '))
}

function updateAgo() {
  updated.textContent = lastSnapshotAt === null ? text.neverUpdated : `${text.updatedAgo} ${formatAgo(lastSnapshotAt, Date.now(), locale)}`
}

const controller = createRefreshController({
  list: () => api.ports.list(),
  now: () => Date.now(),
  setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: timer => clearTimeout(timer),
  isHidden: () => document.hidden,
  onSnapshot: render,
  onError: (code, retryInMs) => {
    const message = describeError('list', code, locale)
    const suffix = retryInMs === null ? text.paused : text.retryIn(Math.round(retryInMs / 1000))
    show(status, `${message} ${suffix}`, code === 'rate_limited' ? 'info' : 'error')
  },
  onBusy: busy => {
    refreshButton.textContent = busy ? text.refreshing : text.refresh
    refreshButton.setAttribute('aria-busy', String(busy))
  },
})

function handleActionError(operation, error) {
  const code = errorCodeOf(error)
  show(notice, describeError(operation, code, locale), 'error')
  if (code === 'entry_stale' || code === 'invalid_request') void controller.refresh({ manual: true })
}

async function runAction(key, operation, task) {
  const id = currentIds.get(key)
  if (!id || busyActions.has(key)) return
  busyActions.add(key)
  try {
    await task(id)
  } catch (error) {
    handleActionError(operation, error)
  } finally {
    busyActions.delete(key)
  }
}

function open(key) {
  return runAction(key, 'openInBrowser', async id => {
    await api.ports.openInBrowser(id)
    show(notice, text.opened)
  })
}

function end(key) {
  return runAction(key, 'terminate', async id => {
    const { result } = await api.ports.terminate(id)
    show(notice, describeResult(result, locale), result === 'still_listening' ? 'warning' : 'info')
    void controller.refresh({ manual: true })
  })
}

document.querySelector('#title').textContent = text.title
document.title = text.title
refreshButton.textContent = text.refresh
refreshButton.addEventListener('click', () => {
  show(notice, '')
  void controller.refresh({ manual: true })
})
document.addEventListener('visibilitychange', () => controller.visibilityChanged())
setInterval(updateAgo, 1000)

const applyMode = theme => { document.documentElement.style.colorScheme = theme.mode }
api.theme.onDidChange(applyMode)
api.theme.get().then(applyMode).catch(() => {})

updateAgo()
await controller.refresh()
