import { createPathPicker } from '../electron/ipc/path-picker.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { IPC } from '#shared/ipc/contract.ts'
import { createPetAssetIpc, type PetAssetIpcDependencies } from '../electron/ipc/pet-assets.ts'
import { fakeBrowserWindow } from './support/fake-electron.mts'
import { createFakeIpcMain } from './support/fake-ipc.mts'
import { registerIpc } from '../electron/ipc/register.ts'
import { ipcWindows, trustedIpcEvent } from './support/ipc-harness.mts'

test('pet asset IPC uses injected paths, archive helpers, and renderer sender checks', async () => {
  const { ipcMain, handlers } = createFakeIpcMain()
  const createdDirectories: string[] = []
  const writtenFiles: Array<{ path: string; contents: string }> = []
  const removedDirectories: string[] = []
  const panelWindow = fakeBrowserWindow({ isDestroyed: () => false })
  const commits: unknown[] = []
  const cancels: unknown[] = []
  const fakeFs = {
    lstat: async (path: string) => ({
      isFile: () => !path.endsWith('/custom/safe-pet'),
      isDirectory: () => path.endsWith('/custom/safe-pet'),
      isSymbolicLink: () => false,
      size: 10,
    }),
    readFile: async () => '{"id":"safe-pet"}',
    writeFile: async () => undefined,
    rm: async (path: string) => { removedDirectories.push(path) },
  }
  const deps: PetAssetIpcDependencies = {
    getPanelWindow: () => panelWindow,
    getPetWindow: () => null,
    paths: createPathPicker({
      isOpen: () => false,
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    }),
    customPetsRoot: () => 'test-pets-root',
    safeJoin: (base, ...parts) => base.includes('..') || parts.some(part => part.includes('..'))
      ? null
      : [base, ...parts].join('/'),
    sanitizePetId: value => typeof value === 'string' && /^[a-z0-9-]{1,64}$/.test(value) ? value : null,
    ensureDir: path => { createdDirectories.push(path) },
    writeFileEnsured: (path, contents) => { writtenFiles.push({ path, contents: typeof contents === 'string' ? contents : Buffer.from(contents).toString() }) },
    parsePetBehaviorManifest: () => undefined,
    isSupportedRasterImage: () => false,
    petImport: {
      stage: async () => { throw new Error('not staged in this test') },
      commit: async (token, decision, expectedState) => {
        commits.push({ token, decision, expectedState })
        return { ok: true, id: 'safe-pet', displayName: 'Sample' }
      },
      cancel: async token => { cancels.push(token); return true },
    },
    // Stats 與 fs/promises 的多載簽章太大，這裡只實作 IPC 層實際呼叫的成員與欄位。
    fs: fakeFs as unknown as PetAssetIpcDependencies['fs'],
    path: {
      basename: value => value.split('/').at(-1) ?? '',
      join: (...parts) => parts.join('/'),
    },
    customPetDescription: () => 'Custom pet',
    maxPetZipBytes: 10,
    maxPetZipEntries: 10,
    maxPetUncompressedBytes: 10,
    maxPetJsonBytes: 10,
    maxPetImageBytes: 10,
  }

  registerIpc(ipcMain, ipcWindows, { petAssets: createPetAssetIpc(deps) })
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(trustedIpcEvent(channel), ...args)
  assert.deepEqual([...handlers.keys()], [
    IPC.petAssets.addCustomPet.channel,
    IPC.petAssets.renameCustomPet.channel,
    IPC.petAssets.removeCustomPet.channel,
    IPC.petAssets.getCustomPetSprite.channel,
    IPC.petAssets.prepareImportPetZip.channel,
    IPC.petAssets.commitImportPetZip.channel,
    IPC.petAssets.cancelImportPetZip.channel,
    IPC.petAssets.importPetSprite.channel,
  ])

  assert.equal(await invoke(IPC.petAssets.addCustomPet.channel, { id: '../escape' }), false)
  assert.equal(await invoke(IPC.petAssets.addCustomPet.channel, { id: 'safe-pet', displayName: 'Sample' }), true)
  assert.deepEqual(createdDirectories, ['test-pets-root/custom/safe-pet'])
  assert.deepEqual(writtenFiles, [{
    path: 'test-pets-root/custom/safe-pet/pet.json',
    contents: JSON.stringify({
      id: 'safe-pet',
      displayName: 'Sample',
      description: 'Custom pet',
      spritesheetPath: 'spritesheet.webp',
      spriteVersionNumber: 2,
      kind: 'person',
    }, null, 2),
  }])
  assert.equal(await invoke(IPC.petAssets.getCustomPetSprite.channel, 'safe-pet'), 'agent-pets://custom/safe-pet/spritesheet.webp')
  assert.equal(await invoke(IPC.petAssets.removeCustomPet.channel, 'safe-pet'), true)
  assert.deepEqual(removedDirectories, ['test-pets-root/custom/safe-pet'])
  assert.deepEqual(await invoke(IPC.petAssets.prepareImportPetZip.channel), { ok: false, error: 'cancelled' })
  const token = 'a'.repeat(32)
  assert.equal((await invoke(IPC.petAssets.commitImportPetZip.channel, '../x', 'install', 's') as { ok: boolean }).ok, false)
  assert.equal(await invoke(IPC.petAssets.cancelImportPetZip.channel, { token }), false)
  assert.deepEqual(commits, [])
  assert.deepEqual(await invoke(IPC.petAssets.commitImportPetZip.channel, token, 'install', 'state'), { ok: true, id: 'safe-pet', displayName: 'Sample' })
  assert.deepEqual(commits, [{ token, decision: 'install', expectedState: 'state' }])
  assert.equal(await invoke(IPC.petAssets.cancelImportPetZip.channel, token), true)
  assert.deepEqual(cancels, [token])
})
