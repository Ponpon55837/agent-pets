/** NFKC、控制字元與角括號換成空白、合併空白後去頭尾。 */
export function cleanPlainText(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 整理後為空或超過 `maxLength`（UTF-16 長度）回 null。 */
export function normalizePlainText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const text = cleanPlainText(value)
  return text.length > 0 && text.length <= maxLength ? text : null
}
