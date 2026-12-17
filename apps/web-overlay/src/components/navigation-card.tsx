'use client'

import Link from 'next/link'
import { getIdentity } from '@/lib/identity'
import { reportClick } from '@/lib/navhub-api/search'
import { recordOfflineVisit } from '@/lib/offline-recent'
import dynamic from 'next/dynamic'
import { useEffect, useRef, useState, type ComponentType } from 'react'
import type { NavigationSubItem } from '@/types/navigation'
import { SiteFavicon, extractFaviconMonogram, getDeterministicGradient } from '@/components/site-favicon'
import { resolveSiteThumbnail, type SiteThumbnail } from '@/lib/site-thumbnails'
import { FavoriteButton } from '@/components/favorite-button'
import type { SiteConfig } from '@/types/site'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { Eye, EyeOff, Star, Zap, Pin, Info, Copy, ArrowUpToLine, GripVertical, Check, ExternalLink } from 'lucide-react'
import { useAlternativesPrefetch } from '@/hooks/use-site-alternatives'
import { Button } from '@/registry/new-york/ui/button'
import type { CardMoveDirection } from '@/lib/modular/diy-drag'
import { bentoSpanGridClass } from '@/lib/modular/diy-drag'
import { isSafeHttpUrl, type SiteCardSpan, type SiteQuickLink } from '@/lib/modular/workspace-layout-v2'
import { toast } from "@/components/ui/use-toast"
import type { CardDisplayMode } from '@/lib/modular/use-home-diy'
import { normalizeCardDisplayMode } from '@/lib/modular/card-display-modes'
// 性能优化（2026-12-12）：8 种扩展展示变体（1,401 行，约 52KB）仅在非 standard/compact/rich 模式渲染，
// 改为按需 dynamic 加载（保留 SSR 默认值，不破坏 /vm/[mode] Zero-CLS），默认标准模式首屏不再预付该 chunk。
const NavigationCardVariant = dynamic(
  () => import('@/components/navigation-card-variants').then((m) => m.NavigationCardVariant),
)
import { useBrowseSiteItemController, type SiteItemController } from '@/components/site-item-shell'
import { useCardFeatureMask } from '@/lib/modular/feature-mask-store'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/safe-url'
import { SiteCard } from '@/components/site-card'
import { buildDeadLinkWaybackUrl } from '@/lib/dead-link'
import { healthDotClass, isFailingHealthState, showHealthBadgeOnCard, siteHealthState, siteHealthTitle, type SiteHealthState } from '@/lib/site-health'
import { compactDecisionBadge } from '@/lib/site-decision-badges'
import { cleanCardDescription } from '@/lib/card-description'
import { SiteSignalMeta } from '@/components/site-signal-meta'
import type { SiteCardSignal } from '@/lib/site-signals' 
import { tagSlug } from '@/lib/seo/tag-slug'
import { useExternalLinkTarget } from '@/lib/user-preferences'
import { NumberDialBadge } from '@/components/number-dial-badge'
import { resolveBatchKeyboardAction } from '@/lib/batch-keyboard'
import {
  isAnyDialogOpen,
  isAnyMenuOpen,
  isDragHandleFocused,
  isEventTargetTyping,
} from '@/lib/keyboard-guards'
import { useMediaQueryMatch } from '@/components/initial-view-mode-context'

/**
 * 视觉缩略图（P1 #9：视觉卡片——缩略图一半）。
 *
 * 只渲染解析器已经确认的真实图片（品牌图标 / 自定义 icon / favicon 代理，
 * 见 lib/site-thumbnails.ts），不编造、不接截图服务。盒子尺寸由调用方
 * 固定（横幅 h-28 / 标准卡大图标 w-12 h-12），图片懒加载、加载失败时
 * 回落为与图标管线同款的确定性渐变首字母徽标——盒子尺寸不变，所以
 * 图片无论成功、失败还是还在加载，卡片都不会发生布局偏移。
 * 图片本身是装饰性的（标题已是链接文本），aria-hidden，不进读屏。
 */
function CardThumbnailVisual({
  thumbnail,
  title,
  boxClassName,
  imgClassName,
  monogramClassName,
  // P2-11：与 imgClassName 的 CSS 显示尺寸一致（rich 56 / 默认 36），让 <img>
  // 自带宽高、盒子尺寸不依赖父级 class；object-contain 下图片按原比例缩放，
  // 宽高属性只定纵横比预留、不拉伸图片。
  imgWidth,
  imgHeight,
  noBackdrop = false,
}: {
  thumbnail: SiteThumbnail
  title: string
  boxClassName: string
  imgClassName: string
  monogramClassName: string
  imgWidth: number
  imgHeight: number
  noBackdrop?: boolean
}) {
  "use memo"
  const [imgFailed, setImgFailed] = useState(false)
  const [prevSrc, setPrevSrc] = useState(thumbnail.src)
  // 与 SiteFavicon 同款的换源复位：同一位置复用给另一站点时，
  // 旧图的失败态不能把新图也钉死成首字母徽标。
  // 用 state 存上一次 src（React 官方「渲染期调整 state」模式）而非 ref：
  // 渲染期写 ref 会让 React Compiler 对本组件 bailout（2026-12-04 试点改写，
  // 行为等价：setImgFailed(false) 在已为 false 时为无操作）。
  if (prevSrc !== thumbnail.src) {
    setPrevSrc(thumbnail.src)
    setImgFailed(false)
  }
  const gradient = getDeterministicGradient(title || 'navhub')
  const monogram = extractFaviconMonogram(title || '')
  const hasValidSrc = Boolean(thumbnail.src && thumbnail.src.trim().length > 0)
  const showBackdrop = !noBackdrop || imgFailed || !hasValidSrc
  return (
    <div
      aria-hidden="true"
      className={cn('relative flex items-center justify-center overflow-hidden select-none', boxClassName)}
      style={showBackdrop ? { background: gradient.cssGradient } : undefined}
    >
      {hasValidSrc && !imgFailed ? (
        <img
          src={thumbnail.src}
          alt=""
          width={imgWidth}
          height={imgHeight}
          loading="lazy"
          decoding="async"
          draggable={false}
          className={cn('relative z-10', imgClassName)}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span
          className={cn('font-bold leading-none drop-shadow-xs', monogramClassName)}
          style={{ color: gradient.textColor }}
        >
          {monogram}
        </span>
      )}
    </div>
  )
}

/**
 * 健康徽标（03 §4.2：与速览弹窗同款式——圆点 + 文案）。
 *
 * 渲染用 `siteHealthState()` 的分级（不用旧二元口径）；`state` 为 null
 * （未巡检）时调用方不渲染本组件——徽标只在有巡检事实时出现，不占位、
 * 不写“检测中”。徽标是纯展示信息，不做成按钮；`title` 悬停是补充信息，
 * 种类文案本身已在可见文本里（§7）。零新增请求：health 随分片静态下发。
 *
 * 2026-11-25 UI 评审 P1-4：① 圆点配色走 healthDotClass() 的 Token
 * （bg-success / bg-pinned / bg-destructive），不再用 raw emerald/amber/rose；
 * ② 静态快照不再 animate-pulse（脉动暗示实时监控，数据其实随分片下发）；
 * ③ 延迟数字不再进徽标正文（可访问 7035ms 与绿灯并列是矛盾信号），
 * 完整「HTTP code · latency · 巡检日期」留在 title；>1s 延迟由文案分档
 * （响应较慢/缓慢）并转琥珀警示档，详见 site-health.ts。
 *
 * “看存档”只在疑似失效 / 已失效时出现：卡片没有 `createdAt`（导航 JSON
 * 无此字段），一律用 `*` 回落（最新快照），`title` 写明“查看最近存档快照”，
 * 不编一个假时间戳（§4.3）。徽标本体留在 pointer-events-none 的内容层里
 * （点徽标仍是点卡片、打开原站），只有“看存档”链接本身可点。
 */
function CardHealthBadge({
  href,
  health,
  state,
}: {
  href: string
  health: NavigationSubItem['health']
  state: SiteHealthState
}) {
  "use memo"
  const title = siteHealthTitle(health)
  const showArchive = state.state === 'dead' || state.state === 'suspect-soft404'
  return (
    <span
      // nav-site-health-badge：展示分层窄容器规则的钩子（<640px 容器内只留圆点，
      // 藏文案与存档链，见 display-mode.css @container 块）。
      className="nav-site-health-badge inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground"
      title={title ?? undefined}
    >
      <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', healthDotClass(state))} />
      <span className="nav-site-health-label">{state.label}</span>
      {showArchive && (
        <a
          href={buildDeadLinkWaybackUrl(href)}
          target="_blank"
          rel="noopener noreferrer nofollow"
          title="查看最近存档快照"
          className="nav-site-health-archive pointer-events-auto underline underline-offset-2 hover:text-foreground"
        >
          看存档
        </a>
      )}
    </span>
  )
}

/**
 * 「只看失效」开关（03 §7，show-failing-only）：默认关闭，只在用户主动
 * 打开时生效；开关状态不进 URL、不持久化（纯视图筛选，刷新即复位）。
 * 列表方持有 `checked` 状态、把 `showFailingOnly` 透传给每张卡片；
 * 开关打开且无失败时，列表方显示空态文案 `ALL_SITES_ACCESSIBLE_EMPTY_TEXT`。
 */
export function FailingOnlyToggle({
  checked,
  onChange,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  "use memo"
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="只看失效站点"
      title="只显示巡检异常的站点"
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background/60 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
    >
      <span
        aria-hidden="true"
        className={cn('h-2 w-2 rounded-full', checked ? 'bg-rose-500' : 'bg-muted-foreground/50')}
      />
      <span>只看失效</span>
    </button>
  )
}

/** 「只看失效」开关打开且无失败时的空态文案（03 §7）。 */
export const ALL_SITES_ACCESSIBLE_EMPTY_TEXT = '全部站点均可访问'

export interface NavigationCardProps {
  item: NavigationSubItem
  siteConfig?: SiteConfig
  onPeek?: (item: NavigationSubItem) => void
  cardDisplayMode?: CardDisplayMode
  /**
   * 「只看失效」开关（03 §7）：打开时只留失效侧卡片，其余整卡不渲染、不占位。
   * 默认关闭；开关状态不进 URL、不持久化（纯视图筛选，刷新即复位），
   * 状态由列表方持有（见 FailingOnlyToggle），卡片只按它过滤自己。
   */
  showFailingOnly?: boolean
  isPinnedInCategory?: boolean
  onTogglePinInCategory?: (siteId: string) => void
  isDraggable?: boolean
  sourceCategoryId?: string
  /** 多选模式：点击卡片 = 切换选中，而不是打开站点 */
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: (siteId: string) => void
  /** 指向页面里唯一的键盘操作说明元素（sr-only），避免每张卡各渲染一份 */
  keyboardHintId?: string
  isEditingLayout?: boolean
  isSpeedDialPinned?: boolean
  onToggleSpeedDialPin?: (siteId: string) => void
  linkTarget?: '_blank' | '_self'
  externalRel?: string
  /**
   * 卡片 ⋯ 菜单的移动回调（编辑态由 navigation-category-section 传入，
   * 走 use-home-diy-grid 的置顶列表重排；不传则不渲染菜单）。
   * 与拖拽互为等效替代（WCAG 2.2 2.5.7），不依赖任何拖拽库。
   */
  onMoveCard?: (cardId: string, direction: CardMoveDirection) => void
  /** 该卡在当前显示列表里的序号（菜单的禁用态与播报用） */
  cardIndex?: number
  /** 当前显示列表的总卡数 */
  cardTotal?: number
  /**
   * 数字直达坞映射位（1~9）：由 navigation-content 的 buildDialMap 算出并透传，
   * 挂载前为 undefined（SSR 与首帧不渲染角标）。有值时卡片图标右下角画角标，
   * 主锚点的 aria-keyshortcuts 追加该数字。
   */
  dialDigit?: number
  /** 该站绑定的自定义快拨位（'1'~'0'，Ctrl+Shift+数字）：只进 aria-keyshortcuts，不画角标 */
  quickDialDigit?: string
  /** 全站标题索引：卡片 ⋯ 菜单绑定快拨位时，报出被顶掉站点的站名 */
  siteTitleById?: ReadonlyMap<string, string>
  /** Phase 3：单卡 Bento 异形尺寸（1x1 / 2x1 / 2x2）与切换回调 */
  bentoSpan?: SiteCardSpan
  /**
   * 卡片决策信号（批量端点回填：价格徽 + 分类名次分位）。健康仍走
   * 分片 health 的 CardHealthBadge（口径更细），信号行不重复报健康。
   * 无信号/无数据时不渲染信号行，宁缺勿假。
   */
  signal?: SiteCardSignal | null
  customQuickLinks?: SiteQuickLink[]
  onChangeBentoSpan?: (span: SiteCardSpan, siteId?: string, containerId?: string, title?: string) => void
  /** Phase 3：DIY 多选/框选高亮与 Cmd/Shift 点选回调 */
  isDiySelected?: boolean
  onDiySelectClick?: (e: React.MouseEvent, siteId?: string, containerId?: string) => void
}

/**
 * 导航站点卡片：站点图标、标题、描述与标签，支持置顶、拖拽、多选、速览与 Bento 跨度。
 * @param item 站点条目
 * @param onPeek 速览回调
 * @param showFailingOnly 是否只显示故障站点
 * @param cardDisplayMode 卡片展示模式
 * @param isPinnedInCategory 是否在分类内置顶
 * @param onTogglePinInCategory 分类内置顶切换回调
 * @param isDraggable 是否可拖拽
 * @param sourceCategoryId 来源分类 id
 * @param selectable 是否可多选
 * @param selected 是否已选中
 * @param onToggleSelect 选中切换回调
 * @param keyboardHintId 键盘操作说明 id
 * @param isEditingLayout 是否编排态
 * @param isSpeedDialPinned 是否钉在速览坞
 * @param onToggleSpeedDialPin 速览坞置顶切换回调
 * @param linkTarget 链接打开方式
 * @param externalRel 外链 rel
 * @param onMoveCard 移动卡片回调
 * @param cardIndex 卡片序号
 * @param cardTotal 卡片总数
 * @param dialDigit 拨号数字
 * @param quickDialDigit 快拨数字
 * @param siteTitleById 全站标题索引
 * @param bentoSpan Bento 跨度
 * @param customQuickLinks 自定义快捷链接
 * @param onChangeBentoSpan Bento 跨度变化回调
 * @param isDiySelected 是否 DIY 已选
 * @param onDiySelectClick DIY 选中点击回调
 * @returns 导航站点卡片
 */
// React Compiler 第二批：父级 NavigationCategorySection 已编译，Compiler 对
// JSX 元素的 memo 化接管原 memo() 外层包装的 props bailout，故移除包装。
export interface SiteCardBodyProps extends NavigationCardProps {
  controller: SiteItemController
  isDiySelected: boolean
  isMergeTarget: boolean
  keyboardDragActive: boolean
  renderDragControls: (sizeClass: string) => React.ReactNode
}

/**
 * 卡片共享渲染体（Wave 2 §2.2 分层）：全部形态（Bento/紧凑/富卡/标准/变体）
 * 的渲染与键盘模型只写一份，浏览层与编辑层共用。两层差异只经注入参数
 * 表达：controller（浏览基座或编辑完整版）、DIY 选中/合并态、键盘拖拽
 * 活跃态、拖拽手柄+⋯菜单渲染器。浏览层注入恒为 false/null（与分层前
 * 非编辑态逐字等价），编辑层由 site-card-edit-tier.tsx 注入真实订阅。
 */
export function SiteCardBody({
  item,
  onPeek,
  showFailingOnly = false,
  cardDisplayMode = 'standard',
  isPinnedInCategory = false,
  onTogglePinInCategory,
  selectable = false,
  selected = false,
  onToggleSelect,
  keyboardHintId,
  isSpeedDialPinned = false,
  onToggleSpeedDialPin,
  linkTarget: propLinkTarget = '_blank',
  externalRel = 'noopener noreferrer nofollow',
  dialDigit,
  quickDialDigit,
  bentoSpan = '1x1',
  signal,
  customQuickLinks,
  controller,
  isDiySelected,
  isMergeTarget,
  keyboardDragActive,
  renderDragControls,
}: SiteCardBodyProps) {
  "use memo"
  // 速览按钮 hover/focus 150ms 后静默预取平替：快速划过不发请求，点击命中缓存不闪骨架屏
  const { prefetchProps: peekPrefetchProps, cancelPrefetch: cancelPeekPrefetch } = useAlternativesPrefetch(
    item.hubId ?? item.id,
  )
  const [engaged, setEngaged] = useState(false)
  // 触屏默认已接合（2026-12-01 进化轮）：标准卡操作栏只在 engaged 后才挂载，
  // 而触屏上首次点按既触发 pointerenter 接合、又命中整卡外链直接跳走，
  // 操作栏实际不可达。口径与 globals.css 的 .nav-card-actionbar 兜底
  // `@media (hover: none), (any-pointer: coarse)` 完全一致：CSS 负责
  // “挂载后可见”，这里负责“触屏上挂载”。水合安全：useMediaQueryMatch
  // 在 SSR 与首帧水合返回 false，挂载后才对齐，桌面端行为零变化。
  const isCoarsePointer = useMediaQueryMatch('(hover: none), (any-pointer: coarse)')
  const linkTarget = useExternalLinkTarget(propLinkTarget)
  const isEditingLayout = controller.isEditingLayout
  const { effectiveCardElements, tooltipsHidden } = useCardFeatureMask()
  const isCapsuleCollapsed = !effectiveCardElements.showDescription && !effectiveCardElements.showTags

  /**
   * 健康徽标已恢复（2026-11-12 移除，hubId 打通后恢复，见 03 §4.1）：
   * 卡片数据来自静态导航 JSON，hubId 打通后分片自带巡检 health，
   * 徽标按 siteHealthState() 的分级渲染；未巡检（healthState 为 null）
   * 时不渲染任何徽标位、不占位、不写“检测中”——与移除前的无徽标视觉一致。
   */
  const healthState = siteHealthState(item.health)
  const decisionBadge = compactDecisionBadge(item)
  const decisionBadgeNode = decisionBadge ? (
    <span
      title={decisionBadge.title}
      data-testid="card-decision-badge"
      className={cn(
        'inline-flex items-center shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium leading-tight',
        decisionBadge.tone === 'success' && 'bg-success/10 text-success-foreground border-success/20',
        decisionBadge.tone === 'info' && 'bg-primary/10 text-primary border-primary/20',
        decisionBadge.tone === 'muted' && 'bg-muted text-muted-foreground border-border/60',
      )}
    >
      {decisionBadge.label}
    </span>
  ) : null
  const hasSignalMeta = Boolean(signal && (signal.pricing || signal.categoryRank))
  const signalMetaNode = hasSignalMeta ? (
    <SiteSignalMeta signal={signal!} includeHealth={false} />
  ) : null

  /**
   * 主锚点的键盘快捷键说明（读屏播报）：基础是 Space 速览 + → 进操作区；
   * 有数字直达位时追加该数字，有自定义快拨位时追加 Ctrl+Shift+数字。
   * 角标本体是 aria-hidden 的装饰，快捷键信息只走这一处。
   */
  const dialKeyshortcuts = [
    'Space',
    'ArrowRight',
    ...(dialDigit ? [String(dialDigit)] : []),
    ...(quickDialDigit ? [`Ctrl+Shift+${quickDialDigit}`] : []),
  ].join(' ')

  const handlePruneSite = controller.handlePruneSite
  const handleToggleSpeedDial = controller.handleToggleSpeedDial
  // 点卡片标签：编排态不动作，多选态切换选中
  const handleTagClick = (e: React.MouseEvent) => {
    if (isEditingLayout) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (!selectable) return
    e.preventDefault()
    e.stopPropagation()
    onToggleSelect?.(item.id)
  }
  const topAlternative = controller.topAlternative

  /**
   * 卡片的键盘模型：**整卡只有一个 Tab 停留点**（主链接）。
   *
   * 原实现给卡片根节点 tabIndex=0，加上主链接、置顶、速览、工作台、收藏
   * 五个按钮，一张卡有 6 个停留点——千站首页要按约 6000 次 Tab 才能走完，
   * 键盘用户实际上到不了页尾。现在：
   *   - 主链接是唯一 Tab 停留点（Enter 打开，Space 速览）；
   *   - → 键进入卡片操作区，操作区内 ←/→ 切换、Esc 回到主链接；
   *   - 操作按钮 tabIndex=-1，仍可被读屏浏览模式访问，也保留鼠标行为。
   * 这是 WAI-ARIA 复合控件（toolbar/grid）的常规做法：一个入口 + 方向键内部导航。
   */
  const linkRef = useRef<HTMLAnchorElement>(null)

  // 卡片键盘操作：多选态 Space/Enter 切换选中、Delete 批量移除，空格速览、方向键进操作区
  const handleKeyDown = (e: React.KeyboardEvent<HTMLAnchorElement>) => {
    // 多选模式：Space/Enter 切换选中（不再 Peek/导航），Delete/Backspace
    // 走批量移除（11b，带撤销）：判定走 lib/batch-keyboard.ts 的纯函数，与
    // window 层 useBatchKeyboard 同源，卡片级只处理 toggle-focused，其余
    // kind 不拦冒泡、由 window 层执行；单卡隐藏 handlePruneSite 只在
    // 非多选态走（下面的分支不在本 if 块内）。
    // <a> 的 Enter 原生激活拦不住，window 冒泡 preventDefault 来不及，必须卡片级拦截。
    // 拖拽进行中一律让位给 dnd-kit；守卫放行（弹窗/菜单打开等）时也不落回旧逻辑，
    // 多选态下 Space/Enter 永不 Peek、永不导航；Delete/Backspace 走批量移除，
    // 不走单卡隐藏 handlePruneSite。
    if (
      selectable &&
      (e.key === ' ' || e.code === 'Space' || e.key === 'Enter' || e.key === 'Delete' || e.key === 'Backspace')
    ) {
      if (keyboardDragActive) return
      const action = resolveBatchKeyboardAction(
        {
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          isComposing: e.nativeEvent.isComposing,
        },
        {
          composing: e.nativeEvent.isComposing ?? false,
          typing: isEventTargetTyping(e.nativeEvent),
          dialogOpen: isAnyDialogOpen(),
          menuOpen: isAnyMenuOpen(),
          editingLayout: isEditingLayout,
          dragHandleFocused: isDragHandleFocused(),
        },
        { surface: 'home', inBatchMode: true, focusedSiteId: item.id },
      )
      if (action?.kind === 'toggle-focused') {
        e.preventDefault()
        e.stopPropagation()
        onToggleSelect?.(item.id)
        return
      }
      // 11b：Delete/Backspace 在多选态已是批量移除（带撤销），不再是 ignore。
      // 非 toggle-focused 的 kind 一律直接 return，不拦冒泡，window 层
      // use-batch-keyboard 接到 batch-remove 后执行真正的批量移除。
      return
    }
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault()
      onPeek?.(item)
      return
    }
    if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey || isEditingLayout))) {
      e.preventDefault()
      handlePruneSite(e)
      return
    }
    if (e.key === 'ArrowRight') {
      const card = (e.currentTarget as HTMLElement).closest('[data-navhub-site-id]')
      const first = card?.querySelector<HTMLElement>('[data-card-action]')
      if (first) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  /** 操作区内方向键导航：←/→ 移动，Esc 回到主链接 */
  const handleActionsKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // P0-3/P0-4：漫游处理器挂在卡片根节点（覆盖内容层的标签/平替与底栏按钮），
    // 事件会从卡片内所有可聚焦元素冒泡上来；只有事件源本身就是某个
    // [data-card-action]（或其子节点）时才处理。否则——例如焦点在覆盖层 <a> 上
    // 按 →，它自己的 handleKeyDown 已把焦点挪到首个动作——这里再处理就会
    // 连挪两次。守卫保证每个按键只被处理一次。
    if (!(e.target as HTMLElement | null)?.closest?.('[data-card-action]')) {
      return
    }
    // 键盘拖拽进行中（Space 已拿起卡片）且焦点就在拖拽手柄上：
    // ←/→/Esc 归 dnd-kit KeyboardSensor——它在 document 捕获阶段监听，
    // 先于这里收到事件；这里再 preventDefault + 挪焦点，方向键就只动
    // 焦点、拖不动卡片，Esc 还会把焦点抢回主链接。所以直接放行，
    // 一个键也不拦；拖拽结束（放下/取消）后漫游自动恢复。
    if (
      keyboardDragActive &&
      (document.activeElement as HTMLElement | null)?.hasAttribute('data-diy-drag-handle')
    ) {
      return
    }
    const actions = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('[data-card-action]'),
    )
    const index = actions.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      actions[index + 1 < actions.length ? index + 1 : 0]?.focus()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (index <= 0) linkRef.current?.focus()
      else actions[index - 1]?.focus()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      linkRef.current?.focus()
    }
  }

  const handleWorkbenchPin = controller.handleWorkbenchPin
  // 点分类置顶按钮：转交给站点控制器处理
  const handleCategoryPin = (e: React.MouseEvent) => {
    controller.handleCategoryPin?.(e)
  }
  const selectionClass = controller.selectionClass
  const hasSiteDetail = !item.id.startsWith('custom_site_')
  const siteDetailHref = `/site/${encodeURIComponent(item.id)}`
  const thumbnail = resolveSiteThumbnail(item)

  /** 标题/详情与整卡同语义：多选时不导航，只切换选中 */
  const handleDetailClick = (e: React.MouseEvent) => {
    if (isEditingLayout) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (!selectable) return
    e.preventDefault()
    e.stopPropagation()
    onToggleSelect?.(item.id)
  }

  const handleCopyLink = controller.handleCopyLink

  /**
   * 卡片的内容层：外链覆盖层之下/之上的兄弟层。
   *
   * 结构纪律（与 tag-results-board 同一套）：**外链 <a>、标题内链、操作按钮
   * 三者是兄弟节点，任何 `<a>` 都不嵌套 `<a>`**。外链是空锚覆盖整卡，
   * 内容层整体 pointer-events-none，只有真正可点的元素（标题内链、
   * 平替徽标、标签）单独 pointer-events-auto —— 否则描述与空白处
   * 的点击会被内容层吞掉，「点卡片开官网」的默认行为当场失效。
   */
  const detailAction = (sizeClass: string) =>
    hasSiteDetail ? (
      <Button
        asChild
        tabIndex={-1}
        data-card-action=""
        variant="ghost"
        size="icon"
        className={cn(sizeClass, 'text-muted-foreground hover:text-foreground hover:bg-accent')}
        title="查看站点详情"
      >
        <Link
          href={siteDetailHref}
          prefetch={false}
          tabIndex={-1}
          onClick={handleDetailClick}
          aria-label={`查看站点详情：${item.title}`}
        >
          <Info className="w-3.5 h-3.5" />
          <span className="sr-only">{`查看站点详情：${item.title}`}</span>
        </Link>
      </Button>
    ) : null

  // 「只看失效」开关（03 §7）：打开时只留失效侧卡片，其余整卡不渲染、不占位。
  // 放在全部 Hook 调用之后、各形态返回之前：Hook 顺序不受开关影响。
  if (showFailingOnly && !isFailingHealthState(healthState)) return null

  // Phase 3 模块 A：单卡 Bento 异形卡视觉分层（2×1 横向重点卡 / 2×2 大尺寸焦点卡）
  // 窄容器（<360px 单列）经 bentoSpanGridClass 自动降级为 col-span-1，严禁撑破边框。
  if (bentoSpan === '2x1' || bentoSpan === '2x2') {
    const isLarge = bentoSpan === '2x2'
    const safeQuickLinks = (customQuickLinks || [])
      .filter((l) => isSafeHttpUrl(l.url))
      .slice(0, isLarge ? 3 : 2)
    return (
      <article
        data-testid="site-card"
        data-site-id={item.id}
        data-navhub-site-id={item.id}
        data-span={bentoSpan}
        data-bento-span={bentoSpan}
        data-selected={isDiySelected ? 'true' : undefined}
        data-diy-selected={isDiySelected ? 'true' : undefined}
        data-merge-intent={isMergeTarget ? 'true' : undefined}
        data-card-variant={`bento-${bentoSpan}`}
        onKeyDown={handleActionsKeyDown}
        className={cn(
          'group/card relative flex h-full min-w-0 w-full flex-col justify-between overflow-visible rounded-2xl border bg-card/90 shadow-xs transition-[border-color,box-shadow,transform] duration-150',
          isLarge ? 'min-h-[168px] p-4' : 'min-h-[96px] p-3.5',
          bentoSpanGridClass(bentoSpan),
          isEditingLayout
            ? 'border-dashed border-primary/45 hover:border-primary/80'
            : 'border-border/70 hover:border-primary/40 hover:shadow-md',
          isPinnedInCategory && 'ring-1 ring-pinned/40 bg-pinned/4 border-pinned/30',
          selectionClass,
        )}
      >
        <a
          ref={linkRef}
          href={safeHref(item.href)}
          target={linkTarget}
          rel={externalRel}
          onClick={controller.handleLinkClick}
          onKeyDown={handleKeyDown}
          draggable={false}
          aria-label={`访问 ${item.title}`}
          className="absolute inset-0 z-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        />

        {isEditingLayout && isDiySelected && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -left-2 -top-2 z-40 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background shadow-md"
          >
            <Check className="h-3 w-3" strokeWidth={3} />
          </span>
        )}

        {isEditingLayout ? (
          controller.renderEditCapsule()
        ) : (
          <div className="pointer-events-none absolute right-2.5 top-2.5 z-20">
            <FavoriteButton
              tabIndex={-1}
              cardAction
              className="pointer-events-auto bg-background/95 dark:bg-background/95 border border-border/60 shadow-xs"
              site={{ siteId: item.id, title: item.title, href: item.href, icon: item.icon, description: item.description }}
            />
          </div>
        )}

        <div className="pointer-events-none relative z-10 flex min-w-0 flex-1 flex-col justify-between gap-2.5">
          <div className={cn('flex items-start gap-3', isLarge ? 'flex-col sm:flex-row sm:items-center' : 'items-center')}>
            <div
              className={cn(
                // 与标准卡图标盒同族（P0-5）：圆角 10、muted/40 底；常规档接密度变量，大卡档保留 52px
                'flex shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-border/50 bg-muted/40 p-1.5 shadow-2xs',
                isLarge ? 'h-13 w-13' : 'h-[var(--density-icon-size,2.5rem)] w-[var(--density-icon-size,2.5rem)]',
              )}
            >
              <SiteFavicon
                title={item.title}
                url={item.href}
                icon={item.icon}
                useDefaultIcon={item.useDefaultIcon}
                className="h-full w-full rounded-lg object-contain"
              />
            </div>
            <div className="min-w-0 flex-1 pr-7">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className={cn('truncate font-bold text-foreground', isLarge ? 'text-base' : 'text-sm')}>
                  {item.title}
                </h3>
                <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary">
                  {bentoSpan.replace('x', '×')}
                </span>
                {/* 展示分层 Phase 2：健康徽标受字段开关 showHealth 门控（关掉即不渲染，
                    resolver 的 healthMode none）；窄容器下降级为圆点由 CSS 处理。 */}
                {healthState && effectiveCardElements.showHealth && showHealthBadgeOnCard(healthState) && (
                  <CardHealthBadge href={item.href} health={item.health} state={healthState} />
                )}
              </div>
              {effectiveCardElements.showDescription && item.description && (
                <p className={cn('nav-site-desc mt-1 text-[13px] leading-[20px] text-muted-foreground', isLarge ? 'line-clamp-3' : 'line-clamp-2')}>
                  {item.description}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {((effectiveCardElements.showTags && item.tags && item.tags.length > 0) || hasSignalMeta) && (
              <div className="nav-site-tags flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                {effectiveCardElements.showTags &&
                  item.tags?.slice(0, isLarge ? 4 : 3).map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center rounded-full bg-muted/75 px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                    >
                      #{tag}
                    </span>
                  ))}
                {signalMetaNode}
              </div>
            )}

            {safeQuickLinks.length > 0 && (
              <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
                {safeQuickLinks.map((ql) => (
                  <a
                    key={`${ql.label}-${ql.url}`}
                    href={safeHref(ql.url)}
                    target={linkTarget}
                    rel={externalRel}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (isEditingLayout) {
                        e.preventDefault()
                        return
                      }
                      recordOfflineVisit({ id: item.id, title: item.title, href: item.href, icon: item.icon ?? undefined })
                      reportClick(item.id, getIdentity())
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/15 transition-colors"
                  >
                    <span>{ql.label}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      </article>
    )
  }

  const normalizedDisplayMode = normalizeCardDisplayMode(cardDisplayMode)
  if (
    normalizedDisplayMode === 'icon-wall' ||
    normalizedDisplayMode === 'list' ||
    normalizedDisplayMode === 'minimal' ||
    normalizedDisplayMode === 'directory' ||
    normalizedDisplayMode === 'bento' ||
    normalizedDisplayMode === 'glass-dock' ||
    normalizedDisplayMode === 'magazine' ||
    normalizedDisplayMode === 'terminal'
  ) {
    return (
      <NavigationCardVariant
        mode={normalizedDisplayMode}
        controller={controller}
      />
    )
  }

  // 1. 紧凑单行条形多态 (Compact Bar Mode)
  // S3 纯解剖迁移（2026-11-26 施工单 P0-1）：条形壳/图标盒/标题解剖收进
  // SiteCard compact（overlay 兄弟分支 S1 已备）；键盘漫游、多选、隐藏/置顶、
  // 收藏、Tooltip 全部经槽位留在本文件，行为零改动。操作簇渐隐浮层的
  // absolute right-7 定位相对卡片根（SiteCard ACTIONS 容器不设 relative），
  // pointer-coarse 触屏常显规则原样保留。
  if (cardDisplayMode === 'compact') {
    const compactCard = (
      <SiteCard
        variant="compact"
        overlayHref={item.href}
        overlayTarget={linkTarget}
        overlayRel={externalRel}
        overlayLabel={selectable ? `选择站点：${item.title}，按空格切换选中` : `访问 ${item.title}`}
        overlayProps={{
          ref: linkRef,
          onClick: controller.handleLinkClick,
          onKeyDown: handleKeyDown,
          'data-prefetch-target': 'true',
          'aria-keyshortcuts': dialKeyshortcuts,
          'aria-describedby': keyboardHintId,
          'aria-label': selectable ? `选择站点：${item.title}，按空格切换选中` : `访问 ${item.title}`,
          draggable: false,
          className: 'peer focus-visible:ring-primary/40 focus-visible:ring-offset-1',
        }}
        rootProps={{
          'data-testid': 'site-card',
          'data-site-id': item.id,
          'data-selected': isDiySelected ? 'true' : undefined,
          'data-diy-selected': isDiySelected ? 'true' : undefined,
          'data-merge-intent': isMergeTarget ? 'true' : undefined,
          'data-navhub-site-id': item.id,
          'data-navhub-selected': selected ? 'true' : undefined,
          'data-card-variant': 'compact',
          onKeyDown: handleActionsKeyDown,
          className: cn(
            'group/card',
            isPinnedInCategory && 'ring-1 ring-pinned/40 bg-pinned/4 border-pinned/30',
            isEditingLayout && 'overflow-visible! border-dashed border-border/75',
            selectionClass,
          ),
        }}
        icon={
          <>
            <SiteFavicon
              title={item.title}
              url={item.href}
              icon={item.icon}
              useDefaultIcon={item.useDefaultIcon}
              className="w-full h-full object-contain rounded-sm"
            />
            {!isEditingLayout && <NumberDialBadge digit={dialDigit} className="-bottom-1 -right-1" />}
          </>
        }
        iconWrapClassName="relative flex-shrink-0 w-5 h-5 flex items-center justify-center transition-transform duration-[--duration-fast] group-hover/card:scale-105"
        title={item.title}
        // 2026-11-30 追加（William 定性：渲染层给 compact 补简介，不降 resolver）：
        // list×minimal/compact 反向映射为旧 compact；compact 分支现向 SiteCard
        // 传 description，SiteCard compact 变体在单行内联渲染简介（truncate
        // 单行，与 resolver 的 list descLines 1 对齐）。showDescription 关
        // 时不传，简介节点不渲染（字段开关仍驱动渲染）。
        description={effectiveCardElements.showDescription ? item.description || '\u00A0' : undefined}
        href={hasSiteDetail && !isEditingLayout ? siteDetailHref : undefined}
        onTitleClick={handleDetailClick}
        titleLinkProps={{
          tabIndex: -1,
          title: item.title,
          draggable: false,
          className: cn(
            'truncate rounded-sm text-sm sm:text-base font-semibold tracking-tight text-foreground group-hover/card:text-primary min-w-0 flex-1',
            isEditingLayout && 'pointer-events-none',
          ),
        }}
        titleExtra={
          <>
            {isPinnedInCategory && (
              <Pin className="w-2.5 h-2.5 text-pinned fill-pinned shrink-0" />
            )}
            {item.liveMetrics?.githubStars && (
              <span className="hidden sm:inline-flex items-center gap-0.5 text-[10px] font-mono font-medium text-pinned-foreground bg-pinned/10 px-1 py-0.2 rounded-sm">
                <Star className="w-2 h-2 text-pinned fill-pinned" />
                {(item.liveMetrics.githubStars / 1000).toFixed(0)}k
              </span>
            )}
            {healthState && effectiveCardElements.showHealth && showHealthBadgeOnCard(healthState) && (
              <CardHealthBadge href={item.href} health={item.health} state={healthState} />
            )}
          </>
        }
        decorations={
          <>
            {isEditingLayout && controller.renderEditCapsule()}
            {isEditingLayout && isDiySelected && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -left-2 -top-2 z-40 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background shadow-md"
              >
                <Check className="h-3 w-3" strokeWidth={3} />
              </span>
            )}
          </>
        }
        actions={
          <>
            {isEditingLayout ? (
              controller.renderEditCapsule()
            ) : (
              <>
                <span className="absolute right-7 top-1/2 -translate-y-1/2 z-30 flex items-center gap-0.5 rounded-r-lg bg-gradient-to-l from-card via-card to-transparent pl-7 pr-1 py-0.5 transition-opacity pointer-events-none opacity-0 sm:group-hover/card:opacity-100 sm:group-hover/card:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto pointer-coarse:opacity-100 pointer-coarse:pointer-events-auto">
                  {renderDragControls('h-6 w-6 rounded-lg')}
                  <Button
                    type="button"
                    tabIndex={-1}
                    variant="ghost"
                    size="icon"
                    className="hidden sm:inline-flex h-6 w-6 rounded-lg text-destructive-text hover:text-destructive-text hover:bg-destructive/15 transition-colors"
                    title="🙈 隐藏此站点（移入回收站，可按 Ctrl+Z 撤销或随时还原）"
                    aria-label={`隐藏站点：${item.title}`}
                    onClick={handlePruneSite}
                  >
                    <EyeOff className="w-3 h-3" />
                  </Button>
                  {onTogglePinInCategory && (
                    <Button
                      tabIndex={-1}
                      data-card-action=""
                      variant="ghost"
                      size="icon"
                      className={cn(
                        'h-6 w-6 rounded-lg',
                        isPinnedInCategory ? 'text-pinned bg-pinned/10' : 'text-muted-foreground hover:text-pinned',
                      )}
                      title={isPinnedInCategory ? '取消分类内置顶' : '置顶在当前分类首位'}
                      aria-label={isPinnedInCategory ? `取消分类内置顶：${item.title}` : `置顶在当前分类首位：${item.title}`}
                      onClick={handleCategoryPin}
                    >
                      <ArrowUpToLine className={cn('w-3 h-3', isPinnedInCategory && 'fill-pinned')} />
                    </Button>
                  )}
                  {detailAction('h-6 w-6 rounded-lg')}
                  <Button
                    tabIndex={-1}
                    data-card-action=""
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 rounded-lg text-muted-foreground hover:text-foreground"
                    title="速览与行动"
                    aria-label={`速览与行动：${item.title}`}
                    {...peekPrefetchProps}
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      cancelPeekPrefetch()
                      onPeek?.(item)
                    }}
                  >
                    <Eye className="w-3 h-3" />
                  </Button>
                  <Button
                    tabIndex={-1}
                    data-card-action=""
                    variant="ghost"
                    size="icon"
                    className="hidden sm:inline-flex h-6 w-6 rounded-lg text-muted-foreground hover:text-success"
                    title="📌 固定到工作台"
                    aria-label={`固定到工作台：${item.title}`}
                    onClick={handleWorkbenchPin}
                  >
                    <Pin className="w-3 h-3" />
                  </Button>
                  <Button
                    tabIndex={-1}
                    data-card-action=""
                    variant="ghost"
                    size="icon"
                    className="hidden sm:inline-flex h-6 w-6 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                    title="复制网址链接"
                    aria-label={`复制链接：${item.title}`}
                    onClick={handleCopyLink}
                  >
                    <Copy className="w-3 h-3" />
                  </Button>
                </span>
                <span className="transition-opacity opacity-100 pointer-events-auto">
                  <FavoriteButton
                    tabIndex={-1}
                    cardAction
                    site={{ siteId: item.id, title: item.title, href: item.href, icon: item.icon, description: item.description }}
                  />
                </span>
              </>
            )}
          </>
        }
      />
    )
    if (isEditingLayout || tooltipsHidden) return compactCard
    return (
      <Tooltip>
        <TooltipTrigger asChild>{compactCard}</TooltipTrigger>
        <TooltipContent side="bottom" align="center" className="max-w-[280px] max-h-40 overflow-y-auto text-xs">
          <p>{item.description || item.title}</p>
        </TooltipContent>
      </Tooltip>
    )
  }

  // 2. 深度丰富卡片多态 (Rich / Detailed Mode)
  // S4 纯解剖迁移（2026-11-26 施工单 P0-1）：壳/横幅/标题/描述解剖收进
  // SiteCard grid（rich 通过 banner 槽落 grid，不新增第四变体）；键盘漫游、
  // 埋点、多选、隐藏/置顶、收藏、Tooltip、健康徽标全部经槽位留在本文件，
  // 行为零改动。顶部渐变装饰条（before:h-1）与描边档位（80/50）经 rootProps
  // className 覆盖；操作栏保留 absolute 自定位字面量（贴 SiteCard 贴底容器）。
  if (cardDisplayMode === 'rich') {
    const richCard = (
      <SiteCard
        variant="grid"
        overlayHref={item.href}
        overlayTarget={linkTarget}
        overlayRel={externalRel}
        overlayLabel={selectable ? `选择站点：${item.title}，按空格切换选中` : `访问 ${item.title}`}
        overlayProps={{
          ref: linkRef,
          onClick: controller.handleLinkClick,
          onKeyDown: handleKeyDown,
          'data-prefetch-target': 'true',
          'aria-keyshortcuts': dialKeyshortcuts,
          'aria-describedby': keyboardHintId,
          'aria-label': selectable ? `选择站点：${item.title}，按空格切换选中` : `访问 ${item.title}`,
          draggable: false,
          className: 'peer focus-visible:ring-primary/40 focus-visible:ring-offset-1',
        }}
        rootProps={{
          'data-testid': 'site-card',
          'data-site-id': item.id,
          'data-selected': isDiySelected ? 'true' : undefined,
          'data-diy-selected': isDiySelected ? 'true' : undefined,
          'data-merge-intent': isMergeTarget ? 'true' : undefined,
          'data-navhub-site-id': item.id,
          'data-navhub-selected': selected ? 'true' : undefined,
          'data-card-variant': 'rich',
          onKeyDown: handleActionsKeyDown,
          className: cn(
            'h-full group/card',
            isEditingLayout ? 'overflow-visible!' : 'overflow-hidden',
            'border-border/80 hover:border-primary/50 before:absolute before:inset-x-0 before:top-0 before:h-1 before:bg-gradient-to-r before:from-primary/40 before:via-accent/60 before:to-primary/30',
            isPinnedInCategory && !thumbnail && 'pt-7',
            isPinnedInCategory && 'ring-1 ring-pinned/40 bg-pinned/4 border-pinned/30',
            selectionClass,
          ),
        }}
        // 展示分层 Phase 2 裁决：editorial×glow 保留封面带——渐变封面是 rich 的
        // 定义特征，editorial 骨架里虽无封面位置，但直接去掉会丢掉该形态的识别
        // 特征，故封面带保留；magazine 走左侧彩带、无封面带。
        // 展示分层 Phase 2 裁决：editorial×glow 保留封面带——渐变封面是 rich 的
        // 定义特征，editorial 骨架里虽无封面位置，但直接去掉会丢掉该形态的识别
        // 特征，故封面带保留；magazine 走左侧彩带、无封面带。
        banner={
          thumbnail ? (
            <CardThumbnailVisual
              thumbnail={thumbnail}
              title={item.title}
              boxClassName="h-28 w-full shrink-0"
              imgClassName="h-11 w-11 object-contain drop-shadow-sm"
              monogramClassName="text-3xl"
              imgWidth={56}
              imgHeight={56}
            />
          ) : undefined
        }
        icon={!thumbnail && (
          <SiteFavicon
            title={item.title}
            url={item.href}
            icon={item.icon}
            useDefaultIcon={item.useDefaultIcon}
            className="w-full h-full object-contain rounded-lg"
          />
        )}
        iconWrapClassName="relative transition-transform duration-[--duration-base] group-hover/card:scale-105"
        title={item.title}
        href={hasSiteDetail && !isEditingLayout ? siteDetailHref : undefined}
        onTitleClick={handleDetailClick}
        titleLinkProps={{
          tabIndex: -1,
          title: item.title,
          draggable: false,
          className: cn('line-clamp-1 leading-snug min-w-0', isEditingLayout && 'pointer-events-none'),
        }}
        titleExtra={
          healthState && effectiveCardElements.showHealth && showHealthBadgeOnCard(healthState) ? (
            <CardHealthBadge href={item.href} health={item.health} state={healthState} />
          ) : decisionBadgeNode ?? undefined
        }
        description={
          effectiveCardElements.showDescription
            ? cleanCardDescription(item.title, item.description) || '\u00A0'
            : undefined
        }
        // 展示分层 Phase 2：editorial 简介 clamp 2→3 行（resolver 返回 descLines 3；
        // SiteCard 的 tailwind-merge 以 descriptionClassName 为准覆盖默认 line-clamp-2）。
        descriptionClassName="line-clamp-3"
        decorations={
          <>
            {isEditingLayout && controller.renderEditCapsule()}
            {isEditingLayout && isDiySelected && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -left-2 -top-2 z-40 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background shadow-md"
              >
                <Check className="h-3 w-3" strokeWidth={3} />
              </span>
            )}
            {isPinnedInCategory && effectiveCardElements.showPinnedBadge && (
              <div className="absolute top-1.5 left-1.5 z-10 flex items-center gap-0.5 text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-pinned/15 text-pinned-foreground border border-pinned/30 font-medium">
                <Pin className="w-2.5 h-2.5 fill-pinned" />
                <span>已置顶</span>
              </div>
            )}
            {/* 2026-12-13 UX 降噪：列表卡片闲置态隐藏速览坞跳号数字（避免 6/7/8/9 引发排名误解），键盘聚焦时才显现 */}
            {!isEditingLayout && (
              <NumberDialBadge
                digit={dialDigit}
                className="top-2 right-11 z-20 opacity-0 transition-opacity duration-[--duration-fast] group-focus-within/card:opacity-100"
              />
            )}
          </>
        }
        meta={
          <>
            {effectiveCardElements.showPinnedBadge && item.liveMetrics?.githubStars && (
              <div className="flex items-center gap-1.5 pt-1.5 flex-wrap">
                {item.liveMetrics?.githubStars && (
                  <span className="inline-flex items-center gap-0.5 text-xs font-mono font-medium text-pinned-foreground bg-pinned/10 border border-pinned/20 px-1.5 py-0.5 rounded-full shrink-0">
                    <Star className="w-2.5 h-2.5 text-pinned fill-pinned" />
                    {(item.liveMetrics.githubStars / 1000).toFixed(0)}k
                  </span>
                )}
              </div>
            )}
            {(effectiveCardElements.showTags || hasSignalMeta) && (
              <div className="nav-site-tags pt-2.5 flex items-center gap-1.5 flex-wrap min-h-[2rem] text-[11px] text-muted-foreground">
                {effectiveCardElements.showTags && item.tags?.slice(0, 2).map((tag) => (
                  <Link
                    key={tag}
                    href={'/tags/' + encodeURIComponent(tagSlug(tag))}
                    prefetch={false}
                    onClick={handleTagClick}
                    tabIndex={-1}
                    data-card-action
                    className={cn(
                      'inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-full bg-muted/70 text-muted-foreground font-mono hover:bg-primary/10 hover:text-primary transition-colors min-h-6',
                      isEditingLayout ? 'pointer-events-none' : 'pointer-events-auto',
                    )}
                  >
                    #{tag}
                  </Link>
                ))}
                {topAlternative && effectiveCardElements.showPinnedBadge && (
                  <button
                    type="button"
                    data-card-action
                    tabIndex={-1}
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      onPeek?.(item)
                    }}
                    aria-label={`查看平替：${topAlternative.targetTitle}`}
                    className={cn(
                      'inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-category/10 text-category-foreground font-medium hover:bg-category/20 border border-category/20 transition-colors cursor-pointer',
                      isEditingLayout ? 'pointer-events-none' : 'pointer-events-auto',
                    )}
                  >
                    <span>平替: {topAlternative.targetTitle}</span>
                  </button>
                )}
                {item.actions && item.actions.length > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-pinned-foreground font-medium bg-pinned/10 border border-pinned/20 px-1.5 py-0.5 rounded-full">
                    <Zap className="w-2.5 h-2.5" />
                    <span>深链</span>
                  </span>
                )}
                {item.videoConfig && (item.videoConfig.bvid || item.videoConfig.videoId || item.videoConfig.aid) && (
                  <Link
                    href={`/videos?q=${encodeURIComponent(item.title)}`}
                    prefetch={false}
                    onClick={(e) => e.stopPropagation()}
                    tabIndex={-1}
                    data-card-action
                    title={`观看「${item.title}」实战视频教程`}
                    className={cn(
                      'inline-flex items-center gap-0.5 text-[10px] text-primary font-medium bg-primary/10 border border-primary/20 px-1.5 py-0.5 rounded-full hover:bg-primary/20 transition-colors',
                      isEditingLayout ? 'pointer-events-none' : 'pointer-events-auto',
                    )}
                  >
                    <span>实战视频</span>
                  </Link>
                )}
                {signalMetaNode}
              </div>
            )}
          </>
        }
        actionBar={
          isEditingLayout ? undefined : (
            <div className="nav-card-actionbar absolute bottom-0 left-0 right-0 z-10 flex items-center gap-0.5 px-1.5 pt-1.5 pb-1 bg-card/98 dark:bg-card/95 before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-border before:to-transparent transition-opacity duration-[--duration-fast] pointer-events-none opacity-0 group-hover/card:opacity-100 group-hover/card:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto">
              <span className="flex flex-1 items-center gap-0.5">
                {renderDragControls('h-11 w-11 rounded-lg')}
                <Button
                  type="button"
                  tabIndex={-1}
                  variant="ghost"
                  size="icon"
                  className="hidden sm:inline-flex h-11 min-w-11 flex-1 rounded-lg transition-colors text-muted-foreground hover:text-destructive-text hover:bg-destructive/15"
                  title="🙈 隐藏此站点（移入回收站，可按 Ctrl+Z 撤销或随时还原）"
                  aria-label={`隐藏站点：${item.title}`}
                  onClick={handlePruneSite}
                >
                  <EyeOff className="w-4 h-4" />
                </Button>
                {onTogglePinInCategory && (
                  <Button
                    tabIndex={-1}
                    data-card-action=""
                    variant="ghost"
                    size="icon"
                    className={cn(
                      'h-11 min-w-11 flex-1 rounded-lg transition-colors',
                      isPinnedInCategory ? 'text-pinned bg-pinned/10' : 'text-muted-foreground hover:text-pinned',
                    )}
                    title={isPinnedInCategory ? '取消分类内置顶' : '置顶在当前分类首位'}
                    aria-label={isPinnedInCategory ? `取消分类内置顶：${item.title}` : `置顶在当前分类首位：${item.title}`}
                    onClick={handleCategoryPin}
                  >
                    <ArrowUpToLine className={cn('w-4 h-4', isPinnedInCategory && 'fill-pinned')} />
                  </Button>
                )}
                {detailAction('h-11 min-w-11 flex-1 rounded-lg')}
                <Button
                  tabIndex={-1}
                  data-card-action=""
                  variant="ghost"
                  size="icon"
                  className="h-11 min-w-11 flex-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent"
                  title="速览与行动"
                  aria-label={`速览与行动：${item.title}`}
                  {...peekPrefetchProps}
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    cancelPeekPrefetch()
                    onPeek?.(item)
                  }}
                >
                  <Eye className="w-4 h-4" />
                </Button>
                <Button
                  tabIndex={-1}
                  data-card-action=""
                  variant="ghost"
                  size="icon"
                  className="hidden sm:inline-flex h-11 min-w-11 flex-1 rounded-lg text-muted-foreground hover:text-success hover:bg-success/10 transition-colors"
                  title="📌 固定到工作台"
                  aria-label={`固定到工作台：${item.title}`}
                  onClick={handleWorkbenchPin}
                >
                  <Pin className="w-4 h-4" />
                </Button>
                <Button
                  tabIndex={-1}
                  data-card-action=""
                  variant="ghost"
                  size="icon"
                  className="hidden sm:inline-flex h-11 min-w-11 flex-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                  title="复制网址链接"
                  aria-label={`复制链接：${item.title}`}
                  onClick={handleCopyLink}
                >
                  <Copy className="w-4 h-4" />
                </Button>
              </span>
            </div>
          )
        }
        actions={
          isEditingLayout ? undefined : (
            <FavoriteButton
              tabIndex={-1}
              cardAction
              className="pointer-events-auto bg-background/95 dark:bg-background/95 border border-border/70 shadow-xs"
              site={{ siteId: item.id, title: item.title, href: item.href, icon: item.icon, description: item.description }}
            />
          )
        }
        actionsAlwaysVisible
      />
    )
    if (isEditingLayout || tooltipsHidden) return richCard
    return (
      <Tooltip>
        <TooltipTrigger asChild>{richCard}</TooltipTrigger>
        <TooltipContent side="bottom" align="center" className="max-w-[280px] max-h-40 overflow-y-auto text-xs">
          <p>{item.description || item.title}</p>
        </TooltipContent>
      </Tooltip>
    )
  }

  // 3. 标准现代卡片 (Standard Mode - 默认)
  // S2 纯解剖迁移（2026-11-26 施工单 P0-1）：壳/图标盒/标题/描述解剖收进
  // SiteCard grid（D1 接受 grid 默认排布，不逐像素对齐旧标准卡）；键盘漫游、
  // 埋点、多选、隐藏/置顶/钉坞、收藏、Tooltip、健康徽标全部经槽位留在本文件，
  // 行为零改动。覆盖层附加属性（ref/键盘/快捷键/预取/peer）经 overlayProps 透传。
  // 标准网格卡片：未交互（hover/focus）前跳过 35+ 隐藏操作栏 DOM 节点与 Radix Tooltip 树，
  // 首次 pointerEnter / focus 即时挂载（<1ms），兼顾极速滚动/零卡顿与完整键鼠无障碍交互。
  const standardSiteCard = (
    <SiteCard
      variant="grid"
      overlayHref={item.href}
      overlayTarget={linkTarget}
      overlayRel={externalRel}
      overlayLabel={selectable ? `选择站点：${item.title}，按空格切换选中` : `访问 ${item.title}`}
      overlayProps={{
        ref: linkRef,
        onClick: controller.handleLinkClick,
        onKeyDown: handleKeyDown,
        'data-prefetch-target': 'true',
        'aria-keyshortcuts': dialKeyshortcuts,
        'aria-describedby': keyboardHintId,
        'aria-label': selectable ? `选择站点：${item.title}，按空格切换选中` : `访问 ${item.title}`,
        draggable: false,
        className: 'peer focus-visible:ring-primary/40 focus-visible:ring-offset-1',
      }}
      rootProps={{
        'data-testid': 'site-card',
        'data-site-id': item.id,
        'data-span': bentoSpan,
        'data-bento-span': bentoSpan,
        'data-selected': isDiySelected ? 'true' : undefined,
        'data-diy-selected': isDiySelected ? 'true' : undefined,
        'data-merge-intent': isMergeTarget ? 'true' : undefined,
        'data-navhub-site-id': item.id,
        'data-navhub-selected': selected ? 'true' : undefined,
        'data-card-variant': 'standard',
        onPointerEnter: engaged ? undefined : () => setEngaged(true),
        onFocus: engaged ? undefined : () => setEngaged(true),
        onKeyDown: handleActionsKeyDown,
              className: cn(
                'h-full group/card',
                isEditingLayout ? 'overflow-visible' : 'overflow-hidden',
                isCapsuleCollapsed
                  ? isPinnedInCategory
                    ? 'px-3 pb-2 pt-7'
                    : 'px-3 py-2'
                  : isPinnedInCategory
                    ? 'pt-7'
                    : undefined,
                isPinnedInCategory && 'ring-1 ring-pinned/40 bg-pinned/4 border-pinned/30',
                selectionClass,
              ),
            }}
            icon={
              thumbnail ? (
                // F1（2026-12-02）：kind=favicon 是绝大多数站点的路径（32px 源图、
                // 非方形图标常见），走 contain + 图标盒 p-1.5（图形约 28px 居中，
                // 不放大拉伸、不裁切）；media-proxy/custom-icon 真缩略图保留
                // cover 铺满盒面。rich 横幅路径不动（本就 contain）。
                <CardThumbnailVisual
                  thumbnail={thumbnail}
                  title={item.title}
                  noBackdrop
                  boxClassName="h-full w-full rounded-[10px]"
                  imgClassName={
                    thumbnail.kind === 'favicon'
                      ? 'h-full w-full rounded-[10px] object-contain'
                      : 'h-full w-full rounded-[10px] object-cover'
                  }
                  monogramClassName="text-base"
                  imgWidth={40}
                  imgHeight={40}
                />
              ) : (
                <SiteFavicon
                  title={item.title}
                  url={item.href}
                  icon={item.icon}
                  useDefaultIcon={item.useDefaultIcon}
                  className="w-full h-full object-contain rounded-lg"
                />
              )
            }
            // 图标盒统一走 site-card 的 ICON_WRAP.grid（密度变量 40/34/46、圆角 10、muted/40 底，P0-5）；
            // 此前 w-7/w-8 + 透明底覆盖使标准卡图标只有 28–32px 且无底。
            // F1：只有真缩略图（media-proxy/custom-icon）铺满盒面 p-0；favicon 类
            // （含 resolveSiteThumbnail 的 favicon 兜底）保留盒自带 p-1.5，图形 28px 居中。
            iconWrapClassName={cn(
              'relative transition-transform duration-[--duration-base] group-hover/card:scale-105',
              thumbnail && thumbnail.kind !== 'favicon' && 'p-0',
            )}
            title={item.title}
            href={hasSiteDetail && !isEditingLayout ? siteDetailHref : undefined}
            onTitleClick={handleDetailClick}
            titleLinkProps={{
              tabIndex: -1,
              title: item.title,
              draggable: false,
              className: cn('line-clamp-1 leading-snug min-w-0', isEditingLayout && 'pointer-events-none'),
            }}
            titleExtra={
              healthState && effectiveCardElements.showHealth && showHealthBadgeOnCard(healthState) ? (
                <CardHealthBadge href={item.href} health={item.health} state={healthState} />
              ) : decisionBadgeNode ?? undefined
            }
            description={
              effectiveCardElements.showDescription
                ? cleanCardDescription(item.title, item.description) || '\u00A0'
                : undefined
            }
            decorations={
              <>
                {isEditingLayout && (engaged || isMergeTarget) && controller.renderEditCapsule()}
                {isEditingLayout && isDiySelected && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -left-2 -top-2 z-40 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background shadow-md"
                  >
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                )}
                {isEditingLayout && !isDiySelected && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute left-1 top-1/2 -translate-y-1/2 z-10 text-muted-foreground group-hover/card:text-primary/70 transition-colors"
                  >
                    <GripVertical className="h-3.5 w-3.5" />
                  </span>
                )}
                {isPinnedInCategory && effectiveCardElements.showPinnedBadge && (
                  <div className="absolute top-1.5 left-1.5 z-10 flex items-center gap-0.5 text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-pinned/15 text-pinned-foreground border border-pinned/30 font-medium">
                    <Pin className="w-2.5 h-2.5 fill-pinned" />
                    <span>已置顶</span>
                  </div>
                )}

                {/* 展示分层 Phase 2：每卡 Space kbd 徽章已去掉（与 site-item-shell
                    的聚焦提示重复）；聚焦时的快捷键提示只保留 shell 的
                    Tooltip 一处（site-item-shell.tsx 的 `{hostname} · 按 Space 速览`）。 */}

                {/* 数字快捷键角标：2026-12-13 列表卡片闲置态隐藏跳号数字（6/7/8/9），键盘聚焦时显现；速览坞内仍常驻 1–9。 */}
                {!isEditingLayout && (
                  <NumberDialBadge
                    digit={dialDigit}
                    className="top-2 right-11 opacity-0 transition-opacity duration-[--duration-fast] group-focus-within/card:opacity-100"
                  />
                )}
              </>
            }
            meta={
              <>
                {/* 徽标、指标与深链行：自适应折叠，绝不挤压主标题（原样保留） */}
                {effectiveCardElements.showPinnedBadge && (item.liveMetrics?.githubStars || topAlternative || (item.actions && item.actions.length > 0)) && (
                  <div className="flex items-center gap-1.5 pt-1.5 flex-wrap">
                    {item.liveMetrics?.githubStars && (
                      <span className="inline-flex items-center gap-0.5 text-xs font-mono font-medium text-pinned-foreground bg-pinned/10 border border-pinned/20 px-1.5 py-0.5 rounded-full shrink-0">
                        <Star className="w-2.5 h-2.5 text-pinned fill-pinned" />
                        {(item.liveMetrics.githubStars / 1000).toFixed(0)}k
                      </span>
                    )}
                    {topAlternative && (
                      <button
                        type="button"
                        data-card-action
                        tabIndex={-1}
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          onPeek?.(item)
                        }}
                        aria-label={`查看平替：${topAlternative.targetTitle}`}
                        className={cn(
                          'inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-category/10 text-category-foreground font-medium hover:bg-category/20 border border-category/20 transition-colors cursor-pointer shrink-0',
                          isEditingLayout ? 'pointer-events-none' : 'pointer-events-auto',
                        )}
                      >
                        <span>平替: {topAlternative.targetTitle}</span>
                      </button>
                    )}
                    {item.actions && item.actions.length > 0 && (
                      <span className="inline-flex items-center gap-0.5 text-xs text-pinned-foreground font-medium bg-pinned/10 border border-pinned/20 px-1.5 py-0.5 rounded-full shrink-0">
                        <Zap className="w-2.5 h-2.5" />
                        <span>深链</span>
                      </span>
                    )}
                  </div>
                )}

                {/* 标签栏（原样保留；原 mt-auto 锁底改由 SiteCard 统一排布接管） */}
                {(effectiveCardElements.showTags || hasSignalMeta) && (
                  <div className="nav-site-tags pt-2.5 flex items-center gap-1 flex-wrap min-h-[1.75rem] text-[11px] text-muted-foreground">
                    {effectiveCardElements.showTags && item.tags?.slice(0, 2).map((tag) => (
                      <Link
                        key={tag}
                        href={'/tags/' + encodeURIComponent(tagSlug(tag))}
                        prefetch={false}
                        onClick={handleTagClick}
                        tabIndex={-1}
                        draggable={false}
                        data-card-action
                        className={cn(
                          'inline-flex items-center text-[10px] px-1.5 py-0.2 rounded-full bg-muted/70 text-muted-foreground font-mono hover:bg-primary/10 hover:text-primary transition-colors',
                          isEditingLayout ? 'pointer-events-none' : 'pointer-events-auto',
                        )}
                      >
                        #{tag}
                      </Link>
                    ))}
                    {signalMetaNode}
                  </div>
                )}
              </>
            }
            actionBar={
              isEditingLayout || (!engaged && !isCoarsePointer) ? undefined : (
              <div
                className="nav-card-actionbar flex items-center gap-0.5 px-1.5 pt-1.5 pb-1 bg-card/98 dark:bg-card/95 before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-border before:to-transparent transition-opacity duration-[--duration-fast] pointer-events-none opacity-0 group-hover/card:opacity-100 group-hover/card:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto"
              >
                <span className="flex flex-1 items-center gap-0.5">
                {renderDragControls('h-11 w-11 rounded-lg')}
                <Button
                  type="button"
                  tabIndex={-1}
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-11 min-w-11 flex-1 rounded-lg transition-colors",
                    isEditingLayout
                      ? "text-destructive-text hover:text-destructive-text hover:bg-destructive/15"
                      : "hidden sm:inline-flex text-muted-foreground hover:text-destructive-text hover:bg-destructive/15"
                  )}
                  title="🙈 隐藏此站点（移入回收站，可按 Ctrl+Z 撤销或随时还原）"
                  aria-label={`隐藏站点：${item.title}`}
                  onClick={handlePruneSite}
                >
                  <EyeOff className="w-4 h-4" />
                </Button>
                {isEditingLayout && (
                  <Button
                    type="button"
                    tabIndex={-1}
                    variant="ghost"
                    size="icon"
                    className={cn(
                      "h-11 min-w-11 flex-1 rounded-lg transition-colors",
                      isSpeedDialPinned ? "text-pinned bg-pinned/15" : "text-muted-foreground hover:text-pinned"
                    )}
                    title={isSpeedDialPinned ? "从首屏速览坞取消固定" : "📌 钉入首屏速览坞"}
                    aria-label={isSpeedDialPinned ? `从速览坞取消固定：${item.title}` : `钉入速览坞：${item.title}`}
                    onClick={handleToggleSpeedDial}
                  >
                    <Zap className={cn("w-4 h-4", isSpeedDialPinned && "fill-pinned")} />
                  </Button>
                )}
                {onTogglePinInCategory && (
                  <Button
                    tabIndex={-1}
                    data-card-action=""
                    variant="ghost"
                    size="icon"
                    className={cn(
                      "h-11 min-w-11 flex-1 rounded-lg transition-colors",
                      isPinnedInCategory ? "text-pinned bg-pinned/10" : "text-muted-foreground hover:text-pinned"
                    )}
                    title={isPinnedInCategory ? "取消分类内置顶" : "置顶在当前分类首位"}
                    aria-label={isPinnedInCategory ? `取消分类内置顶：${item.title}` : `置顶在当前分类首位：${item.title}`}
                    onClick={handleCategoryPin}
                  >
                    <ArrowUpToLine className={cn("w-4 h-4", isPinnedInCategory && "fill-pinned")} />
                  </Button>
                )}
                {detailAction('h-11 min-w-11 flex-1 rounded-lg')}
                <Button
                    tabIndex={-1}
                    data-card-action=""
                  variant="ghost"
                  size="icon"
                  className="h-11 min-w-11 flex-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent"
                  title="按空格键或点击速览详情与行动"
                  aria-label={`速览与行动：${item.title}`}
                  {...peekPrefetchProps}
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    cancelPeekPrefetch()
                    onPeek?.(item)
                  }}
                >
                  <Eye className="w-4 h-4" />
                </Button>
                <Button
                    tabIndex={-1}
                    data-card-action=""
                  variant="ghost"
                  size="icon"
                  className="hidden sm:inline-flex h-11 min-w-11 flex-1 rounded-lg text-muted-foreground hover:text-success hover:bg-success/10 transition-colors"
                  title="📌 固定到模块化工作台快捷启动坞"
                  aria-label={`固定到工作台：${item.title}`}
                  onClick={handleWorkbenchPin}
                >
                  <Pin className="w-4 h-4" />
                </Button>
                <Button
                  tabIndex={-1}
                  data-card-action=""
                  variant="ghost"
                  size="icon"
                  className="hidden sm:inline-flex h-11 min-w-11 flex-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                  title="复制网址链接"
                  aria-label={`复制链接：${item.title}`}
                  onClick={handleCopyLink}
                >
                  <Copy className="w-4 h-4" />
                </Button>
                <a
                  href={safeHref(item.href)}
                  target={linkTarget}
                  rel={externalRel}
                  tabIndex={-1}
                  data-card-action=""
                  onClick={controller.handleLinkClick}
                  title={`新标签直达 ${item.title}`}
                  aria-label={`直达官网：${item.title}`}
                  className="hidden sm:inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-primary/10 px-2 text-[11px] font-medium text-primary hover:bg-primary hover:text-primary-foreground transition-colors"
                >
                  <span>直达</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
                </span>
              </div>
              )
            }
            actions={
              isEditingLayout ? undefined : (
                <FavoriteButton
                  tabIndex={-1}
                  cardAction
                  className="pointer-events-auto bg-background/95 dark:bg-background/95 border border-border/60 shadow-xs"
                  site={{ siteId: item.id, title: item.title, href: item.href, icon: item.icon, description: item.description }}
                />
              )
            }
            actionsAlwaysVisible
          />
  )

  // 焦点保持：Tooltip 包裹层须常驻——此前 `!engaged` 时返回裸卡片，首次
  // focus/pointerEnter 置 engaged 后整卡从 SiteCard 换成 Tooltip 包裹，
  // React 在父级同位置看到元素类型变化会卸载整棵卡片 DOM 再重建，
  // 刚聚焦的覆盖层 <a> 随之脱离文档、焦点掉回 BODY，键盘漫游（Tab 到卡
  // 片按 Space 速览）永远到不了下一步。改成常驻 Tooltip 包裹、只懒挂
  // TooltipContent（Portal，与卡片 DOM 无关）与 actionBar（卡内插入，
  // 不动覆盖层 <a>），与 compact/rich 分支的无条件包裹一致。
  // 2026-12-01 进化轮：Tooltip 包裹不得跟 engaged 挂钩。engaged 由本次点按
  // 自身的 pointerenter/focus 置位，若翻转改变根元素类型（SiteCard → Tooltip），
  // React 会卸载整卡重挂，落在 down→up 之间的提交会把 click 派给最近公共祖先，
  // 速览/置顶/收藏等首击被静默吞掉（触屏首 tap 几乎必中）。与富卡/紧凑卡同口径：
  // 只看编辑态与 tooltipsHidden，根类型在首次交互前后保持不变。
  if (isEditingLayout || tooltipsHidden) {
    return standardSiteCard
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{standardSiteCard}</TooltipTrigger>
      {engaged ? (
        <TooltipContent
          side="bottom"
          align="center"
          sideOffset={8}
          className="max-w-[280px] max-h-40 overflow-y-auto text-xs sm:text-sm"
        >
          <p>{item.description || item.title}</p>
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}

/**
 * 浏览层卡片（Wave 2 §2.2 分层）：纯展示 + 浏览交互（打开/速览/收藏/
 * 置顶/复制/隐藏/多选/键盘漫游），零 DIY Context 订阅、零编辑件静态引入。
 * DIY 选中/合并态恒为 prop 透传/false——分层前非编辑态下两个订阅 hook
 * 以 undefined 调用恒返回 false，逐字等价。
 */
export function BrowseSiteCard(props: NavigationCardProps) {
  "use memo"
  const {
    item,
    onPeek,
    isPinnedInCategory = false,
    onTogglePinInCategory,
    isDraggable = false,
    sourceCategoryId,
    selectable = false,
    selected = false,
    onToggleSelect,
    bentoSpan = '1x1',
    customQuickLinks,
    onChangeBentoSpan,
    isDiySelected: propIsDiySelected = false,
    onDiySelectClick,
    keyboardHintId,
    isEditingLayout: propIsEditingLayout,
    isSpeedDialPinned = false,
    onToggleSpeedDialPin,
    linkTarget: propLinkTarget = '_blank',
    externalRel = 'noopener noreferrer nofollow',
    onMoveCard,
    cardIndex = 0,
    cardTotal = 1,
    dialDigit,
    quickDialDigit,
    siteTitleById,
  } = props

  const controller = useBrowseSiteItemController({
    item,
    onPeek,
    isPinnedInCategory,
    onTogglePinInCategory,
    isDraggable,
    sourceCategoryId,
    selectable,
    selected,
    onToggleSelect,
    bentoSpan,
    customQuickLinks,
    onChangeBentoSpan,
    isDiySelected: propIsDiySelected,
    onDiySelectClick,
    isMergeTarget: false,
    keyboardHintId,
    isEditingLayout: propIsEditingLayout,
    isSpeedDialPinned,
    onToggleSpeedDialPin,
    linkTarget: propLinkTarget,
    externalRel,
    onMoveCard,
    cardIndex,
    cardTotal,
    dialDigit,
    quickDialDigit,
    siteTitleById,
  })

  return (
    <SiteCardBody
      {...props}
      controller={controller}
      isDiySelected={propIsDiySelected}
      isMergeTarget={false}
      keyboardDragActive={false}
      renderDragControls={() => null}
    />
  )
}

/**
 * 导航站点卡片（分层开关，Wave 2 §2.2）：浏览态走 BrowseSiteCard；
 * 进入编辑态（isEditingLayout 或 isDraggable）时动态加载编辑层
 * （site-card-edit-tier.tsx），编辑订阅与编辑件只在那时下载。
 * 编辑层 chunk 到达前以 BrowseSiteCard 过渡渲染——浏览控制器按
 * isEditingLayout 拦截点击（不导航、修饰键走 DIY 选中），仅拖拽手柄
 * 与编辑胶囊在 chunk 到达后补挂，不出现可误点窗口。
 */
// React Compiler 第二批：父级 NavigationCategorySection 已编译，Compiler 对
// JSX 元素的 memo 化接管原 memo() 外层包装的 props bailout，故移除包装。
export const NavigationCard = function NavigationCard(props: NavigationCardProps) {
  "use memo"
  const needsEditTier = props.isEditingLayout === true || props.isDraggable === true
  const [Editable, setEditable] = useState<ComponentType<NavigationCardProps> | null>(null)

  useEffect(() => {
    if (!needsEditTier || Editable) return
    let cancelled = false
    void import('./site-card-edit-tier').then((m) => {
      if (!cancelled) setEditable(() => m.EditableSiteCard)
    })
    return () => {
      cancelled = true
    }
  }, [needsEditTier, Editable])

  if (needsEditTier && Editable) return <Editable {...props} />
  return <BrowseSiteCard {...props} />
}
