/// <reference types="vite/client" />

import type { ElectronAPI } from '#shared/types/electron-api.ts'

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}
