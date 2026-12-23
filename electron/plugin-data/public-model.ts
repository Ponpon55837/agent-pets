// 型號名稱可能含客戶、組織或部署名稱，只有整個由公開詞彙組成的才原樣交給插件。
import { calendarDayNumber } from '#shared/utils/local-date.ts'

const MODEL_WORDS: ReadonlySet<string> = new Set([
  'claude', 'opus', 'sonnet', 'haiku', 'fable', 'mythos', 'instant',
  'gpt', 'codex', 'o1', 'o3', 'o4', '4o',
  'gemini', 'flash',
  'max', 'mini', 'nano', 'pro', 'lite', 'turbo',
  'preview', 'latest', 'chat', 'thinking', 'instruct',
])

const MAX_PUBLIC_MODEL_LENGTH = 48
// 限制數字段的數量，電話或帳號不能拆成一串兩位數混過去。
const MAX_VERSION_SEGMENTS = 3
const VERSION = /^\d{1,2}(?:\.\d{1,2})?$/
const DATE = /-(\d{4})(-?)(\d{2})\2(\d{2})(?=-|$)/

export function publicModel(name: string): string {
  if (name === '') return 'unknown'
  if (name.length > MAX_PUBLIC_MODEL_LENGTH) return 'other'
  // 日期至多一段，先整段拿掉，剩下的每段只能是詞彙或版本號。
  const date = DATE.exec(name)
  if (date && calendarDayNumber(`${date[1]}-${date[3]}-${date[4]}`) === null) return 'other'
  const segments = (date ? name.replace(DATE, '') : name).split('-')
  let versions = 0
  for (const segment of segments) {
    if (MODEL_WORDS.has(segment)) continue
    if (!VERSION.test(segment) || ++versions > MAX_VERSION_SEGMENTS) return 'other'
  }
  return name
}
