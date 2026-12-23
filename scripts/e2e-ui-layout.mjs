#!/usr/bin/env node
// 只有真實版面與 DOM 才看得出來的回歸：對話框關閉後切換頁面，以及權限泡泡在空間不足時仍看得到指令。
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connectTarget, evaluateIn } from './lib/cdp.mjs'
import { createIsolatedApp, freePort, guard, sleep } from './lib/isolated-app.mjs'

const { DEPLOY_DIR_NAME, DEPLOY_FILES, LOCAL_WIRE_HEADERS, LOCAL_WIRE_HOST, LOCAL_WIRE_PATHS } =
  await import(pathToFileURL(resolve(import.meta.dirname, '..', 'shared/types/local-wire.ts')).href)

const HOOK_PORT_BASE = 28_830
const CLICK_GUARD_MS = 400
const HTML_LANG = { 'zh-TW': 'zh-TW', 'en-US': 'en' }
const checks = []
const app = createIsolatedApp()
const release = guard(() => app.close(), { watchdogMs: 120_000, onWatchdog: () => console.error('watchdog fired') })
const debugPort = await freePort()
const inspectPort = await freePort()
const run = app.start(['--offscreen', '--hook-port-base', String(HOOK_PORT_BASE), '--inspect-port', String(inspectPort), '--debug-port', String(debugPort)])
const isPet = target => target.type === 'page' && target.url === 'agent-pets://app/index.html'
const isPanel = target => target.type === 'page' && target.url.endsWith('index.html#panel')
const waitFor = (name, probe) => run.waitFor(name, () => Promise.resolve().then(probe).catch(() => null), { timeoutMs: 8_000 })

function check(name, ok, detail = '') {
  checks.push(Boolean(ok))
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`)
}

const KEY_CODES = { Escape: ['Escape', 27], y: ['KeyY', 89] }

async function pressKey(page, key) {
  const [code, windowsVirtualKeyCode] = KEY_CODES[key]
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode })
}

async function checkThemeEditor() {
  const panel = await connectTarget(debugPort, isPanel)
  const click = selector => panel.evaluate(`(() => { const button = document.querySelector(${JSON.stringify(selector)}); button?.click(); return Boolean(button) })()`)
  const shows = selector => waitFor(selector, () => panel.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)).then(() => true, () => false)
  // Vue 的錯誤交給 errorHandler 回報主程序，不會出現在 console。
  await panel.evaluate(`(() => {
    const config = document.querySelector('#app').__vue_app__.config, report = config.errorHandler
    window.vueErrors = []
    config.errorHandler = (error, ...rest) => { window.vueErrors.push(String(error)); report(error, ...rest) }
  })()`)
  const openSettings = () => panel.evaluate(`document.querySelector('.panel-header .header-more').parentElement.querySelectorAll(':scope > button')[0].click()`)

  for (const [how, close] of [['Escape', () => pressKey(panel, 'Escape')], ['the close button', () => click('.scrim .head button')]]) {
    await openSettings()
    await shows('.settings-layout')
    await shows('[data-testid="my-theme-new"]')
    await click('[data-testid="my-theme-new"]')
    check(`the theme editor opens (${how})`, await shows('[data-testid="panel-theme-editor"]'))
    check(`everything outside the editor is inert (${how})`, await panel.evaluate(`Boolean(document.querySelector('.panel-header').closest('[inert]') && !document.querySelector('.scrim').closest('[inert]'))`))
    await close()
    await waitFor('editor closed', () => panel.evaluate(`!document.querySelector('.scrim')`))
    check(`nothing stays inert after closing with ${how}`, await panel.evaluate(`!document.querySelector('[inert]')`))
    await click('.panel-header button')
    check(`Back shows the sessions after closing with ${how}`, await shows('.dashboard-nav'))
    await openSettings()
    check(`Settings open again after closing with ${how}`, await shows('.settings-layout'))
    await click('.panel-header button')
    await shows('.dashboard-nav')
  }
  const errors = await panel.evaluate('window.vueErrors')
  check('the panel reports no Vue error', errors.length === 0, errors[0]?.slice(0, 200))
  panel.close()
}

let requests = 0
const tokenPath = join(app.root, 'home', DEPLOY_DIR_NAME, DEPLOY_FILES.permissionToken)

async function post(path, body) {
  const response = await fetch(`http://${LOCAL_WIRE_HOST}:${HOOK_PORT_BASE + 1}${path}`, {
    method: 'POST', signal: AbortSignal.timeout(5_000),
    headers: { 'content-type': 'application/json', [LOCAL_WIRE_HEADERS.permissionToken]: readFileSync(tokenPath, 'utf8').trim() },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${path} refused: ${response.status} ${await response.text()}`)
}

async function ask(fields) {
  requests += 1
  const lookup = { source: fields.source ?? 'opencode-cli', instanceId: 'e2e', permissionId: `permission-${requests}`, nonce: String(requests).padStart(32, '0') }
  await post(LOCAL_WIRE_PATHS.permissionRequest, { ...lookup, sessionId: `session-${requests}`, scope: `scope-${requests}`, project: '/tmp/a-project-with-a-long-name', permission: 'bash', ...fields })
  return () => post(LOCAL_WIRE_PATHS.permissionResolved, lookup)
}

const COMMAND = 'pnpm exec vite build && rm -rf node_modules/.cache/some-long-directory'
const CASES = {
  'a short command': { source: 'claude', permission: 'Bash', detail: 'git status' },
  'an ordinary command': { source: 'claude', permission: 'Bash', detail: COMMAND },
  'a command that needs scrolling': { source: 'claude', permission: 'Bash', detail: `${COMMAND} && `.repeat(3).slice(0, 270) },
  'a command too long to allow': { source: 'claude', permission: 'Bash', detail: `${COMMAND} && `.repeat(9) },
  'a command of a tool with a long name': { source: 'claude', permission: 'mcp__github__create_pull_request_review_comment', detail: COMMAND },
  'a request with global shortcuts': { permission: 'read', title: COMMAND },
  'a command under a long title': { title: 'Remove the build output and every cached file before building the project again', patterns: [COMMAND] },
}

/** 短於這個長度的指令必須整段可見；更長的至少看得到第一行。 */
const FULLY_VISIBLE_CHARS = COMMAND.length

/** 指令與兩個按鈕都要在泡泡可見範圍內；捲動容器的裁切也算。 */
const MEASURE = `(() => {
  const bubble = document.querySelector('.permission-request')
  const text = bubble?.querySelector('.permission-details-code, .permission-details-summary')
  if (!text) return null
  const range = document.createRange()
  range.selectNodeContents(text)
  if (!text.matches('.permission-details-summary') || text.textContent.length > ${FULLY_VISIBLE_CHARS}) range.setEnd(text.firstChild, 1)
  const visible = rect => {
    let top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight)
    for (let node = text.parentElement; node; node = node.parentElement) {
      if (node.contains(bubble) || getComputedStyle(node).overflowY === 'visible') continue
      const box = node.getBoundingClientRect(); top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom)
    }
    return (bottom - top) / rect.height
  }
  const box = bubble.getBoundingClientRect()
  const body = bubble.querySelector('.permission-request-body')
  return {
    command: visible(range.getBoundingClientRect()),
    buttons: [...bubble.querySelectorAll('.permission-request-actions button')].every(button => {
      const rect = button.getBoundingClientRect()
      return button.scrollWidth <= button.clientWidth && rect.top >= box.top && rect.bottom <= box.bottom && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
    }),
    allow: !bubble.querySelector('.permission-button.allow').disabled,
    hint: getComputedStyle(bubble.querySelector('.permission-keyboard-hint')).display !== 'none',
    height: Math.round(box.height), body: body && [body.clientHeight, body.scrollHeight],
    reachable: !body || body.scrollHeight <= body.clientHeight || (body.scrollTop = 1e6, body.scrollTop + body.clientHeight >= body.scrollHeight - 1),
    ...(body && (body.scrollTop = 0, {})),
  }
})()`

async function checkPermissionBubble() {
  const pet = await connectTarget(debugPort, isPet)
  await waitFor('permission token', () => existsSync(tokenPath))
  await pet.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  for (const locale of ['zh-TW', 'en-US']) {
    await evaluateIn(debugPort, isPanel, `window.electronAPI.setDesktopPreferences({ locale: ${JSON.stringify(locale)}, claudePermissionRespondEnabled: true })`)
    await waitFor(`locale ${locale}`, () => pet.evaluate(`document.documentElement.lang === ${JSON.stringify(HTML_LANG[locale])}`))
    for (const [name, first] of Object.entries(CASES)) {
      for (const queued of [false, true]) {
        const settle = [await ask(first), ...(queued ? [await ask({ title: 'next' }), await ask({ title: 'last' })] : [])]
        await waitFor('bubble', () => pet.evaluate(`document.querySelector('.permission-request-queue')?.textContent.trim().endsWith('/${settle.length}')`))
        await sleep(CLICK_GUARD_MS)
        for (const keyboard of [false, true]) {
          await pet.evaluate(keyboard ? `document.querySelector('.permission-button.deny').focus()` : 'document.activeElement?.blur()')
          const seen = await pet.evaluate(MEASURE)
          check(`${locale}: ${name}${queued ? ', queued' : ''}${keyboard ? ', keyboard hint' : ''}`,
            seen && seen.command >= 0.99 && seen.buttons && seen.reachable && seen.hint === keyboard, JSON.stringify(seen))
        }
        if (queued) await checkQueueList(pet, locale)
        else await checkPanelCard(`${locale}: ${name}`)
        for (const done of settle.reverse()) await done()
        await waitFor('bubble gone', () => pet.evaluate(`!document.querySelector('.permission-request .permission-request-queue')`))
      }
    }
  }
  await checkLeavingBubble(pet)
  await checkAllowKeyBehindQueue(pet)
  pet.close()
  await checkCrashedPetPage()
}

async function checkCrashedPetPage() {
  await waitFor('no request left', async () => {
    for (let id = 1; id <= requests; id += 1) {
      await post(LOCAL_WIRE_PATHS.permissionResolved, { source: 'opencode-cli', instanceId: 'e2e', permissionId: `permission-${id}` }).catch(() => {})
    }
    return evaluateIn(debugPort, isPet, `!document.querySelector('.permission-request-queue')`)
  })
  await ask({ permission: 'read', title: 'crash' })
  const main = body => evaluateIn(inspectPort, () => true, `(() => { const { BrowserWindow, globalShortcut } = process.mainModule.require('electron'); ${body} })()`)
  const registered = () => main(`return globalShortcut.isRegistered('CommandOrControl+Shift+Y')`)
  if (!await waitFor('shortcut', registered).catch(() => false)) return console.log('SKIP shortcuts are taken on this machine, so a crash cannot be checked')
  // 頁面重新載入後會自己清掉回報，所以要在當掉的當下檢查。
  const kept = await main(`
    const { webContents } = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'agent-pets://app/index.html')
    return new Promise(resolve => {
      webContents.once('render-process-gone', () => setTimeout(() => resolve(globalShortcut.isRegistered('CommandOrControl+Shift+Y')), 20))
      webContents.forcefullyCrashRenderer()
    })`)
  check('a crashed pet page keeps no global shortcut', kept === false)
}

/** 第一筆在別處解決、泡泡正在離場時，點擊或按 Y 都不能答到還沒看到的下一筆。 */
async function checkLeavingBubble(pet) {
  for (const input of ['click', 'Y']) {
    const settle = [await ask({ permission: 'read', title: 'first' }), await ask({ permission: 'read', title: 'second' })]
    await waitFor('allow is ready', () => pet.evaluate(`!(document.querySelector('.permission-button.allow')?.disabled ?? true)`))
    check(`Deny takes the focus once it can be pressed (${input})`, await waitFor('focus', () => pet.evaluate(`document.activeElement?.matches('.permission-button.deny')`)).then(() => true, () => false))
    const { x, y } = await pet.evaluate(`(() => { const box = document.querySelector('.permission-button.allow').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })()`)
    if (input === 'click') await pet.evaluate('document.activeElement?.blur()')
    const leaving = pet.evaluate(`new Promise(resolve => {
      const look = () => document.querySelector('.toast-leave-active') ? resolve(true) : requestAnimationFrame(look)
      look()
    })`)
    await settle[0]()
    await leaving
    if (input === 'Y') await pressKey(pet, 'y')
    else for (const type of ['mousePressed', 'mouseReleased']) await pet.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    const next = await pet.evaluate(`(() => { const next = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('agent').permissionRequest; return [next?.description, next?.status] })()`)
    check(`${input} on a leaving bubble does not answer the next request`, next[0] === 'second' && next[1] === 'pending', JSON.stringify(next))
    await settle[1]()
    await waitFor('bubble gone', () => pet.evaluate(`!document.querySelector('.permission-request .permission-request-queue')`))
  }
}

async function checkAllowKeyBehindQueue(pet) {
  for (const title of ['first', 'second']) await ask({ permission: 'read', title })
  const position = total => pet.evaluate(`document.querySelector('.permission-request-queue')?.textContent.trim().endsWith('/${total}')`)
  await waitFor('two requests', () => position(2))
  await sleep(CLICK_GUARD_MS)
  // 被其他程式佔用時是 unavailable，一樣表示主程序有替這筆註冊過。
  const hotkey = () => pet.evaluate(`Boolean(document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('agent').permissionRequest?.hotkey)`)
  check('the shown request gets the global shortcuts', await waitFor('shortcuts', hotkey).then(() => true, () => false))
  await pet.evaluate(`(() => { const toggle = document.querySelector('.permission-queue-toggle'); toggle.focus(); toggle.click() })()`)
  check('the global shortcuts go away while the queue hides the request', await waitFor('no shortcuts', async () => !await hotkey()).then(() => true, () => false))
  await pressKey(pet, 'y')
  await sleep(CLICK_GUARD_MS)
  const deciding = () => pet.evaluate(`document.querySelector('.permission-request').classList.contains('deciding')`)
  check('Y allows nothing while the queue hides the request', await position(2) && !await deciding())
  await pet.evaluate(`document.querySelector('.permission-queue-toggle').click()`)
  await pressKey(pet, 'y')
  check('Y allows the request once it is shown again', await waitFor('decision', deciding).then(() => true, () => false))
}

async function checkPanelCard(name) {
  const seen = await waitFor('panel card', () => evaluateIn(debugPort, isPanel, `(() => {
    const region = document.querySelector('.inline-permission-details')
    if (!region) return null
    const box = region.getBoundingClientRect(), text = region.firstElementChild.getBoundingClientRect()
    const clipped = [...region.querySelectorAll('p, pre')].some(node => node.scrollHeight > node.clientHeight + 1 && getComputedStyle(node).overflowY !== 'auto')
    return { start: text.top >= box.top, clipped, reachable: region.scrollHeight <= region.clientHeight || getComputedStyle(region).overflowY === 'auto' }
  })()`)).catch(() => null)
  check(`${name}, panel card`, seen?.start && !seen.clipped && seen.reachable, JSON.stringify(seen))
}

async function checkQueueList(pet, locale) {
  const toggle = () => pet.evaluate(`document.querySelector('.permission-queue-toggle').click()`)
  await toggle()
  const open = await pet.evaluate(`(() => {
    const box = document.querySelector('.permission-request').getBoundingClientRect(), deny = document.querySelector('.permission-queue-deny').getBoundingClientRect()
    return { fits: deny.bottom <= box.bottom && deny.top >= box.top, allow: Boolean(document.querySelector('.permission-button.allow')) }
  })()`)
  check(`${locale}: the open queue fits and offers no Allow without the command`, open.fits && !open.allow, JSON.stringify(open))
  await toggle()
}

let failed = false
try {
  await run.ready({ timeoutMs: 60_000 })
  await waitFor('pet window', () => evaluateIn(debugPort, isPet, 'typeof window.electronAPI?.openPanel === "function"'))
  await evaluateIn(debugPort, isPet, 'window.electronAPI.openPanel(); true')
  await waitFor('panel', () => evaluateIn(debugPort, isPanel, `Boolean(document.querySelector('.dashboard-nav'))`))
  await checkThemeEditor()
  await checkPermissionBubble()
} catch (error) {
  failed = true
  console.error(error)
}
console.log(`${checks.filter(Boolean).length}/${checks.length} checks passed`)
if (failed || checks.includes(false)) console.error(run.logTail?.() ?? '')
app.close()
release()
process.exit(failed || checks.includes(false) ? 1 : 0)
