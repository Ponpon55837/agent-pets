import type { AchievementStore } from '../achievements.ts'
import type { ProgressionStore } from '../progression.ts'
import type { ProgressionSnapshot } from '#shared/types/progression.ts'
import type { IpcGroupHandlers } from './register.ts'
import { DEFAULT_PET_ID } from '#shared/utils/pet-id.ts'

export interface ProgressionIpcDependencies {
  isProgressionPetId(value: unknown): value is string
  setActiveProgressionPet(petId: string): ProgressionSnapshot | null
  getProgressionStore(): Pick<ProgressionStore, 'getActivePetId' | 'getInsights' | 'getSnapshot'> | null
  getAchievementStore(): AchievementStore | null
}

export function createProgressionIpc(deps: ProgressionIpcDependencies): IpcGroupHandlers<'progression'> {
  return {
    initializeProgression: (_context, petId) => {
      if (petId !== undefined && !deps.isProgressionPetId(petId)) return null
      return deps.setActiveProgressionPet(typeof petId === 'string' ? petId : DEFAULT_PET_ID)
    },

    setProgressionPet: (_context, petId) => {
      if (!deps.isProgressionPetId(petId)) return null
      return deps.setActiveProgressionPet(petId)
    },

    // Read-only: it can never grant XP; awards only originate from main-handled agent events.
    getProgressionInsights: (_context, petId) => {
      const progressionStore = deps.getProgressionStore()
      if (!progressionStore) return null
      if (petId !== undefined && !deps.isProgressionPetId(petId)) return null
      return progressionStore.getInsights(typeof petId === 'string' ? petId : progressionStore.getActivePetId())
    },

    initializeAchievements: (_context, petId) => {
      const achievementStore = deps.getAchievementStore()
      if (!achievementStore) return null
      const selectedPet = petId === undefined
        ? deps.getProgressionStore()?.getActivePetId() ?? DEFAULT_PET_ID
        : deps.isProgressionPetId(petId) ? petId : null
      return selectedPet ? achievementStore.getSnapshot(selectedPet, deps.getProgressionStore()?.getSnapshot(selectedPet)) : null
    },
  }
}
