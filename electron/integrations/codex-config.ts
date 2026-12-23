import { ConfigRefusedError } from '../safe-config-write.ts'

// 全是字串進字串出的 Codex 格式規則；讀寫檔在 codex.ts。

// TOML has no parser dependency here, so the single key is patched line by line.

export function enableCodexHooksFeatureText(existing: string): { content: string, added: boolean } {
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  const lines = existing
    .split(/\r?\n/)
    .filter(line => !/^\s*codex_hooks\s*=/.test(line))
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()

  const featuresIndex = lines.findIndex(line => /^\s*\[features\]\s*$/.test(line))
  let added = false

  if (featuresIndex === -1) {
    if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push('[features]')
    lines.push('hooks = true')
    added = true
  } else {
    let insertIndex = featuresIndex + 1
    let hooksIndex = -1
    for (let i = featuresIndex + 1; i < lines.length; i++) {
      if (/^\s*\[/.test(lines[i])) break
      insertIndex = i + 1
      if (/^\s*hooks\s*=/.test(lines[i])) hooksIndex = i
    }
    if (hooksIndex === -1) {
      lines.splice(insertIndex, 0, 'hooks = true')
      added = true
    } else {
      lines[hooksIndex] = 'hooks = true'
    }
  }

  return { content: lines.join(eol).replace(/(\r?\n)*$/, eol), added }
}

export function disableCodexHooksFeatureText(existing: string): string {
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  const lines = existing.split(/\r?\n/)
  const featuresIndex = lines.findIndex(line => /^\s*\[features\]\s*$/.test(line))
  if (featuresIndex === -1) return existing
  let end = featuresIndex + 1
  while (end < lines.length && !/^\s*\[/.test(lines[end])) end += 1
  const body = lines.slice(featuresIndex + 1, end)
  const kept = body.filter(line => !/^\s*hooks\s*=\s*true\s*(#.*)?$/.test(line))
  if (kept.length === body.length) return existing
  const meaningful = kept.some(line => line.trim() !== '')
  const next = meaningful
    ? [...lines.slice(0, featuresIndex + 1), ...kept, ...lines.slice(end)]
    : [...lines.slice(0, featuresIndex), ...lines.slice(end)]
  const joined = next.join(eol).replace(/(\r?\n){3,}/g, `${eol}${eol}`)
  return joined.trim() === '' ? '' : joined.replace(/(\r?\n)*$/, eol)
}

export function isCodexHooksFeatureEnabled(config: string | null): boolean {
  if (!config) return false
  const lines = config.split(/\r?\n/)
  const start = lines.findIndex(line => /^\s*\[features\]\s*$/.test(line))
  if (start < 0) return false
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i]!)) break
    const match = /^\s*hooks\s*=\s*(true|false)\s*(#.*)?$/.exec(lines[i]!)
    if (match) return match[1] === 'true'
  }
  return false
}

// 不需任何引號、在 cmd.exe 與 PowerShell 都會被解析成同一個路徑的字元集。
const WINDOWS_BARE_PATH = /^[A-Za-z0-9_.:\\-]+$/
// Paths that cannot be quoted safely (newline/NUL everywhere; `"`, `%`, `$` and backtick on Windows) are refused with ConfigRefusedError.
// Windows 的 Codex 用 PowerShell 執行 hook：`"C:\...\agent-hook.cmd" codex` 是語法錯誤，hook 會被靜默略過，
// 所以一般路徑不加引號（也與舊版安裝相同，不會讓 Codex 的 hook 信任失效）；含空白或非 ASCII 的路徑才經由 `cmd /d /c "..."`。
export function codexHookCommand(options: { isWindows: boolean, nodeBin: string, hookScript: string, wrapper: string }): string {
  const refuse = (value: string, pattern: RegExp) => {
    if (pattern.test(value)) {
      throw new ConfigRefusedError('unsafe', value, 'A path contains characters that cannot be quoted safely in a hook command; Agent Pets did not modify the hook configuration.')
    }
  }
  if (options.isWindows) {
    // `$` 與反引號在 PowerShell 雙引號字串內會被展開，`%` 會被 cmd.exe 展開。
    refuse(options.wrapper, /["%$`\r\n\0]/)
    if (WINDOWS_BARE_PATH.test(options.wrapper)) return `${options.wrapper} codex`
    return `cmd /d /c "${options.wrapper}" codex`
  }
  const quote = (value: string) => {
    refuse(value, /[\r\n\0]/)
    return `'${value.replace(/'/g, `'\\''`)}'`
  }
  return `${quote(options.nodeBin)} ${quote(options.hookScript)} codex`
}
