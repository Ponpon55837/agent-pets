import { translateBackendError } from '../i18n.ts'
import type { QuotaErrorKind, QuotaProvider } from '#shared/types/quota.ts'

export class QuotaDisplayError extends Error {}

export function classifyQuotaError(error: unknown): QuotaErrorKind {
  if (error instanceof Error && error.name === 'AbortError') return 'timeout'
  const message = error instanceof QuotaDisplayError ? error.message : ''
  if (/timed out/i.test(message)) return 'timeout'
  if (/rate limited|\(429\)/i.test(message)) return 'rate-limited'
  if (/expired|cannot access quota|re-authenticate/i.test(message)) return 'expired'
  if (/no existing|unavailable|api-key mode|credentials/i.test(message)) return 'not-signed-in'
  return 'unavailable'
}

export function failedProvider(
  id: QuotaProvider['id'],
  name: string,
  error: unknown,
  fallback: string,
): QuotaProvider {
  return { id, name, windows: [], error: safeError(error, fallback), errorKind: classifyQuotaError(error) }
}

function safeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.name === 'AbortError') return translateBackendError('Request timed out. Try again.')
  if (error instanceof QuotaDisplayError && error.message) return translateBackendError(error.message)
  return translateBackendError(fallback)
}
