'use client'

/**
 * 即输即算统一渲染（search-command-panel-1130）。
 *
 * 只收敛渲染，不新建解析：一行解析逻辑都不重写，四个检测器
 *（`parseSpeculativeIntent` / `parseTechComparisonQuery` /
 * `findMatchingArchitectureRecipe` / `/api/hub/intent/action`）
 * 仍在调用方算好后传进来；这里只决定「命中时在结果列表顶部出现
 * 哪张卡、按什么顺序出现」，不阻断下方站点检索。
 *
 * 渲染顺序与旧面板完全一致：极速工具 → 实操意图卡 → 推测意图卡 →
 * 技术选型对比卡 → 架构方案配方卡（→ 无配方时的 AI 生成入口）。
 * 极速工具行是键盘导航行，与站点行共用同一条 navItems 顺序，
 * 所以工具组也收进这里：`toolNavIndex` / `activeIndex` / `onToolSelect`
 * 由调用方按 `buildPaletteNavItems` 的顺序传进来，不得另起顺序。
 *
 * `NavDigitBadge` 与 `PALETTE_TOOL_ICONS` 原在 search-palette.tsx，
 * 只有工具组在用，随工具组一起搬到这里；search-palette 反过来 import。
 */
import dynamic from 'next/dynamic'
import {
  Activity,
  Binary,
  Braces,
  Calculator,
  CalendarDays,
  Clock,
  Fingerprint,
  Globe,
  Hash,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Network,
  Palette,
  PencilLine,
  Regex,
  Ruler,
  Scale,
  Sparkles,
  Terminal,
  Timer,
  Wrench,
} from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import type { SpeculativeIntentResult } from '@/lib/speculative'
import type { TechComparisonMatrix } from '@/lib/comparison'
import type { ArchitectureRecipe } from '@/lib/architecture-recipe'
import type { ActionIntentCardData } from '@/components/action-intent-card'
import type { PaletteToolEntry } from '@/lib/palette-actions'

// 四张「命中才出现」的富卡片：只有查询触发对应意图时才需要它们的代码。
// 静态导入会把投机解析、对比矩阵、架构配方三条知识库一起打进首屏。
const SpeculativeIntentCard = dynamic(
  () => import('@/components/speculative-intent-card').then((m) => m.SpeculativeIntentCard),
  { ssr: false },
)
const TechComparisonCard = dynamic(
  () => import('@/components/tech-comparison-card').then((m) => m.TechComparisonCard),
  { ssr: false },
)
const ArchitectureRecipeCard = dynamic(
  () => import('@/components/architecture-recipe-card').then((m) => m.ArchitectureRecipeCard),
  { ssr: false },
)
const ActionIntentCard = dynamic(
  () => import('@/components/action-intent-card').then((m) => m.ActionIntentCard),
  { ssr: false },
)

/**
 * 数字徽标（04 §4.2）：navItems 前 10 条（index 0..9）显示 1..9、0，
 * 第 11 条起不显示；行首、图标左侧，复用行内 kbd 样式；纯视觉辅助，
 * `aria-hidden="true"`（读屏器读行标题即可，Alt+数字的操作说明在底部提示行）。
 */
export function NavDigitBadge({ index }: { index: number }) {
  if (index < 0 || index > 9) return null
  const digit = index === 9 ? '0' : String(index + 1)
  return (
    <kbd
      aria-hidden="true"
      className="px-1.5 py-0.5 rounded border border-border/50 bg-muted/60 font-mono text-[10px] text-muted-foreground shrink-0"
    >
      {digit}
    </kbd>
  )
}

/** 极速工具行图标（P1 #8）：装饰性图标，与抽屉各 tab 的图标同口径 */
export const PALETTE_TOOL_ICONS: Record<string, typeof PencilLine> = {
  math: Calculator,
  json: Braces,
  base64: Binary,
  uuid: Fingerprint,
  timestamp: Clock,
  'date-to-ts': CalendarDays,
  color: Palette,
  regex: Regex,
  semver: Scale,
  'http-status': Activity,
  'hash-detect': Hash,
  'hash-calc': Hash,
  ip: Globe,
  cidr: Network,
  'byte-size': Ruler,
  jwt: KeyRound,
  cron: Timer,
  curl: Terminal,
  url: Link2,
}

export interface InstantIntentCardProps {
  /** 推测意图即时结果（`parseSpeculativeIntent`，19 路检测器，调用方算好） */
  speculativeResult: SpeculativeIntentResult | null
  /** 本地知识库对比矩阵（`parseTechComparisonQuery`） */
  comparisonMatrix: TechComparisonMatrix | null
  /** AI 实时对比矩阵（调用方异步取回，与本地矩阵二选一展示） */
  aiComparisonMatrix: TechComparisonMatrix | null
  aiComparisonLoading: boolean
  /** 本地配方库命中（`findMatchingArchitectureRecipe`） */
  architectureRecipe: ArchitectureRecipe | null
  /** AI 实时配方（调用方异步取回，与本地配方二选一展示） */
  aiRecipe: ArchitectureRecipe | null
  aiRecipeLoading: boolean
  /** 实操意图卡数据（调用方调 `/api/hub/intent/action` 取回） */
  actionIntentData: ActionIntentCardData | null
  actionIntentLoading: boolean
  /** 原始查询词（只用于无配方时的 AI 生成入口文案） */
  query: string
  /** 无配方时「AI 生成场景工作流」按钮的回调 */
  onGenerateRecipe: () => void
  /** 命中的极速工具行（`matchPaletteTools`，19 个零 RTT 工具的子集） */
  tools: PaletteToolEntry[]
  /** 工具行在 `buildPaletteNavItems` 扁平导航里的下标（调用方按 navIndexById 给） */
  toolNavIndex: (toolId: string) => number
  /** 当前键盘高亮的扁平下标 */
  activeIndex: number
  /** 点中工具行：把示例填回输入框（调用方 `handlePaletteTool`，面板不关闭） */
  onToolSelect: (tool: PaletteToolEntry) => void
}

export function InstantIntentCard({
  speculativeResult,
  comparisonMatrix,
  aiComparisonMatrix,
  aiComparisonLoading,
  architectureRecipe,
  aiRecipe,
  aiRecipeLoading,
  actionIntentData,
  actionIntentLoading,
  query,
  onGenerateRecipe,
  tools,
  toolNavIndex,
  activeIndex,
  onToolSelect,
}: InstantIntentCardProps) {
  return (
    <div data-testid="instant-intent-cards" className="contents">
      {/* 极速工具：19 个即输即算工具，回车把示例填回输入框，即时卡片当场算出结果 */}
      {tools.length > 0 && (
        <div className="border-b border-border/60">
          <div className="px-3.5 py-2 flex items-center gap-1.5 bg-emerald-500/5">
            <Wrench className="h-3.5 w-3.5 text-emerald-500" />
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">极速工具 · 即输即算</span>
          </div>
          <div className="p-1.5 space-y-0.5">
            {tools.map((tool) => {
              const idx = toolNavIndex(tool.id)
              const Icon = PALETTE_TOOL_ICONS[tool.id] ?? Wrench
              return (
                <div
                  key={tool.id}
                  role="option"
                  id={`navhub-search-opt-${idx}`}
                  data-nav-index={idx}
                  data-nav-item="tool"
                  aria-selected={idx === activeIndex}
                  onClick={() => onToolSelect(tool)}
                  className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                    idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                  }`}
                >
                  <NavDigitBadge index={idx} />
                  <span className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/15 flex items-center justify-center shrink-0">
                    <Icon className="h-4 w-4 text-emerald-500" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium truncate">{tool.label}</span>
                    <span className="block text-xs text-muted-foreground line-clamp-1 mt-0.5">
                      {tool.description}
                    </span>
                  </span>
                  <code
                    className="max-w-[38%] truncate rounded border border-border/50 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground shrink-0"
                    title={tool.sampleQuery}
                  >
                    {tool.sampleQuery}
                  </code>
                </div>
              )
            })}
          </div>
        </div>
      )}
      {actionIntentData && (
        <div className="p-2 border-b">
          <ActionIntentCard data={actionIntentData} />
        </div>
      )}
      {actionIntentLoading && !actionIntentData && (
        <div className="px-3 py-2 border-b bg-amber-500/5 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在分析实操意图并匹配王牌工具与 3 步解决方案...</span>
        </div>
      )}
      {speculativeResult && (
        <div className="p-2 border-b">
          <SpeculativeIntentCard result={speculativeResult} />
        </div>
      )}
      {(comparisonMatrix || aiComparisonMatrix) && (
        <div className="p-2 border-b">
          <TechComparisonCard matrix={(comparisonMatrix || aiComparisonMatrix)!} />
        </div>
      )}
      {aiComparisonLoading && !comparisonMatrix && !aiComparisonMatrix && (
        <div className="px-3 py-2.5 border-b bg-primary/5 flex items-center gap-2 text-xs text-primary">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在调取 AI 实时生成并排选型对比矩阵...</span>
        </div>
      )}
      {(architectureRecipe || aiRecipe) && (
        <div className="p-2 border-b">
          <ArchitectureRecipeCard recipe={(architectureRecipe || aiRecipe)!} />
        </div>
      )}
      {!architectureRecipe && !aiRecipe && query.trim().length >= 2 && !speculativeResult && !comparisonMatrix && !aiComparisonMatrix && (
        <div className="px-3 py-2 border-b bg-gradient-to-r from-primary/10 via-primary/5 to-transparent flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground flex items-center gap-1.5 truncate">
            <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" />
            <span className="truncate">搜场景不求人：基于馆藏定制「<strong className="text-foreground">{query.trim()}</strong>」全流程工具链</span>
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-6.5 px-2.5 text-[11px] gap-1 border-primary/30 text-primary hover:bg-primary/10 shrink-0"
            disabled={aiRecipeLoading}
            onClick={onGenerateRecipe}
          >
            {aiRecipeLoading ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>AI 编排中...</span>
              </>
            ) : (
              <>
                <Layers className="w-3 h-3" />
                <span>✨ AI 生成场景工作流</span>
              </>
            )}
          </Button>
        </div>
      )}
    </div>
  )
}
