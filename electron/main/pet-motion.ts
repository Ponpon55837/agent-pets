import type { Point } from 'electron'
import { clamp } from '#shared/utils/number.ts'
import { clampDraggedBounds, spriteRect } from '../pet-drag.ts'
import { clampWindowBounds, type WindowBounds } from '../pet-window-mode.ts'
import { RESIZE_PERSIST_DELAY_MS, WALK_PERSIST_DELAY_MS, type PetPlacement } from './pet-placement.ts'
import { liveWindow, type WindowPair } from './window-pair.ts'

const FRAME_MS = 16
const PANEL_FOLLOW_MS = 60
const RESIZE_TWEEN_MS = 200
const WALK_TWEEN_MS = 700
const MAX_WALK_STEP_PX = 24

export interface PetMotionDeps {
  windows: WindowPair
  placement: Pick<PetPlacement,
    | 'mode' | 'normalBounds' | 'applyMode' | 'setNormalBounds' | 'resizeNormalBounds' | 'displayForBounds' | 'persistNow'
    | 'schedulePersist' | 'cancelPersist' | 'clearEdgeDwell' | 'scheduleEdgeDwell' | 'scheduleEdgeRedock'>
  cursorPoint(): Point
  repositionPanel(): void
  canWalk(): boolean
  now?: () => number
}

/** 拖曳、走路與縮放：三種會連續移動寵物視窗的動作都由這裡的計時器驅動。 */
export interface PetMotion {
  isDragging(): boolean
  startDrag(): void
  endDrag(moved: boolean): void
  /** 滑鼠移到貼邊的寵物上時展開。 */
  hover(): void
  walk(deltaX: number): void
  /** 以視窗底部中央為錨點改變尺寸，寵物的腳才不會移動。 */
  resize(size: { width: number; height: number }): void
  dispose(): void
}

function easeOutCubic(progress: number): number {
  return 1 - Math.pow(1 - progress, 3)
}

function createTimerSlot() {
  let handle: ReturnType<typeof setInterval> | null = null
  const stop = (): void => {
    if (handle) clearInterval(handle)
    handle = null
  }
  return {
    active: () => handle !== null,
    stop,
    start(tick: () => void): void {
      stop()
      handle = setInterval(tick, FRAME_MS)
    },
  }
}

export function createPetMotion(deps: PetMotionDeps): PetMotion {
  const { windows, placement } = deps
  const now = deps.now ?? (() => Date.now())
  const drag = createTimerSlot()
  const walking = createTimerSlot()
  const resizing = createTimerSlot()

  /** 每一格依進度 0→1 設定 bounds；視窗消失或已離開一般模式就停，否則會把迷你視窗又撐大。 */
  function tween(timer: ReturnType<typeof createTimerSlot>, durationMs: number, frame: (progress: number) => WindowBounds, onFrame?: () => void, onDone?: () => void): void {
    const startedAt = now()
    timer.start(() => {
      const window = liveWindow(windows.pet())
      if (!window || placement.mode() !== 'normal') {
        timer.stop()
        return
      }
      const progress = Math.min(1, (now() - startedAt) / durationMs)
      window.setBounds(frame(progress))
      onFrame?.()
      if (progress < 1) return
      timer.stop()
      onDone?.()
    })
  }

  function startDrag(): void {
    const window = liveWindow(windows.pet())
    if (!window) return
    walking.stop()
    placement.clearEdgeDwell()
    placement.cancelPersist()
    if (placement.mode() !== 'normal') placement.applyMode({ mode: 'normal' })
    const startCursor = deps.cursorPoint()
    // 拖曳期間尺寸固定：混合 DPI 下 setPosition 會讓視窗變大，用原始尺寸 setBounds 不會。
    const start = window.getBounds()
    let applied = { x: start.x, y: start.y }
    let lastPanelFollowAt = 0
    drag.start(() => {
      const current = liveWindow(windows.pet())
      if (!current) {
        drag.stop()
        return
      }
      const cursor = deps.cursorPoint()
      const desired = { ...start, x: start.x + (cursor.x - startCursor.x), y: start.y + (cursor.y - startCursor.y) }
      const target = clampDraggedBounds(desired, placement.displayForBounds(spriteRect(desired)).workArea)
      if (target.x === applied.x && target.y === applied.y) return
      applied = { x: target.x, y: target.y }
      current.setBounds(target)
      if (now() - lastPanelFollowAt < PANEL_FOLLOW_MS) return
      lastPanelFollowAt = now()
      deps.repositionPanel()
    })
  }

  function endDrag(moved: boolean): void {
    drag.stop()
    const window = liveWindow(windows.pet())
    if (!window) return
    placement.setNormalBounds(window.getBounds())
    deps.repositionPanel()
    placement.persistNow()
    if (moved) placement.scheduleEdgeDwell()
  }

  function hover(): void {
    if (placement.mode() !== 'edge') return
    placement.applyMode({ mode: 'normal' })
    placement.scheduleEdgeRedock()
  }

  function walk(rawDelta: number): void {
    const window = liveWindow(windows.pet())
    if (!window || placement.mode() !== 'normal' || drag.active() || resizing.active() || !deps.canWalk()) return
    const deltaX = Math.round(clamp(rawDelta, -MAX_WALK_STEP_PX, MAX_WALK_STEP_PX))
    if (deltaX === 0) return
    const from = window.getBounds()
    const display = placement.displayForBounds(from)
    const target = clampWindowBounds({ ...from, x: from.x + deltaX }, display.workArea)
    if (placement.displayForBounds(target).id !== display.id) return
    if (target.x === from.x && target.y === from.y) return
    tween(walking, WALK_TWEEN_MS, progress => ({ ...target, x: Math.round(from.x + (target.x - from.x) * progress) }), undefined, () => {
      placement.schedulePersist(WALK_PERSIST_DELAY_MS)
    })
    placement.setNormalBounds(target)
  }

  function resize(size: { width: number; height: number }): void {
    const window = liveWindow(windows.pet())
    if (!window) return
    if (placement.mode() !== 'normal') {
      placement.resizeNormalBounds(size)
      placement.persistNow()
      return
    }
    const from = window.getBounds()
    // 補間或走路途中視窗還沒到位，要以目的地為準；拖曳途中只有視窗本身的位置是對的。
    const settled = drag.active() ? from : placement.normalBounds() ?? from
    const anchor = { x: settled.x + Math.round(settled.width / 2), y: settled.y + settled.height }
    walking.stop()
    const { workArea } = placement.displayForBounds(from)
    const target = {
      x: clamp(anchor.x - Math.round(size.width / 2), workArea.x, Math.max(workArea.x, workArea.x + workArea.width - size.width)),
      y: clamp(anchor.y - size.height, workArea.y, Math.max(workArea.y, workArea.y + workArea.height - size.height)),
      ...size,
    }
    if (window.isVisible()) {
      // 面板內容以 200ms 淡入，視窗尺寸跟著補間才不會搶在淡入前跳到新尺寸。
      tween(resizing, RESIZE_TWEEN_MS, progress => {
        const eased = easeOutCubic(progress)
        const mix = (key: keyof WindowBounds) => Math.round(from[key] + (target[key] - from[key]) * eased)
        return { x: mix('x'), y: mix('y'), width: mix('width'), height: mix('height') }
      }, deps.repositionPanel)
    } else {
      resizing.stop()
      window.setBounds(target)
      deps.repositionPanel()
    }
    placement.setNormalBounds(target)
    placement.schedulePersist(RESIZE_PERSIST_DELAY_MS)
  }

  function dispose(): void {
    drag.stop()
    walking.stop()
    resizing.stop()
  }

  return {
    isDragging: drag.active,
    startDrag,
    endDrag,
    hover,
    walk,
    resize,
    dispose,
  }
}
