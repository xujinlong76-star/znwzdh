export function stripHtmlTags(text: string): string {
  const out: string[] = []
  const n = text.length
  let i = 0
  while (i < n) {
    const ch = text[i]! // i < n 已保证下标有效（core 开 noUncheckedIndexedAccess）
    if (ch !== '<') {
      out.push(ch)
      i++
      continue
    }
    const next = text[i + 1]
    // Do not let malformed adjacent angle brackets assemble a fresh tag token.
    if (next === '<' && /[A-Za-z/?!]/.test(text[i + 2] ?? '')) {
      out.push('&lt;')
      i++
      continue
    }
    if (next === undefined || !/[A-Za-z/?!]/.test(next)) {
      out.push(ch)
      i++
      continue
    }
    let j = i + 1
    let quote: string | null = null
    while (j < n) {
      const c = text[j]
      if (quote) {
        if (c === quote) quote = null
      } else if (c === '"' || c === "'") {
        quote = c
      } else if (c === '>') {
        break
      }
      j++
    }
    if (j >= n) break // 未闭合标签：丢弃剩余部分
    i = j + 1
  }
  return out.join('').trim()
}
