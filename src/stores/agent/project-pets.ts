import { ref } from 'vue'
import { backend } from '#src/backend.ts'
import { t, translateBackendError } from '#src/i18n.ts'
import type { ProjectPetView } from '#shared/types/project-pet.ts'

export function useProjectPets() {
  const projectPets = ref<ProjectPetView[]>([])
  const projectPetsLoading = ref(false)
  const projectPetsError = ref('')
  const projectPetsEnabled = ref(true)

  // Project-pet IPC is panel-only (main rejects other senders), so panel callers refresh explicitly.
  async function refreshProjectPets(): Promise<ProjectPetView[]> {
    if (backend()?.getProjectPetsEnabled) {
      try {
        projectPetsEnabled.value = await backend()!.getProjectPetsEnabled()
      } catch {
        projectPetsEnabled.value = false
      }
    }
    if (!backend()?.listProjectPets || !projectPetsEnabled.value) return projectPets.value
    projectPetsLoading.value = true
    projectPetsError.value = ''
    try {
      const list = await backend()!.listProjectPets()
      projectPets.value = Array.isArray(list) ? list : []
    } catch (error) {
      projectPetsError.value = translateBackendError(error instanceof Error ? error.message : t('projectPetsUnavailable'))
    } finally {
      projectPetsLoading.value = false
    }
    return projectPets.value
  }

  async function setProjectPetsEnabled(enabled: boolean): Promise<boolean> {
    if (!backend()?.setProjectPetsEnabled) return false
    try {
      projectPetsEnabled.value = await backend()!.setProjectPetsEnabled(enabled)
    } catch {
      return false
    }
    if (projectPetsEnabled.value) void refreshProjectPets()
    else projectPets.value = []
    return projectPetsEnabled.value
  }

  async function addProjectPet(): Promise<boolean> {
    if (!backend()?.pickProjectPet) return false
    projectPetsError.value = ''
    try {
      const result = await backend()!.pickProjectPet()
      if (!result.ok) {
        if (result.error !== 'cancelled') projectPetsError.value = t('projectPetsUnavailable')
        return false
      }
      const existing = projectPets.value.findIndex(project => project.projectId === result.project.projectId)
      if (existing >= 0) projectPets.value[existing] = result.project
      else projectPets.value = [result.project, ...projectPets.value]
      return true
    } catch (error) {
      projectPetsError.value = translateBackendError(error instanceof Error ? error.message : t('projectPetsUnavailable'))
      return false
    }
  }

  async function setProjectPetBinding(projectId: string, petId: string | null): Promise<boolean> {
    if (!backend()?.setProjectPetBinding) return false
    projectPetsError.value = ''
    try {
      const result = await backend()!.setProjectPetBinding(projectId, petId)
      if (!result.ok) {
        projectPetsError.value = t('projectPetsUnavailable')
        return false
      }
      const index = projectPets.value.findIndex(project => project.projectId === result.project.projectId)
      if (index >= 0) projectPets.value[index] = result.project
      return true
    } catch (error) {
      projectPetsError.value = translateBackendError(error instanceof Error ? error.message : t('projectPetsUnavailable'))
      return false
    }
  }

  async function removeProjectPet(projectId: string): Promise<boolean> {
    if (!backend()?.archiveProjectPet) return false
    projectPetsError.value = ''
    try {
      const result = await backend()!.archiveProjectPet(projectId)
      if (!result.ok) {
        projectPetsError.value = t('projectPetsUnavailable')
        return false
      }
      projectPets.value = projectPets.value.filter(project => project.projectId !== projectId)
      return true
    } catch (error) {
      projectPetsError.value = translateBackendError(error instanceof Error ? error.message : t('projectPetsUnavailable'))
      return false
    }
  }

  return {
    projectPets,
    projectPetsLoading,
    projectPetsError,
    projectPetsEnabled,
    refreshProjectPets,
    addProjectPet,
    setProjectPetBinding,
    removeProjectPet,
    setProjectPetsEnabled,
  }
}
