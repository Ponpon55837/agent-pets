import type { InjectionKey, Ref } from 'vue'

// 掛載點必須是沒有其他 Vue 子節點的專用元素：Vue 以相鄰節點當插入位置，混進遮罩的節點會讓切換頁面時插入失敗。
// 遮罩掛在面板內而非 `body`（透明視窗，body 遮罩會畫到圓角外）；巢狀對話框不搬，否則外層 Esc／Tab 不會讓位。
export const DIALOG_HOST_KEY: InjectionKey<Readonly<Ref<HTMLElement | null>>> = Symbol('dialog-host')
export const DIALOG_NESTED_KEY: InjectionKey<boolean> = Symbol('dialog-nested')

export function dialogTeleportTarget<T>(host: T | null | undefined, nested: boolean): T | null {
  return nested ? null : host ?? null
}
