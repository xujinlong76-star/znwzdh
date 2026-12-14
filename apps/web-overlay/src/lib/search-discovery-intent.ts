/**
 * 统一三合一搜索窗（站内检索 × AI 找站 × 找相似）纯函数意图识别与前缀解析。
 *
 * 与 `search-ai-mode.ts`（`?` / `ai ` 前缀）互补：
 *   - `resolveSimilarModeInput`：`sim ` / `similar ` / `相似 ` 前缀一键切到「找相似」模式；
 *   - `detectDiscoveryIntent`：根据输入形态温和提示跨模式切换（网址/域名 → 找相似；任务需求句 → AI 找站）。
 */

export type SearchDiscoveryTab = 'search' | 'ai' | 'similar'

/**
 * 解析输入是否包含「找平替 / 找相似」意图：
 *  - 显式前缀：`sim ` / `similar ` / `相似 ` / `找相似 ` / `平替 ` / `替代 ` / `类似 ` / `alternatives to `
 *  - 自然语言后缀：`Cursor 平替` / `Midjourney 免费平替` / `Notion 开源替代` / `Figma 替代品` / `ChatGPT alternatives`
 * 只有剥离修饰词后仍有明确目标词（非空）才触发切换，避免刚输入前缀还没打词就误切。
 */
export function resolveSimilarModeInput(raw: string): { similarMode: boolean; query: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { similarMode: false, query: raw }

  const prefixMatch = trimmed.match(/^(?:sim|similar|相似|找相似|找平替|平替|替代|类似|alternatives?\s+to)\s+(.+)$/i)
  if (prefixMatch) {
    const rest = prefixMatch[1]?.trim() ?? ''
    if (rest) return { similarMode: true, query: rest }
    return { similarMode: false, query: raw }
  }

  const suffixMatch = trimmed.match(/^(.+?)\s*(?:的)?(?:国内|免费|开源|直连|最好用|好用)*\s*(?:平替|替代品|替代工具|替代网站|替代|同类工具|同类网站|alternatives?)$/i)
  if (suffixMatch) {
    const target = suffixMatch[1]?.trim() ?? ''
    if (target.length >= 2) return { similarMode: true, query: target }
  }

  return { similarMode: false, query: raw }
}

/** 轻量判断输入更像「网址/域名/平替（找相似）」还是「自然语言需求（AI 找站）」 */
export function detectDiscoveryIntent(raw: string): 'ai' | 'similar' | null {
  const q = raw.trim()
  if (q.length < 3) return null
  // 明显是 URL 或裸域名（不含空白，含合法点分顶级域）
  if (
    /^https?:\/\//i.test(q) ||
    (!/\s/.test(q) && /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(q))
  ) {
    return 'similar'
  }
  // 明确的平替/替代意图（优先级高于普通中文长句）
  if (resolveSimilarModeInput(q).similarMode) {
    return 'similar'
  }
  // 明显是中文场景任务需求句
  if (
    /(我要|帮我|想找|想做|怎么|如何|有没有|免费做|在线做|推荐一个|什么网站|用来做|工具推荐)/.test(q) ||
    (q.length >= 9 && /[\u4e00-\u9fa5]/.test(q) && !q.includes('.'))
  ) {
    return 'ai'
  }
  return null
}
