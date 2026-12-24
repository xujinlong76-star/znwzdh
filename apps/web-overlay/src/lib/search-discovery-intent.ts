/**
 * 统一三合一搜索窗（站内检索 × AI 找站 × 找相似）纯函数意图识别与前缀解析。
 *
 * 与 `search-ai-mode.ts`（`?` / `ai ` 前缀）互补：
 *   - `resolveSimilarModeInput`：`sim ` / `similar ` / `相似 ` 前缀一键切到「找相似」模式；
 *   - `detectDiscoveryIntent`：根据输入形态温和提示跨模式切换（网址/域名 → 找相似；任务需求句 → AI 找站）。
 *
 * 意图词表单源在 `task-intent.ts`（203 单 A），本文件只薄适配，
 * 导出签名与行为不变；前缀解析是输入语法而非意图词表，仍留本文件。
 */
import { classifyDiscoveryIntent } from './task-intent'

export type SearchDiscoveryTab = 'search' | 'ai' | 'similar'

/**
 * 解析输入是否以「找相似」快捷前缀开头（`sim ` / `similar ` / `相似 `）。
 * 只有前缀后跟着实际内容（去空白非空）才触发切换，避免刚输入前缀还没打词就误切。
 */
export function resolveSimilarModeInput(raw: string): { similarMode: boolean; query: string } {
  const m = raw.match(/^(?:sim|similar|相似|找相似)\s+(.+)$/i)
  if (!m) return { similarMode: false, query: raw }
  const rest = m[1]?.trim() ?? ''
  if (!rest) return { similarMode: false, query: raw }
  return { similarMode: true, query: rest }
}

/** 轻量判断输入更像「网址/域名（找相似）」还是「自然语言需求（AI 找站）」 */
export function detectDiscoveryIntent(raw: string): 'ai' | 'similar' | null {
  return classifyDiscoveryIntent(raw)
}
