import type { BrowserWindow } from 'electron'
import type { DesktopPreferences } from '#shared/types/desktop.ts'
import type { PresentationStatusSnapshot } from '#shared/types/presentation.ts'
import type { PetWindowMode } from '#shared/types/pet-window.ts'
import { normalizePresentationStatus } from '../presentation-controller.ts'
import type { IpcGroupHandlers } from './register.ts'
import { recordOrEmpty } from '#shared/utils/value-guards.ts'
import { clamp } from '#shared/utils/number.ts'
import { clampPetWindowDimension } from '#shared/utils/pet-window-size.ts'

type Bounds = { x: number; y: number; width: number; height: number }

export interface WindowControlsIpcDependencies {
  platform?: NodeJS.Platform
  getPetWindow(): BrowserWindow | null
  getPanelWindow(): BrowserWindow | null
  getDesktopPreferences(): DesktopPreferences
  getPetWindowMode(): PetWindowMode
  getNormalPetBounds(): Bounds | null
  setNormalPetBounds(value: Bounds | null): void
  getEdgeRestoreBounds(): Bounds | null
  setEdgeRestoreBounds(value: Bounds | null): void
  getAnchorBottomCenter(): { x: number; y: number } | null
  setAnchorBottomCenter(value: { x: number; y: number } | null): void
  getPetContentHeight(): number | null
  setPetContentHeight(value: number | null): void
  setPanelFullscreenAutoHidden(value: boolean): void
  setPanelBlurLock(lock: { pinned?: boolean; modal?: boolean }): void
  finiteNumber(value: unknown): number | null
  /** Never changes the user's own size. */
  requestPanelMinimum(size: { width: number; height: number } | null): void
  resetPanelSize(): void
  getDisplayWorkArea(bounds: Bounds): Bounds
  animateBounds(bounds: Bounds): void
  persistPetBounds(x: number, y: number, width: number, height: number): void
  persistCurrentPetWindowState(): void
  repositionVisiblePanel(): void
  hidePetWindow(): void
  showPanelWindow(view: 'sessions' | 'settings' | 'restore'): void
  quit(): void
  relaunch(): void
  exit(code: number): void
  setPresentationStatus(status: PresentationStatusSnapshot): void
  updatePluginAgentStatus(status: PresentationStatusSnapshot): void
}

export function createWindowControlsIpc(deps: WindowControlsIpcDependencies): IpcGroupHandlers<'windowControls'> {
  return {
    setMousePassthrough: (_context, payload) => {
      const petWindow = deps.getPetWindow()
      if (!petWindow) return
      const data = recordOrEmpty(payload)
      const ignore = data.ignore
      if (typeof ignore !== 'boolean') return
      // Electron cannot forward mouse-move over an ignored window on Linux, so click-through could never be switched off again.
      if (ignore && (deps.platform ?? process.platform) === 'linux') return
      if (ignore) petWindow.setIgnoreMouseEvents(true, { forward: true })
      else petWindow.setIgnoreMouseEvents(false)
    },

    requestPetHide: () => {
      const petWindow = deps.getPetWindow()
      if (!petWindow) return
      if (!deps.getDesktopPreferences().rightClickHideEnabled) return
      deps.hidePetWindow()
    },

    togglePanel: () => {
      const panelWindow = deps.getPanelWindow()
      if (panelWindow && panelWindow.isDestroyed?.() !== true && panelWindow.isVisible()) {
        deps.setPanelFullscreenAutoHidden(false)
        panelWindow.hide()
        return
      }
      deps.showPanelWindow('restore')
    },

    resizePanel: (_context, payload) => {
      const panelWindow = deps.getPanelWindow()
      if (!panelWindow) return
      const data = recordOrEmpty(payload)
      if (data.release === true) {
        deps.requestPanelMinimum(null)
        return
      }
      const height = deps.finiteNumber(data.height)
      if (height === null) return
      const requestedWidth = deps.finiteNumber(data.width)
      deps.requestPanelMinimum({
        width: requestedWidth === null ? 0 : Math.round(clamp(requestedWidth, 0, 20_000)),
        height: Math.round(clamp(height, 0, 20_000)),
      })
    },

    resetPanelSize: () => {
      deps.resetPanelSize()
    },

    setPanelBlurLock: (_context, payload) => {
      const data = recordOrEmpty(payload)
      const lock: { pinned?: boolean; modal?: boolean } = {}
      if (typeof data.pinned === 'boolean') lock.pinned = data.pinned
      if (typeof data.modal === 'boolean') lock.modal = data.modal
      if (Object.keys(lock).length > 0) deps.setPanelBlurLock(lock)
    },

    hidePanel: () => {
      deps.setPanelFullscreenAutoHidden(false)
      deps.getPanelWindow()?.hide()
    },

    resizeWindow: (_context, payload) => {
      const petWindow = deps.getPetWindow()
      if (!petWindow) return
      const data = recordOrEmpty(payload)
      const rawWidth = deps.finiteNumber(data.width)
      const rawHeight = deps.finiteNumber(data.height)
      if (rawWidth === null || rawHeight === null) return
      const width = clampPetWindowDimension(rawWidth)
      const height = clampPetWindowDimension(rawHeight)
      if (deps.getPetWindowMode() !== 'normal') {
        const current = deps.getEdgeRestoreBounds() ?? deps.getNormalPetBounds() ?? petWindow.getBounds()
        const next = { ...current, width, height }
        deps.setNormalPetBounds(next)
        if (deps.getEdgeRestoreBounds()) deps.setEdgeRestoreBounds({ ...next })
        deps.persistCurrentPetWindowState()
        return
      }
      const workArea = deps.getDisplayWorkArea(petWindow.getBounds())

      let anchorBottomCenter = deps.getAnchorBottomCenter()
      if (!anchorBottomCenter) {
        const [x, y] = petWindow.getPosition()
        const [curW, curH] = petWindow.getSize()
        anchorBottomCenter = { x: x + Math.round(curW / 2), y: y + curH }
      }

      let newX = anchorBottomCenter.x - Math.round(width / 2)
      let newY = anchorBottomCenter.y - height
      const maxX = Math.max(workArea.x, workArea.x + workArea.width - width)
      const maxY = Math.max(workArea.y, workArea.y + workArea.height - height)
      newX = clamp(newX, workArea.x, maxX)
      newY = clamp(newY, workArea.y, maxY)
      deps.animateBounds({ x: newX, y: newY, width, height })
      deps.setAnchorBottomCenter({ x: newX + Math.round(width / 2), y: newY + height })
      deps.persistPetBounds(newX, newY, width, height)
    },

    reportContentHeight: (_context, payload) => {
      const petWindow = deps.getPetWindow()
      if (!petWindow) return
      const data = recordOrEmpty(payload)
      const rawHeight = deps.finiteNumber(data.height)
      if (rawHeight === null) return
      const next = Math.round(clamp(rawHeight, 40, 1_600))
      if (next === deps.getPetContentHeight()) return
      deps.setPetContentHeight(next)
      deps.repositionVisiblePanel()
    },

    quitApp: () => {
      deps.quit()
    },

    restartApp: () => {
      deps.relaunch()
      deps.exit(0)
    },

    publishPresentationStatus: (_context, payload) => {
      const petWindow = deps.getPetWindow()
      if (!petWindow) return
      const status = normalizePresentationStatus(payload)
      deps.setPresentationStatus(status)
      deps.updatePluginAgentStatus(status)
    },
  }
}
