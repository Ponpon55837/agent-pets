import { createHash } from 'node:crypto'
import { LOCAL_USAGE_ADAPTER_IDS, LOCAL_USAGE_SOURCES, type AgentStatusEvent } from '#shared/types/agent.ts'
import { DEFAULT_PET_ID, isValidPetId } from '#shared/utils/pet-id.ts'
import type { ProgressionSnapshot } from '#shared/types/progression.ts'
import {
  ACHIEVEMENT_DEFINITIONS,
  evaluateAchievements,
  type AchievementEvaluationContext,
  type AchievementId,
  type AchievementSnapshot,
  type AchievementTokenQuality,
  type AchievementUnlock,
} from '#shared/types/achievement.ts'
import { localDateKey, localHour as localHourOf } from '#shared/utils/local-date.ts'
import { MAX_TOKEN_COUNT } from './event-normalizer.ts'
import { isProjectId } from '#shared/types/id-patterns.ts'
import { asInteger, changedCount, type SchemaStep, type SqlitePragmaState, type SqliteRow, SqliteStore } from './storage/sqlite.ts'

const DEFINITION_BY_ID: ReadonlyMap<string, (typeof ACHIEVEMENT_DEFINITIONS)[number]> =
  new Map(ACHIEVEMENT_DEFINITIONS.map(definition => [definition.id, definition]))

export interface AchievementStoreOptions {
  now?: () => number
  localDate?: (timestamp: number) => string
  localHour?: (timestamp: number) => number
}

export interface AchievementCompletedSessionFact {
  petId: string
  source: string
  sessionId: string
  projectId?: string
  adapterId: string
  completedAt: number
}

const ADAPTER_ID = /^[A-Za-z0-9._-]{1,128}$/
const MAX_EVENT_ID_LENGTH = 256
const LOCAL_TOKEN_TOTAL_KEY = 'local_token_total'
const GROWTH_RESET_AT_KEY = 'growth_reset_at'
const LOCAL_TOKEN_COMPACT_BATCH = 5_000
// Agents with a local log (Codex, Claude Code) get tokens only from that ledger; their live-event usage is ignored or the same message counts twice.

export interface LocalTokenUsageFact {
  adapterId: string
  sourceEventId: string
  occurredAt: number
  input?: number
  output?: number
}

export interface LocalTokenSyncOptions {
  /** The scanner never re-presents older records, so their dedupe rows can be dropped; the running total keeps their tokens. */
  compactBefore: number
  evaluatePetId: string | null
  progression?: ProgressionSnapshot
}

export interface LocalTokenSyncResult {
  changed: boolean
  unlocks: AchievementUnlock[]
}

function digest(value: string, length = 48): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length)
}

function safePetId(value: unknown): string {
  return isValidPetId(value, 128) ? value : DEFAULT_PET_ID
}

function safeAdapterId(value: unknown): string {
  if (typeof value === 'string' && ADAPTER_ID.test(value)) return value
  return 'unknown'
}

function safeEventId(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null
  return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, MAX_EVENT_ID_LENGTH) || null
}

function safeToken(value: unknown): number {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    && value <= MAX_TOKEN_COUNT
    ? value
    : 0
}

function safeQuality(value: unknown): Exclude<AchievementTokenQuality, 'none'> | null {
  return value === 'exact' || value === 'estimated' ? value : null
}

function eventTimestamp(event: AgentStatusEvent, fallback: number): number {
  return Number.isFinite(event.timestamp) ? event.timestamp : fallback
}

function eventProjectId(event: AgentStatusEvent): string {
  return isProjectId(event.projectId)
    ? event.projectId
    : 'unbound'
}

function eventAdapterId(event: AgentStatusEvent): string {
  return safeAdapterId(event.adapterId ?? event.source)
}

function completedSessionKey(
  source: string,
  sessionId: string,
  projectId: string,
  petId: string,
): string {
  return digest([
    'session-v1',
    petId,
    source,
    sessionId.slice(0, MAX_EVENT_ID_LENGTH),
    projectId,
  ].join(':'))
}

function eventSessionKey(event: AgentStatusEvent, petId: string): string {
  return completedSessionKey(event.source, event.sessionId, eventProjectId(event), petId)
}

function eventTokenKey(event: AgentStatusEvent, petId: string): string {
  const explicit = safeEventId(event.sourceEventId) ?? safeEventId(event.eventId)
  if (explicit) return digest(`token-v1:${petId}:${event.source}:${explicit}`)
  return digest([
    'token-v1',
    petId,
    event.source,
    event.sessionId.slice(0, MAX_EVENT_ID_LENGTH),
    eventProjectId(event),
    event.state,
    String(event.timestamp),
  ].join(':'))
}

function isLocalLogTokenEvent(event: AgentStatusEvent): boolean {
  return LOCAL_USAGE_ADAPTER_IDS.has(eventAdapterId(event)) || LOCAL_USAGE_SOURCES.has(event.source)
}

function rowQuality(row: SqliteRow | undefined): AchievementTokenQuality {
  if (!row || asInteger(row.total) <= 0) return 'none'
  return asInteger(row.estimated) > 0 ? 'estimated' : 'exact'
}

export class AchievementStore {
  private readonly database: SqliteStore
  private readonly now: () => number
  private readonly localDate: (timestamp: number) => string
  private readonly localHour: (timestamp: number) => number
  private growthResetAt = 0

  constructor(filePath: string, options: AchievementStoreOptions = {}) {
    this.database = new SqliteStore(filePath, { relaxedSync: true })
    this.now = options.now ?? Date.now
    this.localDate = options.localDate ?? localDateKey
    this.localHour = options.localHour ?? localHourOf
    this.database.initialize(() => {
      this.database.migrate(this.schemaSteps(), this.now)
      this.growthResetAt = this.readGrowthResetAt()
    })
  }

  recordEvent(
    event: AgentStatusEvent,
    petIdValue: string,
    progression?: ProgressionSnapshot,
  ): AchievementUnlock[] {
    if (
      event.originalEvent === 'AgentPetsIntegrationTest'
      || (event.state !== 'success' && event.tokenUsage === undefined)
    ) return []
    const petId = safePetId(petIdValue)
    const occurredAt = eventTimestamp(event, this.now())
    return this.database.transaction(() => {
      let completed = false
      let nightOwlCompletion = false

      if (event.state === 'success') {
        const sessionKey = eventSessionKey(event, petId)
        completed = changedCount(this.database.prepare(`
          INSERT OR IGNORE INTO completed_sessions(
            session_key, pet_id, local_date, adapter_id, completed_at
          ) VALUES (?, ?, ?, ?, ?)
        `).run(
          sessionKey,
          petId,
          this.localDate(occurredAt),
          eventAdapterId(event),
          occurredAt,
        )) > 0

        if (completed) {
          this.bumpCounters(petId, 1, 0, 0, 0)
          this.database.prepare(`
            INSERT INTO daily_completions(pet_id, local_date, sessions_completed)
            VALUES (?, ?, 1)
            ON CONFLICT(pet_id, local_date) DO UPDATE SET
              sessions_completed = daily_completions.sessions_completed + 1
          `).run(petId, this.localDate(occurredAt))
          this.database.prepare(
            'INSERT OR IGNORE INTO active_days(pet_id, local_date) VALUES (?, ?)',
          ).run(petId, this.localDate(occurredAt))
          this.database.prepare(
            'INSERT OR IGNORE INTO adapter_usage(pet_id, adapter_id) VALUES (?, ?)',
          ).run(petId, eventAdapterId(event))
        }
        nightOwlCompletion = this.localHour(occurredAt) >= 0 && this.localHour(occurredAt) < 5
      }

      let tokenRecorded = false
      const quality = isLocalLogTokenEvent(event) ? null : safeQuality(event.tokenUsage?.quality)
      if (quality) {
        const tokenUsage = event.tokenUsage
        tokenRecorded = changedCount(this.database.prepare(`
          INSERT OR IGNORE INTO token_usage(
            token_event_id, pet_id, adapter_id, occurred_at, input_tokens, output_tokens, quality
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          eventTokenKey(event, petId),
          petId,
          eventAdapterId(event),
          occurredAt,
          safeToken(tokenUsage?.input),
          safeToken(tokenUsage?.output),
          quality,
        )) > 0
        if (tokenRecorded) {
          this.bumpCounters(petId, 0, 1, quality === 'estimated' ? 1 : 0, safeToken(tokenUsage?.input) + safeToken(tokenUsage?.output))
        }
      }

      if (!completed && !tokenRecorded) return []
      return this.evaluateAndUnlock(petId, occurredAt, nightOwlCompletion, progression)
    })
  }

  reconcileCompletedSessions(
    facts: readonly AchievementCompletedSessionFact[],
    progressionForPet?: (petId: string) => ProgressionSnapshot | undefined,
  ): AchievementUnlock[] {
    return this.database.transaction(() => {
      const touchedPets = new Map<string, { occurredAt: number; nightOwlCompletion: boolean }>()
      for (const fact of facts) {
        const petId = safePetId(fact.petId)
        const source = safeAdapterId(fact.source)
        const sessionId = safeEventId(fact.sessionId)
        const adapterId = safeAdapterId(fact.adapterId)
        const completedAt = Number.isFinite(fact.completedAt) ? fact.completedAt : this.now()
        if (!sessionId) continue
        // 重設之前完成的 session 不補回，否則剛重設就被 history reconcile 加回去。
        if (completedAt < this.growthResetAt) continue
        const projectId = isProjectId(fact.projectId)
          ? fact.projectId
          : 'unbound'
        const sessionKey = completedSessionKey(source, sessionId, projectId, petId)
        const inserted = changedCount(this.database.prepare(`
          INSERT OR IGNORE INTO completed_sessions(
            session_key, pet_id, local_date, adapter_id, completed_at
          ) VALUES (?, ?, ?, ?, ?)
        `).run(
          sessionKey,
          petId,
          this.localDate(completedAt),
          adapterId,
          completedAt,
        )) > 0
        if (!inserted) continue
        this.bumpCounters(petId, 1, 0, 0, 0)
        this.database.prepare(`
          INSERT INTO daily_completions(pet_id, local_date, sessions_completed)
          VALUES (?, ?, 1)
          ON CONFLICT(pet_id, local_date) DO UPDATE SET
            sessions_completed = daily_completions.sessions_completed + 1
        `).run(petId, this.localDate(completedAt))
        this.database.prepare(
          'INSERT OR IGNORE INTO active_days(pet_id, local_date) VALUES (?, ?)',
        ).run(petId, this.localDate(completedAt))
        this.database.prepare(
          'INSERT OR IGNORE INTO adapter_usage(pet_id, adapter_id) VALUES (?, ?)',
        ).run(petId, adapterId)
        const previous = touchedPets.get(petId)
        touchedPets.set(petId, {
          occurredAt: Math.max(previous?.occurredAt ?? 0, completedAt),
          nightOwlCompletion: Boolean(previous?.nightOwlCompletion)
            || (this.localHour(completedAt) >= 0 && this.localHour(completedAt) < 5),
        })
      }

      const unlocks: AchievementUnlock[] = []
      for (const petId of touchedPets.keys()) this.recomputeCounters(petId)
      for (const [petId, context] of touchedPets) {
        unlocks.push(...this.evaluateAndUnlock(
          petId,
          context.occurredAt,
          context.nightOwlCompletion,
          progressionForPet?.(petId),
        ))
      }
      return unlocks
    })
  }

  // Keyed by stable source id so rescans are idempotent (a grown streamed message adds only the difference). Account-level, not per pet.
  syncLocalTokenUsage(records: readonly LocalTokenUsageFact[], options: LocalTokenSyncOptions): LocalTokenSyncResult {
    const now = this.now()
    const compactBefore = Math.max(Number.isFinite(options.compactBefore) ? options.compactBefore : 0, this.growthResetAt)
    return this.database.transaction(() => {
      let delta = 0
      for (const record of records) {
        const adapterId = safeAdapterId(record.adapterId)
        const sourceEventId = safeEventId(record.sourceEventId)
        if (!sourceEventId || !LOCAL_USAGE_ADAPTER_IDS.has(adapterId)) continue
        const occurredAt = Number.isFinite(record.occurredAt) ? Math.min(record.occurredAt, now) : now
        if (occurredAt < compactBefore) continue
        const total = Math.min(MAX_TOKEN_COUNT, safeToken(record.input) + safeToken(record.output))
        const key = digest(`local-token-v1:${adapterId}:${sourceEventId}`)
        const existing = this.database.prepare(
          'SELECT total_tokens FROM local_token_usage WHERE token_event_id = ?',
        ).get(key)
        if (!existing) {
          if (total === 0) continue
          this.database.prepare(`
            INSERT INTO local_token_usage(token_event_id, adapter_id, occurred_at, total_tokens)
            VALUES (?, ?, ?, ?)
          `).run(key, adapterId, occurredAt, total)
          delta += total
          continue
        }
        const previous = Math.max(0, asInteger(existing.total_tokens))
        if (previous === total) continue
        this.database.prepare(
          'UPDATE local_token_usage SET total_tokens = ?, occurred_at = ? WHERE token_event_id = ?',
        ).run(total, occurredAt, key)
        delta += total - previous
      }
      if (delta !== 0) {
        this.database.prepare(`
          INSERT INTO achievement_metadata(key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = MIN(?, MAX(0, CAST(value AS INTEGER) + ?))
        `).run(LOCAL_TOKEN_TOTAL_KEY, Math.max(0, Math.min(MAX_TOKEN_COUNT, delta)), MAX_TOKEN_COUNT, delta)
      }
      // Pruning is safe only because undated log lines inherit the previous real timestamp, never the file mtime (which would resurrect pruned rows).
      this.database.prepare(`
        DELETE FROM local_token_usage WHERE rowid IN (
          SELECT rowid FROM local_token_usage WHERE occurred_at < ? LIMIT ?
        )
      `).run(compactBefore, LOCAL_TOKEN_COMPACT_BATCH)
      const unlocks = options.evaluatePetId
        ? this.evaluateAndUnlock(safePetId(options.evaluatePetId), now, false, options.progression)
        : []
      return { changed: delta !== 0, unlocks }
    })
  }

  evaluateTokenAchievements(petIdValue: string, progression?: ProgressionSnapshot): AchievementUnlock[] {
    return this.database.transaction(() => this.evaluateAndUnlock(safePetId(petIdValue), this.now(), false, progression))
  }

  getSnapshot(petIdValue: string, progression?: ProgressionSnapshot): AchievementSnapshot {
    const petId = safePetId(petIdValue)
    const context = this.readContext(petId, this.localDate(this.now()), false, progression)
    const rows = this.database.prepare(`
      SELECT achievement_id, version, unlocked_at, token_quality
      FROM achievement_unlocks
      WHERE pet_id = ?
      ORDER BY unlocked_at ASC
    `).all(petId)
    const unlocked = new Map<AchievementId, SqliteRow>()
    for (const row of rows) {
      const id = row.achievement_id
      if (typeof id === 'string' && DEFINITION_BY_ID.has(id)) {
        unlocked.set(id as AchievementId, row)
      }
    }
    return {
      schemaVersion: 1,
      generatedAt: this.now(),
      petId,
      totalUnlocked: unlocked.size,
      achievements: ACHIEVEMENT_DEFINITIONS.map(definition => {
        const row = unlocked.get(definition.id)
        const unlockedAt = row ? asInteger(row.unlocked_at) : 0
        const tokenQuality = row ? (safeQuality(row.token_quality) ?? 'none') : 'none'
        return {
          id: definition.id,
          version: definition.version,
          titleKey: definition.titleKey,
          descriptionKey: definition.descriptionKey,
          visualReward: definition.visualReward,
          unlocked: Boolean(row),
          ...(unlockedAt > 0 ? { unlockedAt } : {}),
          tokenQuality,
          category: definition.category,
          hidden: definition.hidden === true,
          progress: definition.progress(context),
        }
      }),
    }
  }

  getGrowthResetAt(): number {
    return this.growthResetAt
  }

  // `beforeCommit` 丟錯會整個回復，兩個資料庫要嘛一起重設要嘛都不動；`cutoff` 讓 reconcile 與本機 token 同步忽略重設之前的事實。
  resetGrowth(cutoff: number, beforeCommit?: () => void): void {
    const resetAt = Math.max(0, Math.floor(cutoff))
    this.database.transaction(() => {
      this.database.exec(`
        DELETE FROM completed_sessions;
        DELETE FROM daily_completions;
        DELETE FROM active_days;
        DELETE FROM adapter_usage;
        DELETE FROM token_usage;
        DELETE FROM achievement_unlocks;
        DELETE FROM pet_counters;
        DELETE FROM local_token_usage;
      `)
      this.database.prepare(`
        INSERT INTO achievement_metadata(key, value) VALUES (?, '0')
        ON CONFLICT(key) DO UPDATE SET value = '0'
      `).run(LOCAL_TOKEN_TOTAL_KEY)
      this.database.prepare(`
        INSERT INTO achievement_metadata(key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(GROWTH_RESET_AT_KEY, String(resetAt))
      beforeCommit?.()
    })
    this.growthResetAt = resetAt
  }

  compactLocalTokenUsage(before: number): number {
    let removed = 0
    for (;;) {
      const step = changedCount(this.database.prepare(`
        DELETE FROM local_token_usage WHERE rowid IN (
          SELECT rowid FROM local_token_usage WHERE occurred_at < ? LIMIT ?
        )
      `).run(before, LOCAL_TOKEN_COMPACT_BATCH))
      removed += step
      if (step < LOCAL_TOKEN_COMPACT_BATCH) return removed
    }
  }

  compact(): void {
    this.database.compact()
  }

  close(): void {
    this.database.close()
  }

  private readGrowthResetAt(): number {
    const value = Number(this.database.prepare('SELECT value FROM achievement_metadata WHERE key = ?').get(GROWTH_RESET_AT_KEY)?.value)
    return Number.isFinite(value) && value > 0 ? value : 0
  }

  private evaluateAndUnlock(
    petId: string,
    occurredAt: number,
    nightOwlCompletion: boolean,
    progression?: ProgressionSnapshot,
  ): AchievementUnlock[] {
    const context = this.readContext(petId, this.localDate(occurredAt), nightOwlCompletion, progression)
    const unlocks: AchievementUnlock[] = []
    for (const evaluation of evaluateAchievements(context)) {
      const definition = DEFINITION_BY_ID.get(evaluation.id)
      if (!definition) continue
      const tokenQuality = evaluation.tokenQuality ?? 'none'
      const unlockedAt = this.now()
      const inserted = changedCount(this.database.prepare(`
        INSERT OR IGNORE INTO achievement_unlocks(
          pet_id, achievement_id, version, unlocked_at, token_quality, notified_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        petId,
        definition.id,
        definition.version,
        unlockedAt,
        tokenQuality,
        unlockedAt,
      )) > 0
      if (!inserted) continue
      unlocks.push({
        petId,
        achievementId: definition.id,
        version: definition.version,
        unlockedAt,
        titleKey: definition.titleKey,
        descriptionKey: definition.descriptionKey,
        visualReward: definition.visualReward,
        tokenQuality,
      })
    }
    return unlocks
  }

  private readContext(
    petId: string,
    localDate: string,
    nightOwlCompletion: boolean,
    progression?: ProgressionSnapshot,
  ): AchievementEvaluationContext {
    const counters = this.database.prepare(`
      SELECT completed_sessions, token_rows, token_estimated, token_total
      FROM pet_counters WHERE pet_id = ?
    `).get(petId)
    const today = this.database.prepare(
      'SELECT sessions_completed FROM daily_completions WHERE pet_id = ? AND local_date = ?',
    ).get(petId, localDate)
    const adapters = this.database.prepare(
      'SELECT COUNT(*) AS total FROM adapter_usage WHERE pet_id = ?',
    ).get(petId)
    const activeDays = this.database.prepare(
      'SELECT COUNT(*) AS total FROM active_days WHERE pet_id = ?',
    ).get(petId)
    const localTokens = Math.max(0, asInteger(this.database.prepare(
      'SELECT value FROM achievement_metadata WHERE key = ?',
    ).get(LOCAL_TOKEN_TOTAL_KEY)?.value))
    const petTokens = Math.max(0, asInteger(counters?.token_total))
    const petQuality = rowQuality({ total: counters?.token_rows, estimated: counters?.token_estimated })
    return {
      completedSessions: Math.max(0, asInteger(counters?.completed_sessions)),
      completedSessionsToday: Math.max(0, asInteger(today?.sessions_completed)),
      tokenTotal: Math.min(MAX_TOKEN_COUNT, petTokens + localTokens),
      tokenQuality: petQuality !== 'none' ? petQuality : localTokens > 0 ? 'exact' : 'none',
      adapterCount: Math.max(0, asInteger(adapters?.total)),
      activeDays: Math.max(0, asInteger(activeDays?.total)),
      nightOwlCompletion,
      currentStreak: Math.max(0, asInteger(progression?.currentStreak)),
      level: Math.max(1, asInteger(progression?.level, 1)),
    }
  }

  private schemaSteps(): SchemaStep[] {
    return [
      {
        always: () => {
          this.database.exec(`
            CREATE TABLE IF NOT EXISTS completed_sessions(
              session_key TEXT PRIMARY KEY,
              pet_id TEXT NOT NULL,
              local_date TEXT NOT NULL,
              adapter_id TEXT NOT NULL,
              completed_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS daily_completions(
              pet_id TEXT NOT NULL,
              local_date TEXT NOT NULL,
              sessions_completed INTEGER NOT NULL CHECK(sessions_completed >= 0),
              PRIMARY KEY(pet_id, local_date)
            );
            CREATE TABLE IF NOT EXISTS active_days(
              pet_id TEXT NOT NULL,
              local_date TEXT NOT NULL,
              PRIMARY KEY(pet_id, local_date)
            );
            CREATE TABLE IF NOT EXISTS adapter_usage(
              pet_id TEXT NOT NULL,
              adapter_id TEXT NOT NULL,
              PRIMARY KEY(pet_id, adapter_id)
            );
            CREATE TABLE IF NOT EXISTS token_usage(
              token_event_id TEXT PRIMARY KEY,
              pet_id TEXT NOT NULL,
              adapter_id TEXT NOT NULL,
              occurred_at INTEGER NOT NULL,
              input_tokens INTEGER NOT NULL CHECK(input_tokens >= 0),
              output_tokens INTEGER NOT NULL CHECK(output_tokens >= 0),
              quality TEXT NOT NULL CHECK(quality IN ('estimated', 'exact'))
            );
            CREATE TABLE IF NOT EXISTS achievement_unlocks(
              pet_id TEXT NOT NULL,
              achievement_id TEXT NOT NULL,
              version INTEGER NOT NULL CHECK(version > 0),
              unlocked_at INTEGER NOT NULL,
              token_quality TEXT NOT NULL CHECK(token_quality IN ('none', 'estimated', 'exact')),
              notified_at INTEGER,
              PRIMARY KEY(pet_id, achievement_id, version)
            );
            CREATE INDEX IF NOT EXISTS idx_achievement_unlocks_pet
              ON achievement_unlocks(pet_id, unlocked_at);
          `)
        },
      },
      {
        version: 1,
        name: 'achievements-v1',
        up: () => {},
      },
      {
        version: 2,
        name: 'achievements-pet-counters',
        up: () => {
          this.database.exec(`
            CREATE INDEX IF NOT EXISTS idx_token_usage_pet ON token_usage(pet_id);
            CREATE INDEX IF NOT EXISTS idx_completed_sessions_pet ON completed_sessions(pet_id);
            CREATE TABLE IF NOT EXISTS pet_counters(
              pet_id TEXT PRIMARY KEY,
              completed_sessions INTEGER NOT NULL DEFAULT 0,
              token_rows INTEGER NOT NULL DEFAULT 0,
              token_estimated INTEGER NOT NULL DEFAULT 0,
              token_total INTEGER NOT NULL DEFAULT 0
            );
          `)
          const pets = this.database.prepare(`
            SELECT pet_id FROM completed_sessions UNION SELECT pet_id FROM token_usage
          `).all()
          for (const row of pets) this.recomputeCounters(String(row.pet_id))
        },
      },
      {
        always: () => {
          this.database.exec(`
            CREATE TABLE IF NOT EXISTS local_token_usage(
              token_event_id TEXT PRIMARY KEY,
              adapter_id TEXT NOT NULL,
              occurred_at INTEGER NOT NULL,
              total_tokens INTEGER NOT NULL CHECK(total_tokens >= 0)
            );
            CREATE INDEX IF NOT EXISTS idx_local_token_usage_occurred ON local_token_usage(occurred_at);
            CREATE TABLE IF NOT EXISTS achievement_metadata(
              key TEXT PRIMARY KEY,
              value TEXT NOT NULL
            );
          `)
        },
      },
      {
        version: 3,
        name: 'achievements-local-token-ledger',
        up: () => {},
      },
    ]
  }

  private bumpCounters(petId: string, completed: number, tokenRows: number, tokenEstimated: number, tokenTotal: number): void {
    this.database.prepare(`
      INSERT INTO pet_counters(pet_id, completed_sessions, token_rows, token_estimated, token_total)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(pet_id) DO UPDATE SET
        completed_sessions = completed_sessions + excluded.completed_sessions,
        token_rows = token_rows + excluded.token_rows,
        token_estimated = token_estimated + excluded.token_estimated,
        token_total = token_total + excluded.token_total
    `).run(petId, completed, tokenRows, tokenEstimated, tokenTotal)
  }

  private recomputeCounters(petId: string): void {
    this.database.prepare(`
      INSERT INTO pet_counters(pet_id, completed_sessions, token_rows, token_estimated, token_total)
      SELECT ?,
             (SELECT COUNT(*) FROM completed_sessions WHERE pet_id = ?),
             COUNT(*),
             COALESCE(SUM(quality = 'estimated'), 0),
             COALESCE(SUM(input_tokens), 0) + COALESCE(SUM(output_tokens), 0)
      FROM token_usage WHERE pet_id = ?
      ON CONFLICT(pet_id) DO UPDATE SET
        completed_sessions = excluded.completed_sessions,
        token_rows = excluded.token_rows,
        token_estimated = excluded.token_estimated,
        token_total = excluded.token_total
    `).run(petId, petId, petId)
  }

  getPragmaState(): SqlitePragmaState {
    return this.database.pragmas
  }
}
