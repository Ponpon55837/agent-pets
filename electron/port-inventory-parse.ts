import type { LocalPortBind } from '../src/types/local-ports.ts'

export interface SocketRecord {
  pid: number | null
  name: string | null
  address: string
  port: number
}

export interface WindowsProcessEntry {
  startedAt: number | null
  logonId: string | null
  name: string
}

export interface WindowsProcessTable {
  self: string | null
  processes: Map<number, WindowsProcessEntry>
}

export interface ProcNetSocket {
  address: string
  port: number
  uid: number
  inode: number
}

export interface PsEntry {
  uid: number
  startedAt: number
  name: string | null
}

const MAX_NAME_CODE_POINTS = 64
const MAX_PORT = 65535
const WILDCARD_ADDRESSES: ReadonlySet<string> = new Set(['*', '0.0.0.0', '::'])
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/
const IPV4_MAPPED = /^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/
const MONTH_INDEX: Readonly<Record<string, number>> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 }
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})(?:\s+(.+?))?\s*$/
const WINDOWS_SELF_LINE = /^self\s*(\d*)\s*$/
const WINDOWS_PROCESS_LINE = /^(\d+) (\d+|-) (\d+|-) (.+)$/
const PROC_NET_LOCAL = /^([0-9A-Fa-f]{8}|[0-9A-Fa-f]{32}):([0-9A-Fa-f]{4})$/
const PROC_NET_STATE = /^[0-9A-Fa-f]{2}$/
const PROC_NET_LISTEN_STATE = '0A'

function parseInteger(text: string): number | null {
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

function parsePort(text: string): number | null {
  const value = parseInteger(text)
  return value !== null && value <= MAX_PORT ? value : null
}

function splitEndpoint(endpoint: string): { address: string; port: number } | null {
  const index = endpoint.lastIndexOf(':')
  if (index < 1) return null
  const port = parsePort(endpoint.slice(index + 1))
  return port === null ? null : { address: endpoint.slice(0, index), port }
}

function lines(stdout: string): string[] {
  return stdout.split(/\r?\n/)
}

export function classifyBind(address: string): LocalPortBind {
  const bare = address.trim().replace(/^\[(.*)\]$/, '$1').replace(/%.*$/, '').toLowerCase()
  if (WILDCARD_ADDRESSES.has(bare)) return 'all'
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare) || bare === '::1' || /^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare)) return 'loopback'
  return 'other'
}

export function isIpv4Address(address: string): boolean {
  const bare = address.trim().replace(/^\[(.*)\]$/, '$1').replace(/%.*$/, '').toLowerCase()
  return bare === '*' || IPV4_LITERAL.test(bare) || IPV4_MAPPED.test(bare)
}

export function sanitizeProcessName(raw: string): string | null {
  const cleaned = raw.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim()
  const base = cleaned.slice(Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\')) + 1)
  const name = Array.from(base).slice(0, MAX_NAME_CODE_POINTS).join('').trim()
  return name === '' ? null : name
}

export function parseLsof(stdout: string): SocketRecord[] {
  const records: SocketRecord[] = []
  let pid: number | null = null
  let name: string | null = null
  for (const line of lines(stdout)) {
    if (line === '') continue
    const value = line.slice(1)
    switch (line[0]) {
      case 'p': {
        pid = parseInteger(value)
        if (pid === null) throw new Error('invalid lsof pid line')
        name = null
        break
      }
      case 'c':
        name = value
        break
      case 'f':
        break
      case 'n': {
        const endpoint = pid === null ? null : splitEndpoint(value)
        if (!endpoint) throw new Error('invalid lsof name line')
        records.push({ pid, name, ...endpoint })
        break
      }
      default:
        throw new Error('unknown lsof field')
    }
  }
  return records
}

export function parseWindowsNetstat(stdout: string): SocketRecord[] {
  const records: SocketRecord[] = []
  for (const line of lines(stdout)) {
    const tokens = line.trim().split(/\s+/)
    if (tokens[0] !== 'TCP') continue
    const complete = tokens.length >= 5
    const local = complete ? splitEndpoint(tokens[1]!) : null
    const foreign = complete ? splitEndpoint(tokens[2]!) : null
    const pid = complete ? parseInteger(tokens.at(-1)!) : null
    if (!local || !foreign || pid === null) throw new Error('invalid netstat line')
    if (foreign.port === 0) records.push({ pid, name: null, ...local })
  }
  return records
}

export function parseWindowsProcesses(stdout: string): WindowsProcessTable {
  const processes = new Map<number, WindowsProcessEntry>()
  let self: string | null = null
  let selfSeen = false
  for (const line of lines(stdout)) {
    const selfMatch = WINDOWS_SELF_LINE.exec(line)
    if (selfMatch) {
      if (!selfSeen) {
        selfSeen = true
        self = selfMatch[1] === '' ? null : selfMatch[1]!
      }
      continue
    }
    const match = WINDOWS_PROCESS_LINE.exec(line)
    if (!match) continue
    const pid = parseInteger(match[1]!)
    if (pid === null) continue
    const startedAt = match[2] === '-' ? null : parseInteger(match[2]!)
    processes.set(pid, { startedAt, logonId: match[3] === '-' ? null : match[3]!, name: match[4]! })
  }
  return { self, processes }
}

export function parsePsProcesses(stdout: string): Map<number, PsEntry> {
  const result = new Map<number, PsEntry>()
  for (const line of lines(stdout)) {
    const match = PS_LINE.exec(line)
    if (!match) continue
    const month = MONTH_INDEX[match[3]!]
    if (month === undefined) continue
    const startedAt = Date.UTC(Number(match[8]), month, Number(match[4]), Number(match[5]), Number(match[6]), Number(match[7]))
    if (Number.isNaN(startedAt)) continue
    result.set(Number(match[1]), { uid: Number(match[2]), startedAt, name: match[9] ?? null })
  }
  return result
}

function wordBytes(hex: string): number[] {
  const bytes: number[] = []
  for (let index = 0; index < hex.length; index += 8) {
    for (let offset = 6; offset >= 0; offset -= 2) bytes.push(parseInt(hex.slice(index + offset, index + offset + 2), 16))
  }
  return bytes
}

function formatProcNetAddress(hex: string): string {
  const bytes = wordBytes(hex)
  if (bytes.length === 4) return bytes.join('.')
  const leadingZeros = bytes.slice(0, 10).every(byte => byte === 0)
  if (leadingZeros && bytes[10] === 0xff && bytes[11] === 0xff) return `::ffff:${bytes.slice(12).join('.')}`
  if (leadingZeros && bytes.slice(10, 15).every(byte => byte === 0)) {
    if (bytes[15] === 0) return '::'
    if (bytes[15] === 1) return '::1'
  }
  const groups: string[] = []
  for (let index = 0; index < 16; index += 2) groups.push(((bytes[index]! << 8) | bytes[index + 1]!).toString(16))
  return groups.join(':')
}

export function parseProcNetTcp(text: string): ProcNetSocket[] {
  const sockets: ProcNetSocket[] = []
  let firstLine = true
  for (const line of lines(text)) {
    const tokens = line.trim().split(/\s+/)
    if (tokens[0] === '') continue
    const isFirst = firstLine
    firstLine = false
    if (isFirst && tokens[0] === 'sl') continue
    const local = tokens.length >= 10 ? PROC_NET_LOCAL.exec(tokens[1]!) : null
    const state = tokens[3]
    const uid = parseInteger(tokens[7] ?? '')
    const inode = parseInteger(tokens[9] ?? '')
    if (!local || state === undefined || !PROC_NET_STATE.test(state) || uid === null || inode === null) throw new Error('invalid proc net line')
    if (state.toUpperCase() === PROC_NET_LISTEN_STATE) {
      sockets.push({ address: formatProcNetAddress(local[1]!), port: parseInt(local[2]!, 16), uid, inode })
    }
  }
  return sockets
}
