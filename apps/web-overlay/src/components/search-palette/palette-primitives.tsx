'use client'

/**
 * SearchPalette 基础件（2026-12-03 巨型组件拆分批一抽取）：
 * omni 命令薄壳、通道/操作/工具图标表、结果高亮与三件常驻提示组件。
 * 纯展示与纯函数，不持有面板状态；SearchPalette 主组件与结果分区共用。
 */
import { Fragment } from 'react'
import {
  Accessibility,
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
  LayoutTemplate,
  Link2,
  Network,
  Palette,
  PencilLine,
  Plus,
  Regex,
  RotateCcw,
  Ruler,
  Scale,
  Share2,
  Terminal,
  Timer,
  Upload,
} from 'lucide-react'
import { highlightParts } from '@/lib/highlight'
import type { DiyPaletteActionId } from '@/lib/modular/diy-palette-actions'
import type { PaletteActionId } from '@/lib/palette-actions'
import { matchQuicklinkCommand } from '@/lib/quicklinks'

/**
 * 04 §2.1：`parseOmniCommand` 是薄壳（写死）——签名与返回值保持不变，
 * 内部只调 `matchQuicklinkCommand`（唯一 bang 权威，内置引擎表
 * `DEFAULT_QUICKLINK_ENTRIES` 是全仓唯一定义点），不写任何正则、
 * 不维护引擎表；`/gh x` 不解析（裁决 D2）。未知前缀与无占位符模板
 * 在这里都映射为 null（OMNI 调用方行为不变），明示行由渲染层
 * 直接读 `matchQuicklinkCommand` 的结构化结果单独处理。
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

export const CHANNEL_LABELS: Record<string, string> = {
  exact: '精确',
  fts: '全文',
  pinyin: '拼音',
  semantic: '语义',
  personal: '个性化',
}

/** DIY 操作行图标（8c） */
export const DIY_ACTION_ICONS: Record<DiyPaletteActionId, typeof PencilLine> = {
  edit: PencilLine,
  preset: LayoutTemplate,
  share: Share2,
  import: Upload,
  reset: RotateCcw,
}

/** 万能栏操作行图标（P1 #8）：主题图标随深浅变，单独处理，不进这张表 */
export const PALETTE_ACTION_ICONS: Record<Exclude<PaletteActionId, 'theme'>, typeof PencilLine> = {
  elder: Accessibility,
  'add-site': Plus,
  density: LayoutTemplate,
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

/** 结果行文本高亮：命中片段上色，未命中原样（仅字面命中的词有高亮，拼音/语义召回本就无字面） */
export function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightParts(text, query).map((seg, i) =>
        seg.hit ? (
          <span key={i} className="text-primary font-semibold bg-primary/10 rounded-xs px-0.5">
            {seg.text}
          </span>
        ) : (
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  )
}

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

/**
 * 检索语法常驻提示（2026-11-29）：`#标签` / `@分类` / `-词` 三件套此前只在
 * 结果页（app/search/search-results.tsx）有说明，⌘K 面板里从没出现过——不写出来
 * 没人会去试一个不知道存在的语法。挂在面板 header 之下、输入框之外：不遮挡输入，
 * 也不参与卡片的悬浮显隐。纯提示，不加交互（可点的示例放在零结果引导里）。
 */
export function PaletteSyntaxHint() {
  return (
    <p
      data-search-syntax-hint=""
      className="flex flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-border/60 bg-muted/20 px-3 py-1 text-xs text-muted-foreground"
    >
      <span className="shrink-0">语法：</span>
      <kbd className="rounded border border-border/70 bg-background px-1 font-mono">#标签</kbd>
      <span>限定范围</span>
      <span aria-hidden="true">·</span>
      <kbd className="rounded border border-border/70 bg-background px-1 font-mono">@分类</kbd>
      <span>限定类目</span>
      <span aria-hidden="true">·</span>
      <kbd className="rounded border border-border/70 bg-background px-1 font-mono">-词</kbd>
      <span>排除关键词</span>
    </p>
  )
}

/**
 * 面板底部快捷键提示（04 §7.3）：文案一字不差——
 * `↑↓ 选择 · Enter 打开 · Alt+1–0 直达前 10 条 · Esc 关闭`
 *（`·` 为分隔，`–` 为 en dash；kbd 键位芯片只影响样式，不影响文案）。
 */
export function PaletteFooterHint() {
  return (
    <>
      <span className="inline-flex items-center gap-1">
        <kbd className="rounded border border-border/70 bg-background px-1 font-mono">↑</kbd>
        <kbd className="rounded border border-border/70 bg-background px-1 font-mono">↓</kbd>
        {' '}选择
      </span>
      {' · '}
      <span className="inline-flex items-center gap-1">
        <kbd className="rounded border border-border/70 bg-background px-1 font-mono">Enter</kbd>
        {' '}打开
      </span>
      {' · '}
      <span className="inline-flex items-center gap-1">
        <kbd className="rounded border border-border/70 bg-background px-1 font-mono">Alt+1–0</kbd>
        {' '}直达前 10 条
      </span>
      {' · '}
      <span className="inline-flex items-center gap-1">
        <kbd className="rounded border border-border/70 bg-background px-1 font-mono">Esc</kbd>
        {' '}关闭
      </span>
    </>
  )
}
