import { readFileSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import { parseProcBootTime, parseProcNetTcp, parseProcStatStartTicks, procStartedAtMs } from '../port-inventory-parse.ts'
import { recheckTarget } from './posix.ts'
import { strictParse, unavailable } from './tools.ts'
import type { CaptureContext, CaptureResult, CapturedSocket, PortInventoryProcFs, PortPlatform, ProcessInfo, ReadProcessIdentity } from './types.ts'

// comm 是執行緒名稱，程序可自行改寫（Node 會改成 MainThread）；exe 由核心維護，執行檔被刪除時附加此後綴。
const DELETED_EXE_SUFFIX = / \(deleted\)$/
const SOCKET_LINK = /^socket:\[(\d+)\]$/

export const DEFAULT_PROC_FS: PortInventoryProcFs = {
  readFile: target => fsPromises.readFile(target, 'utf8'),
  readdir: target => fsPromises.readdir(target),
  readlink: target => fsPromises.readlink(target),
}

async function readOptional(read: () => Promise<string>): Promise<string | null> {
  try {
    return await read()
  } catch {
    return null
  }
}

async function socketInodePids(procFs: PortInventoryProcFs, inodes: ReadonlySet<number>): Promise<Map<number, Set<number>>> {
  const owners = new Map<number, Set<number>>()
  const names = await procFs.readdir('/proc').catch(() => [] as string[])
  await Promise.all(names.filter(name => /^\d+$/.test(name)).map(async name => {
    const pid = Number(name)
    const fds = await procFs.readdir(`/proc/${name}/fd`).catch(() => [] as string[])
    await Promise.all(fds.map(async fd => {
      const link = await readOptional(() => procFs.readlink(`/proc/${name}/fd/${fd}`))
      const inode = link === null ? null : SOCKET_LINK.exec(link)?.[1]
      if (inode === null || inode === undefined || !inodes.has(Number(inode))) return
      const holders = owners.get(Number(inode)) ?? new Set<number>()
      holders.add(pid)
      owners.set(Number(inode), holders)
    }))
  }))
  return owners
}

async function captureLinux(context: CaptureContext): Promise<CaptureResult> {
  const tcp = await context.procFs.readFile('/proc/net/tcp').catch(() => {
    throw unavailable()
  })
  const tcp6 = await readOptional(() => context.procFs.readFile('/proc/net/tcp6'))
  const listening = [...strictParse(parseProcNetTcp, tcp), ...(tcp6 === null ? [] : strictParse(parseProcNetTcp, tcp6))]
  const mine = listening.filter(socket => context.currentUid !== null && socket.uid === context.currentUid)
  const owners = mine.length === 0 ? new Map<number, Set<number>>() : await socketInodePids(context.procFs, new Set(mine.map(socket => socket.inode)))
  const pids = new Set<number>()
  for (const socket of mine) for (const pid of owners.get(socket.inode) ?? []) pids.add(pid)
  const bootTime = pids.size === 0 ? null : parseProcBootTime(await readOptional(() => context.procFs.readFile('/proc/stat')) ?? '')
  const processes = new Map<number, ProcessInfo>()
  await Promise.all(Array.from(pids).map(async pid => {
    const exe = await readOptional(() => context.procFs.readlink(`/proc/${pid}/exe`))
    const ticks = bootTime === null ? null : parseProcStatStartTicks(await readOptional(() => context.procFs.readFile(`/proc/${pid}/stat`)) ?? '')
    const path = exe === null ? null : exe.replace(DELETED_EXE_SUFFIX, '')
    processes.set(pid, { owned: true, name: path, startedAt: bootTime === null || ticks === null ? null : procStartedAtMs(bootTime, ticks), path })
  }))
  const sockets: CapturedSocket[] = []
  for (const socket of listening) {
    const holders = socket.uid === context.currentUid ? Array.from(owners.get(socket.inode) ?? []).sort((a, b) => a - b) : []
    if (holders.length === 0) sockets.push({ pid: null, name: null, address: socket.address, port: socket.port, ownedHint: false })
    for (const pid of holders) sockets.push({ pid, name: null, address: socket.address, port: socket.port, ownedHint: true })
  }
  return { sockets, processes }
}

// 同步讀取，讀取與 kill 之間不讓出事件迴圈。
const readProcIdentity: ReadProcessIdentity = pid => {
  try {
    const boot = parseProcBootTime(readFileSync('/proc/stat', 'utf8'))
    const ticks = parseProcStatStartTicks(readFileSync(`/proc/${pid}/stat`, 'utf8'))
    return boot === null || ticks === null ? null : procStartedAtMs(boot, ticks)
  } catch { return null }
}

export const LINUX_PLATFORM: PortPlatform = {
  support: 'experimental',
  capture: captureLinux,
  processTarget: (deps, pid, startedAt) => recheckTarget(deps.readIdentity ?? readProcIdentity, deps.kill, pid, startedAt),
}
