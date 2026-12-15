/**
 * 万能栏命令路由（双面板共享纯逻辑层）。
 *
 * 首页内联搜索面板（search-palette）与全局 ⌘K 面板（spotlight-modal）
 * 此前各自实现模式解析、指令过滤、键盘导航与 quicklink 判定，改一处
 * 漏一处。本模块是这些纯逻辑的唯一定义点：模式（`>` 指令 / `?` AI /
 * 默认检索）、极客微工具前缀、bang 引擎解析、指令过滤、键盘选择
 * 移动、quicklink 状态与投机意图分类都在这里，两个面板只消费结果。
 *
 * 不依赖 React；带副作用的检索状态机在 hooks/use-unified-omnibar.ts。
 */

import { findMatchingArchitectureRecipe, type ArchitectureRecipe } from '@/lib/architecture-recipe'
import { parseTechComparisonQuery, type TechComparisonMatrix } from '@/lib/comparison'
import { matchQuicklinkCommand, quicklinkFromFavorite, type QuicklinkEntry } from '@/lib/quicklinks'

export type QuicklinkMatch = ReturnType<typeof matchQuicklinkCommand>
import { parseSpeculativeIntent, type SpeculativeIntentResult } from '@/lib/speculative'

export type OmniMode = 'search' | 'command' | 'ai'

export interface OmniModeState {
  mode: OmniMode
  isCommandMode: boolean
  isAiMode: boolean
  /** 指令模式去掉 `>` 后的小写指令文本（非指令模式为空串） */
  cleanCmd: string
  /** AI 模式去掉 `?` / `ai ` 前缀后的提示文本（非 AI 模式为空串） */
  cleanAiPrompt: string
  /** 指令模式下命中的极客微工具前缀（如 b64/jwt），未命中为 null */
  geekTool: string | null
}

/** 极客微工具指令前缀：`> b64 ...` 等本地即时工具的入口词。 */
export const GEEK_TOOL_PREFIXES: readonly string[] = [
  'b64',
  'base64',
  'jwt',
  'time',
  'timestamp',
  'uuid',
  'hash',
  'sha256',
  'json',
  'url',
]

/** 解析查询的万能栏模式。`>` 开头是指令，`?` 或 `ai ` 开头是 AI，其余是默认检索。 */
export function parseOmniMode(query: string): OmniModeState {
  const isCommandMode = query.startsWith('>')
  const isAiMode = query.startsWith('?') || query.toLowerCase().startsWith('ai ')
  const cleanCmd = isCommandMode ? query.slice(1).trim().toLowerCase() : ''
  const cleanAiPrompt = isAiMode ? query.replace(/^[?]|ai\s+/i, '').trim() : ''
  const cleanCmdHead = cleanCmd.split(' ')[0] ?? ''
  const geekTool = isCommandMode && GEEK_TOOL_PREFIXES.includes(cleanCmdHead) ? cleanCmdHead : null
  return {
    mode: isCommandMode ? 'command' : isAiMode ? 'ai' : 'search',
    isCommandMode,
    isAiMode,
    cleanCmd,
    cleanAiPrompt,
    geekTool,
  }
}

/**
 * bang 引擎解析（薄壳，签名与历史实现保持不变）：内部只调
 * `matchQuicklinkCommand`（唯一 bang 权威，内置引擎表
 * `DEFAULT_QUICKLINK_ENTRIES` 是全仓唯一定义点），不写正则、
 * 不维护引擎表；`/gh x` 不解析。未知前缀与无占位符模板映射为 null。
 */
export function parseOmniCommand(raw: string): { engine: string; engineName: string; term: string; url: string } | null {
  const hit = matchQuicklinkCommand(raw, [])
  if (hit.kind !== 'hit' || !hit.url) return null
  return {
    engine: hit.entry.quickPrefix,
    engineName: hit.entry.title,
    term: hit.arg,
    url: hit.url,
  }
}

export interface OmniCommandLike {
  id?: string
  title: string
  description?: string
  category?: string
}

/** 指令模式按 cleanCmd 过滤指令列表（id/标题/描述/分类子串匹配，空指令全量）。 */
export function filterOmniCommands<T extends OmniCommandLike>(commands: readonly T[], cleanCmd: string): T[] {
  if (!cleanCmd) return [...commands]
  return commands.filter(
    (cmd) =>
      (cmd.id ?? '').includes(cleanCmd) ||
      cmd.title.toLowerCase().includes(cleanCmd) ||
      (cmd.description ?? '').toLowerCase().includes(cleanCmd) ||
      (cmd.category ?? '').toLowerCase().includes(cleanCmd),
  )
}

/**
 * 键盘选择移动：循环包裹（与两面板历史行为一致）——
 * 向下：未选（<0）→ 0，否则 (prev+1) % count；
 * 向上：未选或已在首项 → count-1，否则 prev-1。
 * count<=0 时保持未选（-1）。
 */
export function moveOmniSelection(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return -1
  if (delta === 1) return current < 0 ? 0 : (current + 1) % count
  return current <= 0 ? count - 1 : current - 1
}

export interface OmniQuicklinkState {
  entries: QuicklinkEntry[]
  match: QuicklinkMatch
  /** 默认检索模式且命中带 URL 的 quicklink 时为 true */
  active: boolean
  /** quicklink 行占用的导航位偏移（0 或 1） */
  offset: 0 | 1
}

/**
 * 由收藏条目构建 quicklink 状态。只在默认检索模式激活：
 * 指令/AI 模式下查询不会命中前缀，这里再卡一次模式，双重保险。
 * 命中时 quicklink 行占导航位 0，其余行整体后移一位（offset=1）。
 */
export function buildQuicklinkState(
  favoriteItems: readonly Parameters<typeof quicklinkFromFavorite>[0][],
  query: string,
  mode: OmniMode,
): OmniQuicklinkState {
  const entries = favoriteItems
    .map((fav) => quicklinkFromFavorite(fav))
    .filter((e): e is QuicklinkEntry => e !== null)
  const match = matchQuicklinkCommand(query, entries)
  const active = mode === 'search' && match.kind === 'hit'
  const offset: 0 | 1 = active && match.kind === 'hit' && match.url ? 1 : 0
  return { entries, match, active, offset }
}

export interface OmniIntentState {
  /** 0-RTT 投机即时计算结果（算式/CIDR/UUID/时间戳/色值/cron/base64） */
  speculative: SpeculativeIntentResult | null
  /** 技术对比矩阵（本地规则命中） */
  comparison: TechComparisonMatrix | null
  /** 架构方案配方（本地规则命中） */
  architecture: ArchitectureRecipe | null
}

/**
 * 投机意图分类：三个本地即时意图解析的统一入口。
 * speculativeEnabled 对应用户「0-RTT 推测意图即时计算」开关，关掉后
 * 不产出即时结果卡（开关必须真实生效，界面不许说假话）。
 */
export function classifyOmniIntent(query: string, speculativeEnabled: boolean): OmniIntentState {
  return {
    speculative: speculativeEnabled ? parseSpeculativeIntent(query) : null,
    comparison: parseTechComparisonQuery(query),
    architecture: findMatchingArchitectureRecipe(query),
  }
}
