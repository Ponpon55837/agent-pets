import { net, session } from 'electron'
import { Readable } from 'node:stream'
import { createPluginNetworkRelay, relayRoute, type PluginNetworkRelay, type ResolvedAddress } from '../plugin-network-relay.ts'
import { applyProxy } from '../plugin-session-egress.ts'

let relayed: Promise<PluginNetworkRelay> | null = null

function relayFor(networkSession: Electron.Session): Promise<PluginNetworkRelay> {
  relayed ??= createPluginNetworkRelay().then(async relay => {
    await applyProxy(networkSession, relay.proxy)
    return relay
  })
  relayed.catch(() => { relayed = null })
  return relayed
}

/** 經過轉接端送出；`addresses` 是呼叫端剛檢查過的位址。 */
export async function requestPluginNetwork(
  networkSession: Electron.Session,
  url: string,
  init: RequestInit,
  addresses: readonly ResolvedAddress[],
): Promise<Response> {
  const relay = await relayFor(networkSession)
  // 使用者的系統 proxy 只有預設 session 知道：插件用的 session 已經指向轉接端。
  const route = relayRoute(await session.defaultSession.resolveProxy(url), addresses)
  if (!route) throw new Error('The system proxy type is not supported')
  relay.allow(new URL(url).hostname, route)
  return sendRequest(networkSession, url, init)
}

function sendRequest(networkSession: Electron.Session, url: string, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    const request = net.request({
      url,
      method: init.method ?? 'GET',
      headers,
      session: networkSession,
      useSessionCookies: false,
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
    })
    let settled = false
    const signal = init.signal
    let onAbort = () => {}
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      callback()
    }
    onAbort = () => {
      try { request.abort() } catch {}
      finish(() => reject(new Error('Plugin network request aborted')))
    }

    request.removeHeader('Cookie')
    request.removeHeader('Accept-Language')
    request.setHeader('User-Agent', 'AgentPetsPlugin/1')
    request.on('redirect', (status, _method, redirectUrl) => {
      try { request.abort() } catch {}
      finish(() => resolve(new Response(null, { status, headers: { location: redirectUrl } })))
    })
    request.on('response', response => {
      const responseHeaders = new Headers()
      for (const [name, rawValue] of Object.entries(response.headers)) {
        if (name.toLowerCase() === 'set-cookie' || name.toLowerCase() === 'set-cookie2') continue
        const values = Array.isArray(rawValue) ? rawValue : typeof rawValue === 'string' ? [rawValue] : []
        for (const value of values) {
          try { responseHeaders.append(name, value) } catch {}
        }
      }
      const status = response.statusCode || 200
      // Node's bundled declarations model IncomingMessage as a different Readable/ReadableStream version than Response accepts; at runtime IncomingMessage is a Node Readable and toWeb produces the corresponding web stream.
      const body = status === 204 || status === 205 || status === 304
        ? null
        : Readable.toWeb(response as unknown as Readable) as unknown as ReadableStream<Uint8Array>
      try {
        const result = new Response(body, { status, headers: responseHeaders })
        finish(() => resolve(result))
      } catch (error) {
        finish(() => reject(error))
      }
    })
    request.on('error', error => finish(() => reject(error)))
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (typeof init.body === 'string') request.write(init.body)
    request.end()
  })
}
