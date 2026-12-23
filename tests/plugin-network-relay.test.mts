// 真實的 socket：轉接端只連到檢查過的位址，並能經過三種系統 proxy。
import assert from 'node:assert/strict'
import net, { type AddressInfo, type Socket } from 'node:net'
import test, { type TestContext } from 'node:test'
import { createPluginNetworkRelay, relayRoute, type RelayRoute } from '../electron/plugin-network-relay.ts'

const HOST = 'api.example.com'
const ADDRESSES = [{ address: '93.184.216.34', family: 4 }]

async function listen(t: TestContext, onSocket: (socket: Socket) => void): Promise<number> {
  const sockets = new Set<Socket>()
  const server = net.createServer(socket => { sockets.add(socket); socket.on('error', () => {}); onSocket(socket) })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close() })
  return (server.address() as AddressInfo).port
}

/** 送出 CONNECT，成功後再送一段資料；回傳對方收到與回覆的全部內容。 */
async function tunnel(t: TestContext, target: string, route?: RelayRoute): Promise<string> {
  const relay = await createPluginNetworkRelay()
  if (route) relay.allow(HOST.toUpperCase(), route)
  const socket = net.connect(Number(new URL(relay.proxy.proxyRules).port), '127.0.0.1')
  t.after(() => socket.destroy())
  return new Promise(resolve => {
    let text = ''
    let greeted = false
    socket.on('data', chunk => {
      text += String(chunk)
      if (!greeted && text.includes(' 200 ')) { greeted = true; socket.write('hello') }
      if (text.endsWith('echo:hello')) resolve(text)
    })
    socket.on('error', () => {})
    socket.on('close', () => resolve(text))
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`)
  })
}

const echo = (socket: Socket) => { socket.on('data', chunk => socket.write(`echo:${String(chunk)}`)) }

test('a host nobody checked, another port and a plain request are refused', async t => {
  const route: RelayRoute = { via: 'DIRECT', addresses: ADDRESSES }
  assert.match(await tunnel(t, `${HOST}:443`), /^HTTP\/1\.1 403/)
  assert.match(await tunnel(t, `${HOST}:80`, route), /^HTTP\/1\.1 403/)
  assert.match(await tunnel(t, 'other.example.com:443', route), /^HTTP\/1\.1 403/)
})

test('a direct route connects to the checked addresses and never looks the name up again', async t => {
  const original = net.Socket.prototype.connect
  const looked: unknown[] = []
  t.mock.method(net.Socket.prototype, 'connect', function (this: Socket, ...args: unknown[]) {
    const options = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string; lookup?: (host: string, options: object, done: (error: unknown, addresses: unknown) => void) => void }
    if (options.host === HOST) {
      options.lookup!(HOST, {}, (_error, addresses) => { looked.push(addresses) })
      this.destroy()
      return this
    }
    return Reflect.apply(original, this, args) as Socket
  })
  assert.equal(await tunnel(t, `${HOST}:443`, { via: 'DIRECT', addresses: ADDRESSES }), '')
  assert.deepEqual(looked, [ADDRESSES])
})

test('an HTTP proxy is asked for the host name, and bytes sent with its reply are kept', async t => {
  const seen: string[] = []
  const port = await listen(t, socket => {
    socket.once('data', chunk => {
      seen.push(String(chunk))
      socket.write('HTTP/1.1 200 OK\r\nX: y\r\n\r\nearly-')
      echo(socket)
    })
  })
  assert.match(await tunnel(t, `${HOST}:443`, { via: 'PROXY', host: '127.0.0.1', port }), /200 Connection Established\r\n\r\n.*early-/s)
  assert.deepEqual(seen, [`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`])
})

test('a SOCKS5 proxy is asked for the host name, even when its replies arrive byte by byte', async t => {
  const seen: Buffer[] = []
  const drip = async (socket: Socket, bytes: number[]) => {
    for (const byte of bytes) { socket.write(Buffer.from([byte])); await new Promise(resolve => setTimeout(resolve, 2)) }
  }
  const port = await listen(t, socket => {
    socket.once('data', greeting => {
      seen.push(greeting)
      void drip(socket, [5, 0])
      socket.once('data', request => {
        seen.push(request)
        void drip(socket, [5, 0, 0, 3, 2, 97, 98, 1, 187]).then(() => echo(socket))
      })
    })
  })
  assert.match(await tunnel(t, `${HOST}:443`, { via: 'SOCKS5', host: '127.0.0.1', port }), /200 Connection Established\r\n\r\necho:hello$/)
  assert.deepEqual(seen.map(bytes => [...bytes]), [[5, 1, 0], [5, 1, 0, 3, HOST.length, ...Buffer.from(HOST), 1, 187]])
})

test('a proxy that refuses, talks nonsense or hangs up never yields a tunnel', async t => {
  const replies: Array<[RelayRoute['via'], Buffer | string]> = [
    ['PROXY', 'HTTP/1.1 407 Auth\r\n\r\n'], ['PROXY', 'x'.repeat(20_000)], ['SOCKS5', Buffer.from([5, 255])], ['SOCKS5', Buffer.from([4, 0])],
  ]
  for (const [via, reply] of replies) {
    const port = await listen(t, socket => { socket.once('data', () => socket.write(reply)) })
    assert.match(await tunnel(t, `${HOST}:443`, { via, host: '127.0.0.1', port } as RelayRoute), /^HTTP\/1\.1 502/)
  }
  const port = await listen(t, socket => { socket.destroy() })
  assert.equal(await tunnel(t, `${HOST}:443`, { via: 'PROXY', host: '127.0.0.1', port }), '')
})

test('the system proxy answer decides the route, and an unsupported kind never becomes a direct connection', () => {
  assert.deepEqual(relayRoute('DIRECT', ADDRESSES), { via: 'DIRECT', addresses: ADDRESSES })
  assert.deepEqual(relayRoute('PROXY corp.example:8080; DIRECT', ADDRESSES), { via: 'PROXY', host: 'corp.example', port: 8080 })
  assert.deepEqual(relayRoute('PROXY corp.example:80', ADDRESSES), { via: 'PROXY', host: 'corp.example', port: 80 })
  assert.deepEqual(relayRoute('HTTPS corp.example:80', ADDRESSES), { via: 'HTTPS', host: 'corp.example', port: 80 })
  assert.deepEqual(relayRoute('SOCKS5 [::1]:1080', ADDRESSES), { via: 'SOCKS5', host: '::1', port: 1080 })
  for (const answer of ['SOCKS 127.0.0.1:1080', 'QUIC a:1', '', 'PROXY', 'constructor a:1']) assert.equal(relayRoute(answer, ADDRESSES), null, answer)
})
