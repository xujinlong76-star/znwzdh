/**
 * 搜索面板类型收敛点（search-command-panel-1130）。
 *
 * 现有类型散在四处，这里只做 re-export，不再定义第二份：
 *   - `SearchDiscoveryTab`：`lib/search-discovery-intent.ts`
 *   - 操作 / 工具 / 键盘导航：`lib/palette-actions.ts`
 *   - DIY 操作：`lib/modular/diy-palette-actions.ts`
 *   - 即输即算结果：面板实际用的 overlay 版 `lib/speculative.ts`
 *    （19 路检测器手写单文件；core 版 `packages/core/src/speculative-intent/`
 *     是按域拆分的另一份实现，两者检测器集合一致、仅 `color` 与
 *     `hash-calc` 的优先级顺序不同。本线不改解析逻辑、不新建第三套，
 *     面板继续以 overlay 版为事实来源）
 *   - 对比矩阵 / 架构配方：`lib/comparison.ts` / `lib/architecture-recipe.ts`
 *     是 `scripts/sync-core-mirrors.mjs` 生成的镜像（事实源在
 *     `packages/core/src/`，改动须走同步脚本，不得手改镜像一侧）
 *   - 零结果判定：`lib/search-panel.ts` 的 `planSearchPanel` 入参与出参
 *
 * 注意：`lib/search-panel.ts` 已有一个 `SearchPanelMode`
 *（`'hidden' | 'no-results' | 'outage'`，零结果判定用），与四状态
 * 模式不是一回事；四状态模式另起名 `SearchCommandMode`，不要复用。
 */
export type { SearchDiscoveryTab } from '@/lib/search-discovery-intent'
export type {
  PaletteActionEntry,
  PaletteActionId,
  PaletteActionOptions,
  PaletteNavEntry,
  PaletteNavKind,
  PaletteToolEntry,
} from '@/lib/palette-actions'
export type { DiyPaletteActionId, DiyPaletteActionItem } from '@/lib/modular/diy-palette-actions'
export type { SpeculativeIntentResult, SpeculativeIntentType } from '@/lib/speculative'
export type { TechComparisonMatrix } from '@/lib/comparison'
export type { ArchitectureRecipe } from '@/lib/architecture-recipe'
export type {
  SearchPanelAction,
  SearchPanelActionKind,
  SearchPanelInput,
  SearchPanelPlan,
} from '@/lib/search-panel'
export type { ActionIntentCardData } from '@/components/action-intent-card'

/**
 * 本地绑定（只供本文件内的 `CommandItemSource` 用）：`export type {...}
 * from` 只做 re-export，不在文件内建立名字，不补这一行 `CommandItemSource`
 * 里的 `DiyPaletteActionId` / `PaletteActionId` 就解析不到（TS2304，
 * 并连带让调用方的图标索引报 TS7053）。
 */
import type { DiyPaletteActionId } from '@/lib/modular/diy-palette-actions'
import type { PaletteActionId } from '@/lib/palette-actions'

/** 搜索面板四状态：全站检索 / AI 找站 / 找相似 / `>` 命令模式。 */
export type SearchCommandMode = 'search' | 'ai' | 'similar' | 'command'

/** `>` 命令模式的命令分组（渲染顺序即数组顺序：预设 → DIY → 系统 → 工具）。 */
export type CommandGroup = 'preset' | 'diy' | 'system' | 'tool'

export const COMMAND_GROUP_LABELS: Record<CommandGroup, string> = {
  preset: '界面排版预设',
  diy: 'DIY 排版操作',
  system: '系统开关与快捷操作',
  tool: '极速工具 · 即输即算',
}

export const COMMAND_GROUP_ORDER: CommandGroup[] = ['preset', 'diy', 'system', 'tool']

/** `>` 命令模式里一条可执行命令的执行源（执行逻辑仍在调用方复用已有 handler）。 */
export type CommandItemSource =
  | { kind: 'diy'; actionId: DiyPaletteActionId; presetId?: string }
  | { kind: 'action'; actionId: PaletteActionId }
  | { kind: 'tool'; toolId: string }

/** `>` 命令模式里的一条命令（渲染 + 过滤 + Tab 补全共用同一份数据）。 */
export interface CommandPaletteItem {
  /** 稳定 id（`command-${group}-${key}`，键盘导航与测试共用）。 */
  id: string
  group: CommandGroup
  /** 显示标题：预设只留中文名（括号英文后缀去掉，见 stripPresetEnglishSuffix）。 */
  title: string
  description: string
  /** 匹配用词：中文名 + 常见说法 + 罗马化 + 英文，空格分隔。 */
  keywords: string
  /** 真实存在的快捷键提示；没有就不写。 */
  hint?: string
  /** Tab 补全时填进 `>` 后面的文本（默认即标题）。 */
  completion: string
  source: CommandItemSource
}

/**
 * 预设中文名：去掉 `BUILTIN_DIY_PRESETS` 名字末尾括号里的英文后缀。
 * 只改显示，不动预设数据（`diy-presets.ts` 是与 home-diy-toolbar
 * 共用的共享资产，本线不碰）。
 *
 * `⚡ 极客高密终端 (Geek High-Density)` → `⚡ 极客高密终端`
 */
export function stripPresetEnglishSuffix(name: string): string {
  return name.replace(/\s*\([^()]*\)\s*$/, '').trim()
}
