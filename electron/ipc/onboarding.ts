import type { OnboardingStore } from '../onboarding-state.ts'
import { isOnboardingAction } from '#shared/types/onboarding.ts'
import type { IpcGroupHandlers } from './register.ts'

export interface OnboardingIpcDependencies {
  getStore(): OnboardingStore | null
}

export function createOnboardingIpc(deps: OnboardingIpcDependencies): IpcGroupHandlers<'onboarding'> {
  return {
    getOnboardingState: () => {
      return deps.getStore()?.get() ?? null
    },

    updateOnboardingState: (_context, action) => {
      if (!isOnboardingAction(action)) return null
      try {
        return deps.getStore()?.update(action) ?? null
      } catch {
        return null
      }
    },
  }
}
