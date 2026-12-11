import { deepFreeze } from './freeze.ts'

export type LocalPortBind = 'loopback' | 'all' | 'other'
export type LocalPortVia = 'wsl' | 'container'
export type LocalPortPlatformSupport = 'stable' | 'experimental'

export interface PortInventoryEntry {
  port: number
  bind: LocalPortBind
  processName: string | null
  pid: number | null
  ownedByCurrentUser: boolean
  via: LocalPortVia | null
  startedAt: number | null
  knownService: string | null
  /** 只給宿主：該 pid 在此 port 有 IPv4 socket；只在 pid 已綁定的項目設定，不會交給插件。 */
  ipv4?: boolean
}

export interface PortInventorySnapshot {
  entries: PortInventoryEntry[]
  truncated: boolean
  capturedAt: number
  platformSupport: LocalPortPlatformSupport
}

export interface LocalPortEntry {
  /** 不透明 token，用來指定要開啟哪個項目；對其他插件與過期後都無效。 */
  id: string
  port: number
  bind: LocalPortBind
  processName: string | null
  pid: number | null
  ownedByCurrentUser: boolean
  via: LocalPortVia | null
  startedAt: number | null
  knownService: string | null
}

export interface LocalPortSnapshot {
  entries: LocalPortEntry[]
  truncated: boolean
  capturedAt: number
  platformSupport: LocalPortPlatformSupport
}

export interface LocalPortProcessRule {
  via?: LocalPortVia
  knownService?: string
  ports?: readonly number[]
}

export const LOCAL_PORT_PROCESS_REGISTRY: Readonly<Record<string, LocalPortProcessRule>> = deepFreeze({
  'wslrelay.exe': { via: 'wsl' },
  'wslhost.exe': { via: 'wsl' },
  'com.docker.backend': { via: 'container' },
  'com.docker.vpnkit': { via: 'container' },
  'docker desktop': { via: 'container' },
  orbstack: { via: 'container' },
  limactl: { via: 'container' },
  controlcenter: { knownService: 'airplay-receiver', ports: [5000, 7000] },
})

const REGISTRY_LOOKUP: ReadonlyMap<string, LocalPortProcessRule> = new Map(Object.entries(LOCAL_PORT_PROCESS_REGISTRY))

export function localPortProcessInfo(name: string, port: number): { via: LocalPortVia | null; knownService: string | null } {
  const rule = REGISTRY_LOOKUP.get(name.toLowerCase())
  if (!rule) return { via: null, knownService: null }
  const serviceApplies = rule.ports === undefined || rule.ports.includes(port)
  return { via: rule.via ?? null, knownService: serviceApplies ? rule.knownService ?? null : null }
}
