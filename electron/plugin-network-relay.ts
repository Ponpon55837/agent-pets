import { createServer, type IncomingMessage } from 'node:http'
import { connect, type Socket } from 'node:net'
import { connect as connectTls } from 'node:tls'
import type { Duplex } from 'node:stream'
import type { FixedProxy } from './plugin-session-egress.ts'

export interface ResolvedAddress { address: string; family: number }

export interface PluginNetworkRelay {
  readonly proxy: FixedProxy
  allow(host: string, route: RelayRoute): void
}

const CONNECT_TIMEOUT_MS = 30_000
const MAX_REPLY = 16 * 1024

/** 等 `size(已收到的位元組)` 說出完整長度，把多收到的放回去：那些已經屬於 TLS 連線。 */
function readReply(upstream: Socket, size: (received: Buffer) => number | null, done: (reply: Buffer | null) => void): void {
  let received = Buffer.alloc(0)
  const read = (chunk: Buffer): void => {
    received = Buffer.concat([received, chunk])
    const length = size(received)
    if ((length === null || received.length < length) && received.length < MAX_REPLY) return
    upstream.off('data', read)
    upstream.pause()
    if (length === null || received.length < length) return done(null)
    upstream.unshift(received.subarray(length))
    done(received.subarray(0, length))
  }
  upstream.on('data', read)
  upstream.resume()
}

type Handshake = (upstream: Socket, host: string, done: (accepted: boolean) => void) => void

const httpHandshake: Handshake = (upstream, host, done) => {
  readReply(upstream, received => {
    const end = received.indexOf('\r\n\r\n')
    return end < 0 ? null : end + 4
  }, reply => { done(reply !== null && /^HTTP\/1\.[01] 2\d\d\b/.test(reply.toString('latin1'))) })
  upstream.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`)
}

/** RFC 1928，不帶認證；主機名交給 proxy 解析。 */
const socksHandshake: Handshake = (upstream, host, done) => {
  const addressLength: Readonly<Record<number, (reply: Buffer) => number>> = { 1: () => 4, 3: reply => 1 + (reply[4] ?? 0), 4: () => 16 }
  readReply(upstream, () => 2, greeting => {
    if (greeting?.[0] !== 5 || greeting[1] !== 0) return done(false)
    readReply(upstream, reply => reply.length < 5 ? null : 4 + (addressLength[reply[3] ?? 0]?.(reply) ?? 0) + 2, reply => { done(reply?.[0] === 5 && reply[1] === 0) })
    const name = Buffer.from(host, 'latin1')
    upstream.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([443 >> 8, 443 & 0xff])]))
  })
  upstream.write(Buffer.from([5, 1, 0]))
}

/** Chromium `resolveProxy` 用的名稱；沒列出的種類（SOCKS4）不支援。 */
const PROXY_KINDS = {
  PROXY: { port: 80, tls: false, handshake: httpHandshake },
  HTTPS: { port: 443, tls: true, handshake: httpHandshake },
  SOCKS5: { port: 1080, tls: false, handshake: socksHandshake },
} as const satisfies Record<string, { port: number; tls: boolean; handshake: Handshake }>

type ProxyKind = keyof typeof PROXY_KINDS

/** 一個目的主機要怎麼連：直接連到檢查過的位址，或交給使用者系統設定的 proxy。 */
export type RelayRoute =
  | { via: 'DIRECT'; addresses: readonly ResolvedAddress[] }
  | { via: ProxyKind; host: string; port: number }

/** 只取第一個選擇；不支援時回傳 null，不可以改成直接連線繞過使用者的 proxy。 */
export function relayRoute(resolved: string, addresses: readonly ResolvedAddress[]): RelayRoute | null {
  const [kind = '', server = ''] = (resolved.split(';')[0] ?? '').trim().split(/\s+/)
  if (kind === 'DIRECT') return { via: 'DIRECT', addresses }
  if (!Object.hasOwn(PROXY_KINDS, kind) || !URL.canParse(`http://${server}`)) return null
  const via = kind as ProxyKind
  // 埠號另外讀：URL 會把 http 的預設埠 80 省略，分不出是沒寫還是就是 80。
  const port = Number(/:(\d+)$/.exec(server)?.[1] ?? PROXY_KINDS[via].port)
  return { via, host: new URL(`http://${server}`).hostname.replace(/^\[|\]$/g, ''), port }
}

function openRoute(route: RelayRoute, host: string): Socket {
  if (route.via === 'DIRECT') {
    // 位址由呼叫端查好並檢查過；這裡再查一次 DNS 就可能換成別的位址。
    const addresses = [...route.addresses]
    return connect({ host, port: 443, autoSelectFamily: true, lookup: (_host, _options, done) => { done(null, addresses) } })
  }
  const { host: proxyHost, port } = route
  return PROXY_KINDS[route.via].tls ? connectTls({ host: proxyHost, port, servername: proxyHost }) : connect({ host: proxyHost, port })
}

/**
 * 不變量：Chromium 不解析任何主機名（見 `NO_DNS_SWITCH`），插件的 HTTPS 只能經過這裡；
 * 而這裡只連到剛檢查過的位址，所以檢查與連線之間沒有第二次 DNS 查詢。
 */
export function createPluginNetworkRelay(): Promise<PluginNetworkRelay> {
  const routes = new Map<string, RelayRoute>()
  const server = createServer((_request, response) => { response.writeHead(403).end() })
  server.on('connect', (request: IncomingMessage, client: Duplex, early: Buffer) => {
    client.on('error', () => {})
    const host = /^([^:]+):443$/.exec(request.url ?? '')?.[1]?.toLowerCase()
    const route = host === undefined ? undefined : routes.get(host)
    if (host === undefined || !route) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    const upstream = openRoute(route, host)
    const timeout = setTimeout(() => upstream.destroy(), CONNECT_TIMEOUT_MS)
    upstream.on('error', () => {})
    upstream.on('close', () => { clearTimeout(timeout); client.destroy() })
    client.on('close', () => upstream.destroy())
    const join = (accepted: boolean): void => {
      clearTimeout(timeout)
      if (!accepted) {
        client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
        return
      }
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (early.length > 0) upstream.write(early)
      upstream.pipe(client)
      client.pipe(upstream)
    }
    const proxy = route.via === 'DIRECT' ? null : PROXY_KINDS[route.via]
    upstream.once(proxy?.tls ? 'secureConnect' : 'connect', () => {
      if (proxy) proxy.handshake(upstream, host, join)
      else join(true)
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      server.on('error', () => {})
      server.unref()
      const { port } = server.address() as { port: number }
      resolve({
        proxy: { mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' },
        allow: (host, route) => { routes.set(host.toLowerCase(), route) },
      })
    })
  })
}
