export {
  canRunAutonomousBehavior,
  chooseAutonomousBehavior,
  ShimejiScheduler,
  SHIMEJI_IDLE_DELAY_MS,
  SHIMEJI_MAX_WALK_STEPS,
  SHIMEJI_MIN_TICK_MS,
  SHIMEJI_SLEEP_AFTER_MS,
  SHIMEJI_WALK_STEP_DELAY_MS,
  SHIMEJI_WALK_STEP_PX,
} from '#shared/types/pet.ts'
export type {
  PetAutonomousBehavior as ShimejiBehavior,
  ShimejiContext,
  ShimejiTick,
} from '#shared/types/pet.ts'
