'use client'

/**
 * `>` 命令模式面板（search-command-panel-1130）。
 *
 * 全仓唯一真正新增的路由前缀：输入框行首 `>` 即进入命令模式，面板只列
 * 系统命令（DIY 4 操作 + 4 预设 + 快捷操作 4 项 + 19 个极速工具的
 * 命令化子集）。数据源复用已有匹配层，不另起匹配逻辑：
 *   - 过滤词 ≥2 字：`matchPaletteActions` / `matchPaletteTools` /
 *     `matchDiyPaletteActions`（调用方按 `>` 后的过滤词算好传进来）；
 *   - 过滤词为空：`buildAllDiyCommandItems` + `buildPaletteActions` +
 *     `ZERO_RTT_TOOLS` 全量；
 *   - 过滤词 1 字：匹配层本身不接单字（`matchPaletteActions('切')`
 *     恒为 []），这里用 `filterCommandItems` 在全量上做子串 / 拼音
 *     回退过滤（与结果面板同一套 `matchSuggestionTextWithPinyin`）。
 *
 * Tab 在命令模式下是补全（不是切模式）：把首条命令的标题填进 `>` 后，
 * 由调用方在 keydown 里做；Shift+Tab 清空补全回 `>`。执行仍复用已有
 * handler（`handleDiyAction` / `handlePaletteAction` /
 * `handlePaletteTool`），本文件只负责渲染与上报点中哪一条。
 *
 * 预设只显示中文名（`stripPresetEnglishSuffix` 去掉括号英文后缀），
 * 行样式用中性灰 / 暖橙，不用旧面板的紫色胶囊；过长名称截断
 *（标题 truncate、描述 line-clamp-1，与 home-diy-toolbar 下拉同口径）。
 */
import {
  Accessibility,
  LayoutTemplate,
  Moon,
  PencilLine,
  Plus,
  RotateCcw,
  Share2,
  Sun,
  Upload,
  Wrench,
  X,
} from 'lucide-react'
import { matchSuggestionTextWithPinyin } from '@/lib/search-suggestions'
import {
  getPinyinKeysForTitle,
  type PaletteActionEntry,
  type PaletteActionId,
  type PaletteToolEntry,
} from '@/lib/palette-actions'
import {
  DIY_PALETTE_ACTION_DEFS,
  type DiyPaletteActionId,
  type DiyPaletteActionItem,
} from '@/lib/modular/diy-palette-actions'
import type { DIYPreset } from '@/lib/modular/diy-presets'
import {
  COMMAND_GROUP_LABELS,
  COMMAND_GROUP_ORDER,
  stripPresetEnglishSuffix,
  type CommandGroup,
  type CommandPaletteItem,
} from './searchPanel.types'
import { PALETTE_TOOL_ICONS } from './InstantIntentCard'

/** DIY 操作行图标：与结果面板的 DIY_ACTION_ICONS 同口径。 */
const DIY_COMMAND_ICONS: Record<DiyPaletteActionId, typeof PencilLine> = {
  edit: PencilLine,
  preset: LayoutTemplate,
  share: Share2,
  import: Upload,
  reset: RotateCcw,
}

/** 系统开关行图标（主题图标随深浅变，单独处理，不进这张表）。 */
const SYSTEM_COMMAND_ICONS: Record<Exclude<PaletteActionId, 'theme'>, typeof PencilLine> = {
  elder: Accessibility,
  'add-site': Plus,
  density: LayoutTemplate,
}

/**
 * `>` 空态的全量 DIY 命令（匹配层空查询返回 []，全量须从定义表展开）：
 * 4 个操作各一行，`preset` 定义展开为 4 个预设各一行。
 * 预设数据与应用逻辑不动，只消费 `BUILTIN_DIY_PRESETS`。
 */
export function buildAllDiyCommandItems(
  presets: Pick<DIYPreset, 'id' | 'name' | 'description'>[],
  opts?: { isEditingLayout?: boolean },
): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = []
  for (const def of DIY_PALETTE_ACTION_DEFS) {
    if (def.id === 'preset') {
      for (const preset of presets) {
        const title = stripPresetEnglishSuffix(preset.name)
        items.push({
          id: `command-preset-${preset.id}`,
          group: 'preset',
          title,
          description: preset.description,
          keywords: `${preset.name} ${preset.description} 预设 preset`,
          completion: title,
          source: { kind: 'diy', actionId: 'preset', presetId: preset.id },
        })
      }
      continue
    }
    const title = def.id === 'edit' && opts?.isEditingLayout ? '退出排版编辑模式' : def.title
    items.push({
      id: `command-diy-${def.id}`,
      group: 'diy',
      title,
      description: def.description,
      keywords: def.keywords.join(' '),
      hint: def.hint,
      completion: title,
      source: { kind: 'diy', actionId: def.id },
    })
  }
  return items
}

export interface CommandPaletteSourceLists {
  /** 快捷操作（空态传 `buildPaletteActions(opts)` 全量，有过滤词传匹配结果） */
  actions: PaletteActionEntry[]
  /** DIY 操作行（空态传 `buildAllDiyCommandItems` 全量，有过滤词传匹配结果） */
  diyItems: DiyPaletteActionItem[]
  /** 极速工具（空态传 `ZERO_RTT_TOOLS` 全量，有过滤词传匹配结果） */
  tools: PaletteToolEntry[]
}

/**
 * 匹配结果 → 命令列表（只做映射与分组排序，不过滤）：
 * 预设组在前，其次 DIY 操作、系统开关、极速工具；组内保持来源顺序。
 * 匹配层吐出的预设行标题是 `应用预设：⚡ 极客高密终端 (Geek High-Density)`，
 * 这里去掉 `应用预设：` 前缀与括号英文后缀，只留中文名。
 */
export function mapCommandItems(src: CommandPaletteSourceLists): CommandPaletteItem[] {
  const presetItems: CommandPaletteItem[] = []
  const diyItems: CommandPaletteItem[] = []
  for (const item of src.diyItems) {
    if (item.presetId) {
      const title = stripPresetEnglishSuffix(item.title.replace(/^应用预设：/, ''))
      presetItems.push({
        id: `command-preset-${item.presetId}`,
        group: 'preset',
        title,
        description: item.description,
        keywords: `${item.title} ${item.description} 预设 preset`,
        completion: title,
        source: { kind: 'diy', actionId: item.actionId, presetId: item.presetId },
      })
    } else {
      diyItems.push({
        id: `command-diy-${item.key}`,
        group: 'diy',
        title: item.title,
        description: item.description,
        keywords: `${item.title} ${item.description}`,
        hint: item.hint,
        completion: item.title,
        source: { kind: 'diy', actionId: item.actionId },
      })
    }
  }
  const systemItems: CommandPaletteItem[] = src.actions.map((action) => ({
    id: `command-action-${action.id}`,
    group: 'system',
    title: action.label,
    description: action.description,
    keywords: action.keywords,
    hint: action.hint,
    completion: action.label,
    source: { kind: 'action', actionId: action.id },
  }))
  const toolItems: CommandPaletteItem[] = src.tools.map((tool) => ({
    id: `command-tool-${tool.id}`,
    group: 'tool',
    title: tool.label,
    description: tool.description,
    keywords: tool.keywords,
    completion: tool.label,
    source: { kind: 'tool', toolId: tool.id },
  }))
  return [...presetItems, ...diyItems, ...systemItems, ...toolItems]
}

/**
 * 单字过滤词的回退过滤（匹配层不接单字查询）：
 * 与结果面板同一套容错匹配（归一化子串为主、Latin token 编辑距离容错、
 * 标题拼音第二通道），只在 `>` 后只有 1 个字时用。
 */
export function filterCommandItems(items: CommandPaletteItem[], filter: string): CommandPaletteItem[] {
  const q = filter.trim()
  if (!q) return items
  return items.filter((item) =>
    matchSuggestionTextWithPinyin(
      q,
      `${item.title} ${item.description} ${item.keywords}`,
      getPinyinKeysForTitle(item.title),
    ),
  )
}

function CommandItemIcon({ item, isDark }: { item: CommandPaletteItem; isDark: boolean }) {
  if (item.group === 'preset') {
    return (
      <span className="w-8 h-8 rounded-lg bg-orange-500/10 border border-orange-500/15 flex items-center justify-center shrink-0">
        <LayoutTemplate className="h-4 w-4 text-orange-600 dark:text-orange-400" />
      </span>
    )
  }
  if (item.group === 'diy' && item.source.kind === 'diy') {
    const Icon = DIY_COMMAND_ICONS[item.source.actionId]
    return (
      <span className="w-8 h-8 rounded-lg bg-muted/60 border border-border/50 flex items-center justify-center shrink-0">
        <Icon className="h-4 w-4 text-muted-foreground" />
      </span>
    )
  }
  if (item.group === 'system' && item.source.kind === 'action') {
    if (item.source.actionId === 'theme') {
      const Icon = isDark ? Sun : Moon
      return (
        <span className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/15 flex items-center justify-center shrink-0">
          <Icon className="h-4 w-4 text-amber-500" />
        </span>
      )
    }
    const Icon = SYSTEM_COMMAND_ICONS[item.source.actionId]
    return (
      <span className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/15 flex items-center justify-center shrink-0">
        <Icon className="h-4 w-4 text-amber-500" />
      </span>
    )
  }
  const Icon = PALETTE_TOOL_ICONS[item.source.kind === 'tool' ? item.source.toolId : ''] ?? Wrench
  return (
    <span className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/15 flex items-center justify-center shrink-0">
      <Icon className="h-4 w-4 text-emerald-500" />
    </span>
  )
}

/**
 * 面板底部键盘提示（原 search-palette.tsx 的 PaletteFooterHint，
 * search-command-panel-1130 补上 Tab / Space / `>` 说明）。
 *
 * 搜索态：`↑↓ 选择 · Enter 打开 · Tab 切模式 · Space 速览 · > 跑命令 · Esc 关闭`
 * 命令态：`↑↓ 选择 · Enter 立即执行 · Tab 补全命令 · Backspace 返回搜索 · Esc 关闭`
 */
export function PaletteFooterHint({ commandMode = false }: { commandMode?: boolean }) {
  const chip = (label: string) => (
    <kbd className="rounded border border-border/70 bg-background px-1 font-mono">{label}</kbd>
  )
  if (commandMode) {
    return (
      <>
        <span className="inline-flex items-center gap-1">
          {chip('↑')}
          {chip('↓')}
          {' '}选择
        </span>
        {' · '}
        <span className="inline-flex items-center gap-1">
          {chip('Enter')}
          {' '}立即执行
        </span>
        {' · '}
        <span className="inline-flex items-center gap-1">
          {chip('Tab')}
          {' '}补全命令
        </span>
        {' · '}
        <span className="inline-flex items-center gap-1">
          {chip('Backspace')}
          {' '}返回搜索
        </span>
        {' · '}
        <span className="inline-flex items-center gap-1">
          {chip('Esc')}
          {' '}关闭
        </span>
      </>
    )
  }
  return (
    <>
      <span className="inline-flex items-center gap-1">
        {chip('↑')}
        {chip('↓')}
        {' '}选择
      </span>
      {' · '}
      <span className="inline-flex items-center gap-1">
        {chip('Enter')}
        {' '}打开
      </span>
      {' · '}
      <span className="inline-flex items-center gap-1">
        {chip('Tab')}
        {' '}切模式
      </span>
      {' · '}
      <span className="inline-flex items-center gap-1">
        {chip('Space')}
        {' '}速览
      </span>
      {' · '}
      <span className="inline-flex items-center gap-1">
        {chip('>')}
        {' '}跑命令
      </span>
      {' · '}
      <span className="inline-flex items-center gap-1">
        {chip('Esc')}
        {' '}关闭
      </span>
    </>
  )
}

/**
 * 面板底部固定提示条（高 32px，桌面端可见）：左侧键盘提示，右侧 `> 命令` 入口。
 * 三个容器（空态 / AI·找相似 / 结果）与命令面板共用这一条，固定在面板底部、
 * 不随列表滚动。命令态下右侧入口换成 `Esc 返回搜索`（已在命令模式里）。
 */
export function SearchPanelBottomBar({
  commandMode = false,
  onEnterCommand,
}: {
  commandMode?: boolean
  onEnterCommand?: () => void
}) {
  return (
    <div className="hidden h-8 shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 text-[11px] text-muted-foreground sm:flex sm:pointer-coarse:hidden">
      <span className="flex min-w-0 items-center gap-1 truncate">
        <PaletteFooterHint commandMode={commandMode} />
      </span>
      {!commandMode && onEnterCommand ? (
        <button
          type="button"
          onClick={onEnterCommand}
          className="shrink-0 font-mono font-semibold text-foreground/80 hover:text-foreground cursor-pointer"
          title="输入 > 进入命令模式"
        >
          &gt; 命令
        </button>
      ) : (
        <span className="shrink-0 font-mono">Esc 返回搜索</span>
      )}
    </div>
  )
}

export interface SearchCommandPanelProps {
  /** 过滤后的命令列表（调用方按 `>` 后的过滤词算好，分组顺序已排好） */
  items: CommandPaletteItem[]
  /** 当前键盘高亮下标（-1 = 无高亮，回车执行首条） */
  activeIndex: number
  /** 当前是不是深色主题（只决定主题命令的图标是太阳还是月亮） */
  isDark: boolean
  onActiveChange: (index: number) => void
  onExecute: (item: CommandPaletteItem) => void
  onClose: () => void
}

export function SearchCommandPanel({
  items,
  activeIndex,
  isDark,
  onActiveChange,
  onExecute,
  onClose,
}: SearchCommandPanelProps) {
  let runningIndex = -1
  const groups = new Map<CommandGroup, CommandPaletteItem[]>()
  for (const item of items) {
    const list = groups.get(item.group) ?? []
    list.push(item)
    groups.set(item.group, list)
  }
  return (
    <div data-testid="search-command-panel" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2">
        <span className="flex items-center gap-2 text-xs font-semibold">
          <span className="flex h-5 w-5 items-center justify-center rounded bg-slate-900 font-mono text-[11px] font-bold text-orange-400">
            &gt;_
          </span>
          系统命令与排版预设
        </span>
        <span className="flex items-center gap-2">
          <span className="text-[11px] text-muted-foreground">Backspace 退回搜索</span>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            title="收起搜索面板 (Esc)"
            aria-label="收起搜索面板"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {items.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            没有匹配的命令，试试输入「极简」「深色」或「排版」
          </div>
        ) : (
          COMMAND_GROUP_ORDER.map((group) => {
            const list = groups.get(group)
            if (!list || list.length === 0) return null
            return (
              <div key={group} className="border-b border-border/60 last:border-b-0">
                <div className="px-3.5 py-2 flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-muted-foreground">
                    {COMMAND_GROUP_LABELS[group]}
                  </span>
                </div>
                <div className="p-1.5 pt-0 space-y-0.5">
                  {list.map((item) => {
                    runningIndex += 1
                    const idx = runningIndex
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`command-item-${item.id}`}
                        data-command-index={idx}
                        aria-selected={idx === activeIndex}
                        onMouseEnter={() => onActiveChange(idx)}
                        onClick={() => onExecute(item)}
                        className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                          idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                        }`}
                      >
                        <CommandItemIcon item={item} isDark={isDark} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium truncate">{item.title}</span>
                          <span className="block text-xs text-muted-foreground line-clamp-1 mt-0.5">
                            {item.description}
                          </span>
                        </span>
                        {item.hint ? (
                          <kbd className="px-1.5 py-0.5 rounded border border-border/50 bg-muted/60 font-mono text-[10px] text-muted-foreground shrink-0">
                            {item.hint}
                          </kbd>
                        ) : (
                          <span className="text-[11px] text-muted-foreground shrink-0">Enter 执行</span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })
        )}
      </div>
      <SearchPanelBottomBar commandMode />
    </div>
  )
}
