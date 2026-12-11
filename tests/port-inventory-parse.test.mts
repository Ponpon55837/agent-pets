import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyBind,
  parseLsof,
  parseProcNetTcp,
  parsePsProcesses,
  parseWindowsNetstat,
  parseWindowsProcesses,
  sanitizeProcessName,
} from '../electron/port-inventory-parse.ts'
import { LOCAL_PORT_PROCESS_REGISTRY, localPortProcessInfo } from '../src/types/local-ports.ts'

test('classifyBind separates loopback, wildcard and other addresses', () => {
  const cases: Array<[string, 'loopback' | 'all' | 'other']> = [
    ['*', 'all'],
    ['0.0.0.0', 'all'],
    ['::', 'all'],
    ['[::]', 'all'],
    ['127.0.0.1', 'loopback'],
    ['127.12.0.9', 'loopback'],
    ['[::1]', 'loopback'],
    ['::1', 'loopback'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['[::ffff:127.0.0.1]', 'loopback'],
    ['127.0.0.53%lo', 'loopback'],
    ['fe80::1%en0', 'other'],
    ['[fe80::1%en0]', 'other'],
    ['192.168.1.20', 'other'],
    ['128.0.0.1', 'other'],
    ['::ffff:10.0.0.1', 'other'],
  ]
  for (const [address, expected] of cases) assert.equal(classifyBind(address), expected, address)
})

test('sanitizeProcessName strips controls, bidi and zero-width characters, keeps the basename and caps length', () => {
  assert.equal(sanitizeProcessName('node'), 'node')
  assert.equal(sanitizeProcessName('  node  '), 'node')
  assert.equal(sanitizeProcessName('ab\u0000c\u001bd\u007fe'), 'abcde')
  assert.equal(sanitizeProcessName('good\u202Eexe.txt'), 'goodexe.txt')
  assert.equal(sanitizeProcessName('a\u200Bb\u200Dc\uFEFFd'), 'abcd')
  assert.equal(sanitizeProcessName('a\u2028b\u2029c'), 'abc')
  assert.equal(sanitizeProcessName('/usr/local/bin/node'), 'node')
  assert.equal(sanitizeProcessName('C:\\Program Files\\app\\server.exe'), 'server.exe')
  assert.equal(sanitizeProcessName('\u202E\u200B  '), null)
  assert.equal(sanitizeProcessName(''), null)
  assert.equal(sanitizeProcessName('/usr/bin/'), null)
  assert.equal(Array.from(sanitizeProcessName('x'.repeat(200)) ?? '').length, 64)
  assert.equal(Array.from(sanitizeProcessName('😀'.repeat(100)) ?? '').length, 64)
})

test('parseLsof reads pid, command and address:port records', () => {
  const stdout = [
    'p100',
    'cControlCenter',
    'f7',
    'n*:5000',
    'f8',
    'n*:7000',
    'p200',
    'cnode',
    'f21',
    'n127.0.0.1:5173',
    'f22',
    'n[::1]:5173',
    'f23',
    'n[fe80::1%lo0]:8080',
    '',
  ].join('\n')
  assert.deepEqual(parseLsof(stdout), [
    { pid: 100, name: 'ControlCenter', address: '*', port: 5000 },
    { pid: 100, name: 'ControlCenter', address: '*', port: 7000 },
    { pid: 200, name: 'node', address: '127.0.0.1', port: 5173 },
    { pid: 200, name: 'node', address: '[::1]', port: 5173 },
    { pid: 200, name: 'node', address: '[fe80::1%lo0]', port: 8080 },
  ])
})

test('parseLsof accepts empty output and rejects malformed lines', () => {
  assert.deepEqual(parseLsof(''), [])
  assert.deepEqual(parseLsof('\n'), [])
  assert.throws(() => parseLsof('p1\ncnode\nnnoport'))
  assert.throws(() => parseLsof('p1\ncnode\nn*:notaport'))
  assert.throws(() => parseLsof('p1\ncnode\nn*:70000'))
  assert.throws(() => parseLsof('pabc\ncnode\nn*:80'))
  assert.throws(() => parseLsof('n*:80'))
  assert.throws(() => parseLsof('p1\ncnode\nxsurprise'))
})

test('parseWindowsNetstat keeps only listening TCP rows from the real layout', () => {
  const stdout = [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1696',
    '  TCP    [::]:445               [::]:0                 LISTENING       4',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       9000',
    '  TCP    127.0.0.1:5173         127.0.0.1:50000        ESTABLISHED     9000',
    '  TCP    [::1]:49664            [::1]:50001            TIME_WAIT       0',
    '  UDP    0.0.0.0:5353           *:*                                    1234',
    '',
  ].join('\r\n')
  assert.deepEqual(parseWindowsNetstat(stdout), [
    { pid: 1696, name: null, address: '0.0.0.0', port: 135 },
    { pid: 4, name: null, address: '[::]', port: 445 },
    { pid: 9000, name: null, address: '127.0.0.1', port: 5173 },
  ])
})

test('parseWindowsNetstat ignores localized headers and rejects broken TCP rows', () => {
  assert.deepEqual(parseWindowsNetstat('使用中連線\n\n  協定    本機位址          外部位址        狀態           PID\n'), [])
  assert.throws(() => parseWindowsNetstat('  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING'))
  assert.throws(() => parseWindowsNetstat('  TCP    0.0.0.0:x   0.0.0.0:0   LISTENING   4'))
  assert.throws(() => parseWindowsNetstat('  TCP    0.0.0.0:135   0.0.0.0:0   LISTENING   pid'))
})

test('parseWindowsNetstat reads the pid from the last column when the localized state has spaces', () => {
  assert.deepEqual(parseWindowsNetstat('  TCP    0.0.0.0:135   0.0.0.0:0   EN ÉCOUTE   4'), [
    { pid: 4, name: null, address: '0.0.0.0', port: 135 },
  ])
})

test('parseWindowsProcesses reads self, start time, logon session and names with spaces or non-ASCII', () => {
  const stdout = [
    'self 999999',
    '4 1700000000000 997 System',
    '1696 1700000001234 999999 Program Files app.exe',
    '77 - - 中文 程序.exe',
    'not a line',
    'x 1 2 bad',
    '12 abc 5 bad',
    '99 1 2',
    'self 123',
    '',
  ].join('\r\n')
  const table = parseWindowsProcesses(stdout)
  assert.equal(table.self, '999999')
  assert.deepEqual(Array.from(table.processes), [
    [4, { startedAt: 1700000000000, logonId: '997', name: 'System' }],
    [1696, { startedAt: 1700000001234, logonId: '999999', name: 'Program Files app.exe' }],
    [77, { startedAt: null, logonId: null, name: '中文 程序.exe' }],
  ])
})

test('parseWindowsProcesses treats a missing or blank self line as no identity', () => {
  assert.equal(parseWindowsProcesses('4 1 2 a').self, null)
  assert.equal(parseWindowsProcesses('self \r\n4 1 2 a').self, null)
  assert.equal(parseWindowsProcesses('self x\n').self, null)
  assert.equal(parseWindowsProcesses('').processes.size, 0)
})

test('parseProcNetTcp decodes little-endian IPv4 and IPv6 listening sockets', () => {
  const header = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'
  const row = (index: number, local: string, state: string, uid: number, inode: number) =>
    `   ${index}: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  ${uid}        0 ${inode} 1 0000000000000000 100 0 0 10 0`
  const text = [
    header,
    row(0, '0100007F:1F90', '0A', 1000, 111),
    row(1, '00000000:0016', '0A', 0, 222),
    row(2, '00000000000000000000000001000000:1435', '0A', 1000, 333),
    row(3, '0000000000000000FFFF00000100007F:0050', '0A', 1000, 444),
    row(4, '0101A8C0:0BB8', '0A', 1000, 555),
    row(5, '00000000000000000000000000000000:01BB', '0A', 1000, 666),
    row(6, '000080FE00000000000000000100000A:1F91', '0A', 1000, 777),
    row(7, '0100007F:C000', '01', 1000, 888),
    row(8, '0100007F:C001', '06', 1000, 0),
    '',
  ].join('\n')
  assert.deepEqual(parseProcNetTcp(text), [
    { address: '127.0.0.1', port: 8080, uid: 1000, inode: 111 },
    { address: '0.0.0.0', port: 22, uid: 0, inode: 222 },
    { address: '::1', port: 5173, uid: 1000, inode: 333 },
    { address: '::ffff:127.0.0.1', port: 80, uid: 1000, inode: 444 },
    { address: '192.168.1.1', port: 3000, uid: 1000, inode: 555 },
    { address: '::', port: 443, uid: 1000, inode: 666 },
    { address: 'fe80:0:0:0:0:0:a00:1', port: 8081, uid: 1000, inode: 777 },
  ].map(item => item))
  assert.equal(classifyBind('fe80:0:0:0:0:0:a00:1'), 'other')
  assert.deepEqual(parseProcNetTcp(header + '\n'), [])
  assert.deepEqual(parseProcNetTcp(''), [])
})

test('parseProcNetTcp is strict about rows it cannot read', () => {
  const ok = '   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0'
  assert.equal(parseProcNetTcp(ok).length, 1)
  assert.throws(() => parseProcNetTcp('   0: nonsense'))
  assert.throws(() => parseProcNetTcp(ok.replace('0100007F:1F90', '0100007F:1F9')))
  assert.throws(() => parseProcNetTcp(ok.replace('0100007F', '01007F')))
  assert.throws(() => parseProcNetTcp(ok.replace(' 1000 ', ' x ')))
  assert.throws(() => parseProcNetTcp(ok.replace(' 111 ', ' y ')))
  assert.throws(() => parseProcNetTcp(ok.replace(' 0A ', ' ZZ ')))
  assert.throws(() => parseProcNetTcp(ok + '\nsl broken'))
})

test('parsePsProcesses reads uid and UTC start time and skips bad lines', () => {
  const stdout = [
    '    1     0 Thu Dec 11 13:56:56 2026',
    ' 1234   501 Thu Dec  1 09:05:07 2026',
    ' 4321   501 Thu Dec 11 13:56:56 2026 /Applications/Docker.app/Contents/MacOS/com.docker.backend',
    ' 4322   501 Thu Dec 11 13:56:56 2026 /Applications/Docker.app/Contents/MacOS/Docker Desktop',
    'garbage',
    ' 55 501 Thu Foo 11 13:56:56 2026',
    '',
  ].join('\n')
  const result = parsePsProcesses(stdout)
  assert.deepEqual(Array.from(result.keys()), [1, 1234, 4321, 4322])
  assert.deepEqual(result.get(1), { uid: 0, startedAt: Date.UTC(2026, 11, 11, 13, 56, 56), name: null })
  assert.deepEqual(result.get(1234), { uid: 501, startedAt: Date.UTC(2026, 11, 1, 9, 5, 7), name: null })
  assert.equal(result.get(4321)?.name, '/Applications/Docker.app/Contents/MacOS/com.docker.backend')
  assert.equal(result.get(4322)?.name, '/Applications/Docker.app/Contents/MacOS/Docker Desktop')
})

test('process registry is frozen and applies known services only to listed ports', () => {
  assert.ok(Object.isFrozen(LOCAL_PORT_PROCESS_REGISTRY))
  assert.ok(Object.isFrozen(LOCAL_PORT_PROCESS_REGISTRY.controlcenter))
  assert.ok(Object.isFrozen(LOCAL_PORT_PROCESS_REGISTRY.controlcenter?.ports))
  assert.deepEqual(localPortProcessInfo('ControlCenter', 5000), { via: null, knownService: 'airplay-receiver' })
  assert.deepEqual(localPortProcessInfo('ControlCenter', 8080), { via: null, knownService: null })
  assert.deepEqual(localPortProcessInfo('WSLRelay.exe', 3000), { via: 'wsl', knownService: null })
  assert.deepEqual(localPortProcessInfo('Docker Desktop', 3000), { via: 'container', knownService: null })
  assert.deepEqual(localPortProcessInfo('node', 3000), { via: null, knownService: null })
  assert.deepEqual(localPortProcessInfo('constructor', 3000), { via: null, knownService: null })
})
