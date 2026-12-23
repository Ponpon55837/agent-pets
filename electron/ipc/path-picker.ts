import type { BrowserWindow, OpenDialogOptions, SaveDialogOptions } from 'electron'
import type { NativeDialogs } from '../main/native-dialogs.ts'

export type PickedPath =
  | { status: 'picked'; path: string }
  | { status: 'no_window' | 'busy' | 'cancelled' }
  | { status: 'failed'; error: unknown }

/** 讓使用者選一個路徑：視窗必須還在，而且一次只開一個對話框。各 IPC 只負責把結果換成自己的錯誤碼。 */
export interface PathPicker {
  open(owner: BrowserWindow | null, options: OpenDialogOptions): Promise<PickedPath>
  save(owner: BrowserWindow | null, options: SaveDialogOptions): Promise<PickedPath>
}

export function createPathPicker(dialogs: Pick<NativeDialogs, 'isOpen' | 'showOpenDialog' | 'showSaveDialog'>): PathPicker {
  async function pick(owner: BrowserWindow | null, show: (owner: BrowserWindow) => Promise<string | undefined>): Promise<PickedPath> {
    if (!owner || owner.isDestroyed()) return { status: 'no_window' }
    if (dialogs.isOpen()) return { status: 'busy' }
    try {
      const path = await show(owner)
      return path ? { status: 'picked', path } : { status: 'cancelled' }
    } catch (error) {
      return { status: 'failed', error }
    }
  }

  return {
    open: (owner, options) => pick(owner, async window => {
      const { canceled, filePaths } = await dialogs.showOpenDialog(window, options)
      return canceled ? undefined : filePaths[0]
    }),
    save: (owner, options) => pick(owner, async window => {
      const { canceled, filePath } = await dialogs.showSaveDialog(window, options)
      return canceled ? undefined : filePath
    }),
  }
}
