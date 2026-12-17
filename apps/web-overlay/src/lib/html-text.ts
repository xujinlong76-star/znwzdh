// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/html-text.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end

/**
 * Shared dependency-free HTML text helpers.
 *
 * 纯文本剥标签（无 DOM 依赖，Node 与浏览器通用），core 事实源；
 * apps/web-overlay/src/lib/html-text.ts 为其 verbatim 镜像
 * （登记于 scripts/core-mirrors.json，sync-core-mirrors 生成）。
 *
 * 单次正则 `.replace(/<[^>]+>/g, '')` 有两处硬伤（CodeQL「不完整的多字符
 * 清理」，#138/#139）：
 * 1. 引号盲区：`<a title="x>y">正文</a>` 会在属性内的 `>` 处提前截断；
 * 2. 拼接复活：嵌套标签一次删除后，外层残片可能拼成新的标签形子串。
 *
 * 这里是单遍状态机：只把 `<` 后跟字母 / `/` / `!` / `?` 的才当标签开头，
 * 标签内引号里的 `>` 不闭合标签，未闭合标签丢弃剩余部分。
 * 一次扫描即干净，线性时间、无回溯。
 */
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
