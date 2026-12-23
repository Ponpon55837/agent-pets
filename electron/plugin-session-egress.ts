import { createServer } from 'node:net'

/**
 * proxy 只管連線：dns-prefetch、TURN 與 ICE candidate 的主機名會先交給 Chromium 查 DNS，插件頁面能把資料編在裡面送出去。
 * 所以整個 Chromium 都不查主機名；app 自己的頁面只用自訂協定與本機開發伺服器，插件的連線由 `plugin-network-relay.ts` 代查。
 * 必須在 app ready 之前設定。
 */
export const NO_DNS_SWITCH = { name: 'host-resolver-rules', value: 'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1' } as const

export interface FixedProxy {
  readonly mode: 'fixed_servers'
  readonly proxyRules: string
  readonly proxyBypassRules: '<-loopback>'
}

// WebRTC 的 STUN/TURN 與 WebTransport 不經過 webRequest：關掉非 proxy 的 UDP，再把其餘連線導向宿主自己持有的接收端；<-loopback> 取消 loopback 直連例外。
// 插件只透過 agent-pets:// 自訂協定載入檔案，這條路不走 proxy，所以不受影響。
export const PLUGIN_WEBRTC_IP_HANDLING_POLICY = 'disable_non_proxied_udp'

export interface ProxiedSession {
  setProxy: (config: FixedProxy) => Promise<void>
  resolveProxy: (url: string) => Promise<string>
}

const PROXY_WAIT_MS = 5_000
const PROXY_POLL_MS = 10

/** `setProxy` 回傳時網路程序不一定收到了，緊接著的請求仍可能直連；要問得到這個 proxy 才算生效。 */
export async function applyProxy(session: ProxiedSession, proxy: FixedProxy): Promise<void> {
  await session.setProxy(proxy)
  const wanted = `PROXY ${new URL(proxy.proxyRules).host}`
  for (let waited = 0; await session.resolveProxy('https://proxy-check.invalid/') !== wanted; waited += PROXY_POLL_MS) {
    if (waited >= PROXY_WAIT_MS) throw new Error('Session proxy is not active')
    await new Promise(resolve => setTimeout(resolve, PROXY_POLL_MS))
  }
}

let sink: Promise<FixedProxy> | null = null

// 不變量：proxy 指向的 port 由本程序持有到結束，只接受連線就立刻關掉；沒有其他程式能在同一個 port 提供 proxy 服務，與「某個固定 port 連不上」的假設無關。
export function pluginNoEgressProxy(): Promise<FixedProxy> {
  sink ??= new Promise<FixedProxy>((resolve, reject) => {
    const server = createServer(socket => socket.destroy())
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('no-egress sink has no port'))
      server.removeListener('error', reject)
      server.on('error', () => {})
      server.unref()
      resolve({ mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${address.port}`, proxyBypassRules: '<-loopback>' })
    })
  })
  sink.catch(() => { sink = null })
  return sink
}
