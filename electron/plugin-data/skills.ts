import * as fs from 'node:fs/promises'
import { constants } from 'node:fs'
import * as path from 'node:path'
import { isMap, parseDocument } from 'yaml'
import type { PluginSkill, PluginSkillAgent, PluginSkillPlace, PluginSkillResult } from '#shared/types/plugin-data.ts'
import type { AgentConfigDirKind, ResolvedAgentConfigDirs } from '../agent-config-dirs.ts'

const SKILL_FILE = 'SKILL.md'
const HEAD_BYTES = 8 * 1024
const NAME_MAX = 128
const DESCRIPTION_MAX = 1_024

export const SKILL_SCAN_LIMITS = Object.freeze({
  /** 每個根目錄各算，一個放滿檔案的技能不會擠掉別處的技能。 */
  directories: 5_000,
  entriesPerDirectory: 5_000,
  skills: 500,
  unread: 200,
  scanMs: 5_000,
  /** 底層的檔案操作沒辦法取消；超過這個時間就先回錯誤。 */
  answerMs: 10_000,
})

interface SkillReader {
  /** 技能資料夾在根目錄下的第幾層；0 是根目錄本身。 */
  depth: { min: number, max: number }
  requires: ReadonlyArray<'name' | 'description'>
  namedBy: 'folder' | 'front-matter'
}

/** 以真的工具逐項量過（Claude Code 2.1.357、Codex 0.180.0、Gemini CLI 0.74.1、OpenCode 1.19.6），和各家文件有出入。 */
const SKILL_READERS = {
  claude: { depth: { min: 1, max: 1 }, requires: ['description'], namedBy: 'folder' },
  codex: { depth: { min: 0, max: 6 }, requires: ['description'], namedBy: 'front-matter' },
  gemini: { depth: { min: 0, max: 1 }, requires: ['name', 'description'], namedBy: 'front-matter' },
  opencode: { depth: { min: 0, max: Infinity }, requires: ['name'], namedBy: 'front-matter' },
} as const satisfies Record<PluginSkillAgent, SkillReader>

interface SkillRoot {
  label: string
  path: string
  /** 會讀這裡的工具；hidden 是它在這裡看不看隱藏資料夾，同一個工具在不同位置可能不同。 */
  agents: Partial<Record<PluginSkillAgent, { hidden: boolean }>>
}

/** 同一個目錄只掃一次，讀得到它的工具取聯集。 */
export function skillRoots(homeDir: string, dirs: ResolvedAgentConfigDirs): SkillRoot[] {
  const all = { hidden: true }
  const visible = { hidden: false }
  const own = (kind: AgentConfigDirKind, homeLabel: string, envLabel: string, folder: string, agents: SkillRoot['agents']): SkillRoot[] => {
    const dir = dirs[kind]
    // 變數設了卻不能用時，不能說這個工具會讀預設位置。
    if (dir.ignored) return []
    return [{ label: `${dir.source === 'env' ? envLabel : homeLabel}/${folder}`, path: path.join(dir.path, folder), agents }]
  }
  const inHome = (folder: string, agents: SkillRoot['agents']): SkillRoot => ({
    label: `~/${folder}/skills`, path: path.join(homeDir, folder, 'skills'), agents,
  })
  const roots = [
    inHome('.agents', { codex: visible, gemini: visible, opencode: all }),
    // OpenCode 固定讀家目錄這一個，不看 CLAUDE_CONFIG_DIR。
    inHome('.claude', { opencode: all }),
    inHome('.gemini', { gemini: visible }),
    ...own('claude', '~/.claude', '$CLAUDE_CONFIG_DIR', 'skills', { claude: all }),
    ...own('codex', '~/.codex', '$CODEX_HOME', 'skills', { codex: visible }),
    ...['skill', 'skills'].flatMap(folder => own('opencode', '~/.config/opencode', '$XDG_CONFIG_HOME/opencode', folder, { opencode: visible })),
  ]
  const byPath = new Map<string, SkillRoot>()
  for (const root of roots) {
    const known = byPath.get(root.path)
    byPath.set(root.path, known ? { ...known, agents: { ...known.agents, ...root.agents } } : root)
  }
  return [...byPath.values()]
}

type FrontMatter = Partial<Record<'name' | 'description', string>>

const FRONT_MATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/
// 四個工具都接受沒加引號的冒號，標準 YAML 不接受。
const UNQUOTED_COLON = /^([\w-]+):[ \t]+([^\s"'[{|>&*!#%@`].*:[ \t].*)$/gm

/** null 代表寫法有問題，各工具的處理不一樣，不能替它們下結論。 */
export function parseSkillFrontMatter(text: string): FrontMatter | null {
  if (!text.replace(/^\ufeff/, '').startsWith('---')) return {}
  const body = FRONT_MATTER.exec(text)
  if (!body) return null
  const source = body[1] ?? ''
  const read = (yaml: string) => parseDocument(yaml, { logLevel: 'silent', prettyErrors: false })
  let document = read(source)
  if (document.errors.some(error => error.code === 'BLOCK_AS_IMPLICIT_KEY')) {
    document = read(source.replace(UNQUOTED_COLON, (_line, key: string, value: string) => `${key}: ${JSON.stringify(value.trimEnd())}`))
  }
  if (document.errors.length > 0 || (document.contents !== null && !isMap(document.contents))) return null
  const result: FrontMatter = {}
  for (const key of ['name', 'description'] as const) {
    let value: unknown
    try { value = document.get(key) ?? undefined } catch { return null }
    if (value === undefined) continue
    if (typeof value !== 'string') return null
    if (value.trim()) result[key] = value
  }
  return result
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\s]+/g
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/** 檔案是別人寫的，只保留能安全顯示的單行文字。 */
function displayText(value: string, max: number): string {
  const text = [...value.toWellFormed().replace(BIDI, '').replace(CONTROL, ' ').trim()]
  return text.length <= max ? text.join('') : `${text.slice(0, max - 1).join('')}…`
}

const isMissing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code ?? '')

/** 具名管道與裝置檔可能永遠讀不完，所以先確認是一般檔案，開啟時也不等待。 */
async function readHead(file: string): Promise<string | null> {
  if (!(await fs.stat(file)).isFile()) return null
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    if (!(await handle.stat()).isFile()) return null
    const buffer = Buffer.alloc(HEAD_BYTES)
    let length = 0
    while (length < HEAD_BYTES) {
      const { bytesRead } = await handle.read(buffer, length, HEAD_BYTES - length, length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    return buffer.toString('utf8', 0, length)
  } finally {
    await handle.close()
  }
}

interface Folder {
  segments: readonly string[]
  /** 從根目錄走到這裡經過的真實路徑，最後一個是自己；連結繞回其中之一就是循環。 */
  trail: readonly string[]
}

interface FoundSkill { parsed: FrontMatter, skill: PluginSkill }

interface Scan {
  skills: Map<string, FoundSkill | null>
  unread: PluginSkillPlace[]
  truncated: boolean
  expired(): boolean
}

function placeOf(root: SkillRoot, segments: readonly string[]): PluginSkillPlace {
  return { directory: root.label, path: displayText(segments.join('/'), DESCRIPTION_MAX) }
}

function reportUnread(scan: Scan, place: PluginSkillPlace): void {
  if (scan.unread.length < SKILL_SCAN_LIMITS.unread) scan.unread.push(place)
  else scan.truncated = true
}

function readersOf(root: SkillRoot): Array<{ agent: PluginSkillAgent, reader: SkillReader, seesHidden: boolean }> {
  return (Object.keys(root.agents) as PluginSkillAgent[]).map(agent => ({ agent, reader: SKILL_READERS[agent], seesHidden: root.agents[agent]!.hidden }))
}

function listedBy(root: SkillRoot, segments: readonly string[], parsed: FrontMatter, folder: string): PluginSkill['locations'][number]['agents'] {
  const hidden = segments.some(segment => segment.startsWith('.'))
  return readersOf(root).flatMap(({ agent, reader, seesHidden }) => {
    if (segments.length < reader.depth.min || segments.length > reader.depth.max || (hidden && !seesHidden)) return []
    if (reader.requires.some(key => !parsed[key])) return []
    return [{ agent, name: displayText(reader.namedBy === 'folder' ? folder : parsed.name ?? folder, NAME_MAX) }]
  })
}

async function addSkill(scan: Scan, root: SkillRoot, folder: Folder, isLink: boolean): Promise<void> {
  const place = placeOf(root, folder.segments)
  try {
    const logical = path.join(folder.trail.at(-1)!, SKILL_FILE)
    const file = isLink ? await fs.realpath(logical) : logical
    const folderName = folder.segments.at(-1) ?? path.basename(root.path)
    let found = scan.skills.get(file)
    if (found === undefined) {
      if (scan.skills.size >= SKILL_SCAN_LIMITS.skills) { scan.truncated = true; return }
      const head = await readHead(file)
      const parsed = head === null ? null : parseSkillFrontMatter(head)
      found = parsed && {
        parsed,
        skill: {
          name: displayText(parsed.name ?? path.basename(path.dirname(file)), NAME_MAX),
          description: parsed.description ? displayText(parsed.description, DESCRIPTION_MAX) : null,
          locations: [],
        },
      }
      scan.skills.set(file, found)
    }
    if (!found) return reportUnread(scan, place)
    found.skill.locations.push({ ...place, agents: listedBy(root, folder.segments, found.parsed, folderName) })
  } catch (error) {
    if (!isMissing(error)) reportUnread(scan, place)
  }
}

/** 廣度優先：額度用完時，留下的是工具一定讀得到的淺層。 */
async function scanRoot(scan: Scan, root: SkillRoot): Promise<void> {
  const readers = readersOf(root)
  const deepest = Math.max(...readers.map(({ reader }) => reader.depth.max))
  const seesHidden = readers.some(reader => reader.seesHidden)
  let queue: Folder[]
  try {
    queue = [{ segments: [], trail: [await fs.realpath(root.path)] }]
  } catch (error) {
    if (!isMissing(error)) reportUnread(scan, placeOf(root, []))
    return
  }
  for (let index = 0; index < queue.length; index += 1) {
    if (index >= SKILL_SCAN_LIMITS.directories || scan.expired()) { scan.truncated = true; return }
    const folder = queue[index]!
    const real = folder.trail.at(-1)!
    try {
      let entries = 0
      const links: string[] = []
      for await (const entry of await fs.opendir(real)) {
        if (++entries > SKILL_SCAN_LIMITS.entriesPerDirectory) { scan.truncated = true; break }
        if (entry.name === SKILL_FILE && !entry.isDirectory()) await addSkill(scan, root, folder, entry.isSymbolicLink())
        else if (folder.segments.length < deepest && (seesHidden || !entry.name.startsWith('.'))) {
          if (entry.isDirectory()) queue.push({ segments: [...folder.segments, entry.name], trail: [...folder.trail, path.join(real, entry.name)] })
          else if (entry.isSymbolicLink()) links.push(entry.name)
        }
      }
      for (const name of links) await followLink(scan, root, folder, name, queue)
    } catch (error) {
      if (!isMissing(error)) reportUnread(scan, placeOf(root, folder.segments))
    }
  }
}

async function followLink(scan: Scan, root: SkillRoot, folder: Folder, name: string, queue: Folder[]): Promise<void> {
  const segments = [...folder.segments, name]
  try {
    const target = await fs.realpath(path.join(folder.trail.at(-1)!, name))
    if (!folder.trail.includes(target) && (await fs.stat(target)).isDirectory()) queue.push({ segments, trail: [...folder.trail, target] })
  } catch (error) {
    // 斷掉或自己繞圈的連結，工具也讀不到。
    if (!isMissing(error) && (error as NodeJS.ErrnoException).code !== 'ELOOP') reportUnread(scan, placeOf(root, segments))
  }
}

export async function scanSkills(roots: readonly SkillRoot[], now: () => number = () => performance.now()): Promise<PluginSkillResult> {
  const startedAt = now()
  const scan: Scan = { skills: new Map(), unread: [], truncated: false, expired: () => now() - startedAt > SKILL_SCAN_LIMITS.scanMs }
  for (const root of roots) await scanRoot(scan, root)
  const skills = [...scan.skills.values()].flatMap(found => found ? [found.skill] : [])
  const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
  skills.sort((a, b) => order(a.name, b.name) || order(a.locations[0]!.path, b.locations[0]!.path))
  return { skills, unread: scan.unread, truncated: scan.truncated }
}

export interface PluginSkillReaderDeps {
  scan(): Promise<PluginSkillResult>
  logError(message: string, error: unknown): void
}

/**
 * 同時只有一次掃描，掃描裡同時只有一個檔案操作：斷線的網路磁碟最多占住一條檔案執行緒，
 * 不會隨呼叫次數增加。
 */
export function createPluginSkillReader({ scan, logError }: PluginSkillReaderDeps) {
  const unavailable = { ok: false as const, error: 'host_unavailable' as const }
  let running: Promise<PluginSkillResult | typeof unavailable> | null = null
  return {
    async list(): Promise<PluginSkillResult | typeof unavailable> {
      running ??= scan()
        .catch((error: unknown) => { logError('Skill scan failed', error); return unavailable })
        .finally(() => { running = null })
      const { promise: late, resolve } = Promise.withResolvers<typeof unavailable>()
      const timer = setTimeout(resolve, SKILL_SCAN_LIMITS.answerMs, unavailable)
      try { return await Promise.race([running, late]) } finally { clearTimeout(timer) }
    },
  }
}
