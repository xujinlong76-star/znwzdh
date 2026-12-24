import type {
  AnchorHTMLAttributes,
  ClassAttributes,
  HTMLAttributes,
  MouseEvent,
  ReactNode,
} from 'react'
import Link from 'next/link'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/safe-url'

/**
 * 站点卡片原语（2026-11-25 UI 评审 P0-1 阶段 B）：三变体共享同一套
 * 「图标区 — 标题 — 描述 — 元数据行」解剖，页面只填槽位、不再各自发明卡形。
 *
 * 变体（对应评审规格 grid / row / compact）：
 *   - `grid`    网格卡（热榜等 4–5 列栅格）：40px 图标、两行描述、悬浮操作区
 *               浮于右上角；壳配方与首页 NavigationCard 标准档对齐
 *               （nav-card-deferred / nav-card-glow / depth-card / hover 浮起），
 *               首页卡片后续迁移可直接落座。
 *   - `row`     列表行（/sites 目录 2 列行）：24px 图标、单行描述、右侧操作区。
 *   - `compact` 紧凑行（首页「紧凑单行」模式的迁移目标）：24px 图标 + 单行标题，
 *               壳与 NavigationCard compact 档同配方；当前暂无页面消费方，由
 *               site-card.test.ts 钉住渲染契约。
 *
 * 槽位设计（行为全留在调用方）：
 *   - `icon`     图标节点（SiteFavicon 等），尺寸/圆角/底由变体负责；
 *   - `href`     标题内链（站内详情），不传则标题是纯文本；
 *   - `meta`     元数据行（热度 / 标签 / 健康徽标 / 计数…）；
 *   - `actions`  操作区（外链 / 收藏 / 更多…）。
 *
 * 整卡外链覆盖层（`overlayHref`，grid / compact 双变体支持）：tag 结果页与首页
 * NavigationCard 迁移共用。覆盖层 `<a>` 与标题内链、操作钮互为兄弟节点，
 * 覆盖层附加属性（ref / 键盘 / 预取 / peer）经 `overlayProps` 透传。
 */

export type SiteCardVariant = 'grid' | 'row' | 'compact'

/** 调用方透传 data-* 属性的统一口（TS 不认 HTMLAttributes 里的任意 data-*） */
type DataAttrs = { [key: `data-${string}`]: string | number | boolean | undefined }

const SHELL: Record<'row' | 'compact', string> = {
  row: 'group relative flex items-center justify-between rounded-xl border border-border/70 p-2.5 hover:bg-muted/40 transition-colors',
  compact:
    'nav-card-deferred group relative flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-border/70 hover:border-primary/40 bg-card/95 dark:bg-card/85 depth-card hover:shadow-[var(--depth-float)] transition-[transform,border-color,box-shadow] duration-[--duration-fast] hover:-translate-y-0.5',
}

/** grid 壳的公共段（形态/描边/悬浮位移），收紧空白不用 justify-between 撑开 */
const SHELL_GRID_BASE =
  'relative group @container flex flex-col justify-start rounded-none border border-border/70 hover:border-primary/40 transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5'

/**
 * grid 面层：
 *   - `card`  默认卡片面（仅自定义壁纸开启时经 [data-has-wallpaper="true"] 启用毛玻璃，避免 300+ 张默认实底卡片无谓创建 GPU 合成层）
 *   - `glass` 玻璃面（tag 结果页等专题列表：glass-surface + subtle-mesh，固定 p-4，不叠 nav-card-glow）
 */
const SHELL_GRID_SURFACE: Record<'card' | 'glass', string> = {
  card: 'bg-card/95 dark:bg-card/85 depth-card nav-card-glow nav-card-deferred hover:shadow-[var(--depth-float)] shadow-2xs p-[var(--density-card-padding,0.875rem)]',
  glass: 'glass-surface subtle-mesh hover:shadow-md p-4',
}

const ICON_WRAP: Record<SiteCardVariant, string> = {
  // 图标盒统一（同行设计 P0-5）：尺寸接密度变量 --density-icon-size（默认 40 / dense 34 / spacious 46，
  // globals 密度节已定义此前未接），圆角 10px，底 muted/40（与搜索结果图标同值）。
  // p-1.5 使 favicon 图形在默认档为 28×28 居中 object-contain，不拉伸低清图、不裁切非方形图标；
  // 仅真缩略图（media-proxy/custom-icon）由调用方以 p-0 覆盖、图形铺满盒面 object-cover（F1）。
  // 2026-12-20 卡片图标放大：默认 40→48px（--density-icon-size: 3rem），内边距收窄至 p-0.5（图形约 40–44px），0px 直角
  grid: 'shrink-0 w-[var(--density-icon-size,3rem)] h-[var(--density-icon-size,3rem)] rounded-none p-0.5 bg-muted/40 border border-border/50 flex items-center justify-center transition-transform duration-200 group-hover:scale-105 shadow-xs overflow-hidden',
  row: 'shrink-0 w-6 h-6 rounded-none overflow-hidden flex items-center justify-center',
  compact: 'shrink-0 w-6 h-6 rounded-none overflow-hidden flex items-center justify-center',
}

const TITLE: Record<SiteCardVariant, string> = {
  // 标题不再自带 pr-8：文本列在有 actions 时已预留 pr-20/sm:pr-24，
  // 双重预留会把标题提前约 32px 截断（2026-12-18 排版 P2）。
  // 窄容器（<=260px）改两行换行，避免名称被挤成省略号（#973）。
  grid: 'block text-base font-semibold leading-[22px] tracking-tight text-foreground group-hover:text-link transition-colors line-clamp-2 break-words @max-[260px]:whitespace-normal @max-[260px]:break-words @max-[260px]:line-clamp-2',
  row: 'block text-sm font-medium text-foreground truncate group-hover:text-primary transition-colors',
  compact: 'block text-sm font-medium text-foreground truncate group-hover:text-primary transition-colors',
}

/**
 * 整卡外链模式下的标题内链样式（tag 页原口径）：
 * 卡片主体已被 overlay <a> 接管（整卡点空白＝直达外站），标题另有自己的
 * 站内详情目的地，hover 用 primary + 下划线把它和「整卡外站」区分开。
 */
const TITLE_INNER_LINK =
  'block min-h-6 py-0.5 text-base font-semibold leading-[22px] tracking-tight text-foreground line-clamp-2 break-words pointer-events-auto transition-colors hover:text-primary hover:underline underline-offset-4 @max-[260px]:whitespace-normal @max-[260px]:break-words @max-[260px]:line-clamp-2'

const DESC: Record<SiteCardVariant, string> = {
  // nav-site-desc：展示分层字段钩子（E2E 按它数简介；display-mode.css 按
  // 网格 data-layout 覆盖 clamp：card 2 行、editorial 3 行）。
  // 描述 12px/19.5 → 13px/20px（同行设计 P0-4）：2 行中文描述 12px 偏小，
  // 同行 2 行描述为 14/20；取 13 为密度与可读折中，卡高约 +1px。颜色不变（muted-foreground 实测 4.8:1）。
  // P0-4 卡高吸收（2026-12-02）：13px 描述使临界描述折 2 行（+20px），
  // 描述上边距 4→0、标题 leading-tight、标签区收紧，2 行卡压回 ≤108px。
  // 2026-12-20 卡片写满打磨：简介 13→14px（text-sm）、2 行→3 行、颜色加深为 text-foreground
  grid: 'nav-site-desc text-sm leading-[19px] text-foreground line-clamp-3 mt-0.5',
  row: 'nav-site-desc block text-xs text-muted-foreground truncate',
  compact: 'nav-site-desc block text-xs text-muted-foreground truncate',
}

const LINK: Record<SiteCardVariant, string> = {
  grid: 'block min-w-0 flex-1',
  row: 'flex items-center gap-3 min-w-0 flex-1 py-0.5',
  compact: 'flex items-center gap-2 min-w-0 flex-1',
}

const ACTIONS: Record<'row' | 'compact', string> = {
  row: 'shrink-0 ml-2 flex items-center gap-1',
  // 注意：不设 relative——compact 操作簇的渐隐浮层（absolute right-7…）定位
  // 须相对卡片根（SHELL.compact 的 relative），容器一旦 relative 浮层就会错位。
  compact: 'z-10 flex items-center gap-0.5 shrink-0',
}

/**
 * 站点卡片：网格 / 列表两种形态，展示标题、简介、图标与操作。
 * @param variant 卡片形态（默认 grid）
 * @param href 站点地址
 * @param onTitleClick 标题点击回调
 * @param title 站点标题
 * @param description 站点简介
 * @param icon 站点图标
 * @param meta 元信息
 * @param actions 操作区
 * @returns 一张站点卡片
 */
export function SiteCard({
  variant = 'grid',
  href,
  onTitleClick,
  title,
  description,
  descriptionClassName,
  icon,
  meta,
  actions,
  className,
  titleClassName,
  overlayHref,
  overlayLabel,
  overlayRel,
  overlayTarget,
  surface = 'card',
  rootProps,
  overlayProps,
  banner,
  iconWrapClassName,
  titleExtra,
  actionBar,
  actionsAlwaysVisible,
  decorations,
  titleLinkProps,
  ...rest
}: {
  variant?: SiteCardVariant
  /** 标题内链（站内详情）；不传则标题是纯文本 */
  href?: string
  onTitleClick?: (e: MouseEvent<HTMLAnchorElement>) => void
  title: string
  description?: string | null
  /**
   * 描述行数覆盖（展示分层 Phase 2）：默认沿用 DESC（grid 2 行）；editorial
   * 骨架（rich）传 'line-clamp-3'，cn（tailwind-merge）会以它为准覆盖
   * line-clamp-2。card 骨架不传，保持 2 行。
   */
  descriptionClassName?: string
  icon?: ReactNode
  /** 元数据行：热度 / 标签 / 健康徽标 / 计数…（样式由调用方节点自带） */
  meta?: ReactNode
  /** 操作区：外链 / 收藏 / 更多… */
  actions?: ReactNode
  className?: string
  titleClassName?: string
  /**
   * 整卡外链覆盖层（grid / compact）：铺满整卡的 `<a>`（z-0 + sr-only 文本），
   * 与标题内链、操作钮是**兄弟节点**——`<a>` 里绝不嵌 `<a>`。
   * 设置后：内容层自动 z-10 + pointer-events-none，只有标题内链可点，
   * 空白/描述/图标点击落到整卡外链上（tag 结果页的点击语义）。
   */
  overlayHref?: string
  /** 覆盖层无障碍名，默认「访问 {title} 官网」 */
  overlayLabel?: string
  /** 覆盖层 rel，如 noopener noreferrer nofollow */
  overlayRel?: string
  /** 覆盖层 target，如 _blank */
  overlayTarget?: string
  /** grid 面层：card=默认卡片面 / glass=玻璃面（tag 页等专题列表） */
  surface?: 'card' | 'glass'
  /**
   * 首页迁移槽（S0 施工单 §3，2026-11-26）：展开到壳 div 上。
   * 承载 data-navhub-site-id / data-card-variant / 根节点 onKeyDown（键盘漫游）等。
   * className 会被单独合入壳类，不会被覆盖。
   */
  rootProps?: HTMLAttributes<HTMLDivElement> & DataAttrs
  /**
   * 覆盖层锚点附加属性（在 overlayHref 之外）：ref / onClick / onKeyDown /
   * aria-keyshortcuts / aria-describedby / 动态 aria-label / data-prefetch-target /
   * peer 类 / draggable={false} 全部由调用方传，组件只补 href/target/rel/默认类。
   * className 会合入覆盖层默认类；其余属性覆盖同名默认值。
   */
  overlayProps?: ClassAttributes<HTMLAnchorElement> &
    AnchorHTMLAttributes<HTMLAnchorElement> &
    DataAttrs
  /**
   * grid 专用：rich 档的 h-28 缩略图横幅。插在覆盖层之后、内容之前，
   * 包一层 pointer-events-none z-10（横幅内不承接点击，点击落回覆盖层）。
   */
  banner?: ReactNode
  /** 覆盖默认图标盒尺寸类（compact 20px 行内图标等场景），cn 合入不替换 */
  iconWrapClassName?: string
  /** 标题右侧附加槽（健康徽标「看存档」等）；默认不传时标题 DOM 结构不变 */
  titleExtra?: ReactNode
  /** grid 专用：底部通栏操作区（nav-card-actionbar），mt-auto 落底，位置由组件统一 */
  actionBar?: ReactNode
  /** grid 专用：操作区跳过 hover 渐隐（首页收藏星标必须非悬浮可点） */
  actionsAlwaysVisible?: boolean
  /** 装饰层（置顶徽标 / dial 角标 / 快捷键提示）：absolute inset-0 z-10 + pointer-events-none，不吞点击 */
  decorations?: ReactNode
  /**
   * 标题内链附加属性（tabIndex={-1} / title 等）：grid 的标题 Link 上合并。
   * className 会合入标题默认类；其余属性覆盖同名默认值。
   */
  titleLinkProps?: AnchorHTMLAttributes<HTMLAnchorElement>
}) {
  const iconNode = icon ? <span data-site-icon-frame="" className={cn(ICON_WRAP[variant], iconWrapClassName)}>{icon}</span> : null

  const { className: rootClassName, ...rootRest } = rootProps ?? {}
  const { className: titleLinkClassName, ...titleLinkRest } = titleLinkProps ?? {}

  /** 覆盖层锚点（兄弟节点模型）：调用方 overlayProps 只补差异，默认类不丢 */
  const renderOverlayAnchor = (radiusClass: string) => {
    if (!overlayHref) return null
    const { className: overlayClassName, ...overlayRest } = overlayProps ?? {}
    return (
      <a
        href={safeHref(overlayHref)}
        target={overlayTarget}
        rel={overlayRel}
        aria-label={overlayLabel ?? `访问 ${title} 官网`}
        {...overlayRest}
        className={cn(
          'absolute inset-0 z-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
          radiusClass,
          overlayClassName,
        )}
      >
        <span className="sr-only">{overlayLabel ?? `访问 ${title} 官网`}</span>
      </a>
    )
  }

  if (variant === 'grid') {
    const hasOverlay = Boolean(overlayHref)
    const titleNode = hasOverlay ? (
      href ? (
        <Link
          href={safeHref(href)}
          onClick={onTitleClick}
          {...titleLinkRest}
          className={cn(TITLE_INNER_LINK, titleClassName, titleLinkClassName)}
        >
          {title}
        </Link>
      ) : (
        <span className={cn(TITLE_INNER_LINK, 'pointer-events-none', titleClassName)}>{title}</span>
      )
    ) : (
      <div className={cn(TITLE.grid, titleClassName)} title={title}>{title}</div>
    )
    // 标题右侧附加槽（健康徽标等）：默认不传时保持原 DOM 结构不变
    // flex-wrap 防长健康徽标（如「疑似反代 · HTTP 403」）挤压站名导致单词中段硬断行
    const titleRow = titleExtra ? (
      <div className="flex min-w-0 flex-wrap items-start gap-x-1.5 gap-y-0.5">
        <div className="min-w-0 flex-1 basis-[6.5rem]">{titleNode}</div>
        <div className="shrink-0 max-w-full">{titleExtra}</div>
      </div>
    ) : (
      titleNode
    )
    const contentInner = (
      <div className="flex flex-1 flex-col gap-1.5">
        <div className="flex items-start gap-2.5">
          {iconNode}
          {/* 2026-12-20 Muse 终审：仅标题行预留右上角操作簇右内边距（保留窄容器令牌），
              释放简介与底部标签/排名行到卡片全宽，避免 173px 窄列反复折行把卡撑至 203px。 */}
          <div className="min-w-0 flex-1">
            <div className={cn(actions ? 'pr-20 sm:pr-24 @max-[260px]:pr-0' : undefined)}>
              {titleRow}
            </div>
            {description ? <div className={cn(DESC.grid, descriptionClassName)}>{description}</div> : null}
          </div>
        </div>
        {meta ? (
          <div className="mt-auto flex flex-col gap-1 text-xs text-muted-foreground font-mono">
            {meta}
          </div>
        ) : null}
      </div>
    )
    return (
      <div {...rest} {...rootRest} data-visual-role="card" className={cn(SHELL_GRID_BASE, SHELL_GRID_SURFACE[surface], rootClassName, className)}>
        {renderOverlayAnchor('rounded-none')}
        {banner ? <div className="pointer-events-none relative z-10">{banner}</div> : null}
        {hasOverlay ? (
          <div className="relative z-10 pointer-events-none flex flex-1 flex-col">{contentInner}</div>
        ) : href ? (
          <Link href={safeHref(href)} onClick={onTitleClick} className={cn(LINK.grid, 'flex flex-col')}>
            {contentInner}
          </Link>
        ) : (
          contentInner
        )}
        {/* 底部通栏操作区（位置由组件统一）：覆盖层式贴底全宽，容器不吞点击，
            按钮可见性/pointer-events 规则由调用方内容自管（悬浮渐隐或触屏常显）。 */}
        {actionBar ? (
          <div className="pointer-events-none relative z-10 mt-2 -mx-[var(--density-card-padding,0.875rem)] -mb-[var(--density-card-padding,0.875rem)] pointer-fine:absolute pointer-fine:inset-x-0 pointer-fine:bottom-0 pointer-fine:z-20 pointer-fine:m-0">{actionBar}</div>
        ) : null}
        {decorations ? (
          <div className="pointer-events-none absolute inset-0 z-10">{decorations}</div>
        ) : null}
        {actions ? (
          <div
            data-site-card-action-rail=""
            className={cn(
              'absolute top-2 right-2 flex items-center gap-1 transition-opacity @max-[260px]:relative @max-[260px]:top-auto @max-[260px]:right-auto @max-[260px]:order-first @max-[260px]:self-end @max-[260px]:mb-1 @max-[260px]:opacity-100 @max-[260px]:pointer-events-auto',
              actionsAlwaysVisible
                ? 'opacity-100'
                : // 触屏（pointer: coarse）没有 hover：只靠 sm:group-hover 会让收藏/置顶
                  // 在平板与大屏触屏上永远不可见（首页卡片实测复现，2026-11-29）。
                  // pointer-coarse 常显必须排在 sm:opacity-0 之后才能赢回来，
                  // pointer-events 同步常开，否则「看得见点不动」。
                  'opacity-80 sm:opacity-0 sm:pointer-events-none sm:group-hover:opacity-100 sm:group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto pointer-coarse:opacity-100 pointer-coarse:pointer-events-auto any-pointer-coarse:opacity-100 any-pointer-coarse:pointer-events-auto',
              hasOverlay ? 'z-20' : 'z-10',
            )}
          >
            {actions}
          </div>
        ) : null}
      </div>
    )
  }

  if (variant === 'row') {
    return (
      <div {...rest} {...rootRest} className={cn(SHELL.row, rootClassName, className)}>
        {href ? (
          <Link href={safeHref(href)} onClick={onTitleClick} className={LINK.row}>
            {iconNode}
            <span className="min-w-0 flex-1">
              <span className={cn(TITLE.row, titleClassName)} title={title}>{title}</span>
              {description ? <span className={DESC.row}>{description}</span> : null}
              {meta ? <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{meta}</span> : null}
            </span>
          </Link>
        ) : (
          <span className="flex items-center gap-3 min-w-0 flex-1 py-0.5">
            {iconNode}
            <span className="min-w-0 flex-1">
              <span className={cn(TITLE.row, titleClassName)} title={title}>{title}</span>
              {description ? <span className={DESC.row}>{description}</span> : null}
              {meta ? <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{meta}</span> : null}
            </span>
          </span>
        )}
        {actions ? <div className={ACTIONS.row}>{actions}</div> : null}
      </div>
    )
  }

  // compact
  const compactHasOverlay = Boolean(overlayHref)
  if (compactHasOverlay) {
    // 紧凑行整卡外链模式：覆盖层 z-0 与内容互为兄弟；内容层 pointer-events-none，
    // 只有标题内链 pointer-events-auto 可点（与 grid overlay 同一套兄弟节点模型）。
    return (
      <div {...rest} {...rootRest} className={cn(SHELL.compact, rootClassName, className)}>
        {renderOverlayAnchor('rounded-lg')}
        <div className="pointer-events-none relative z-10 flex min-w-0 flex-1 items-center gap-2">
          {iconNode}
          {href ? (
            <Link
              href={safeHref(href)}
              onClick={onTitleClick}
              {...titleLinkRest}
              className={cn(LINK.compact, 'pointer-events-auto', titleLinkClassName)}
            >
              {title}
            </Link>
          ) : (
            <span className={cn(TITLE.compact, titleClassName)} title={title}>{title}</span>
          )}
          {/* 简介（2026-11-30 追加，William 定性：渲染层给 compact 补简介，
              与 resolver 的 list descLines 1 对齐）：单行内联、truncate
              截断；无 description 时不渲染节点（下方无描述单测钉住）。 */}
          {description ? <span className={cn(DESC.compact, 'min-w-0 flex-1')}>{description}</span> : null}
          {/* 标题右侧附属槽（置顶 Pin / 星数 / 健康徽标）：容器不吞点击，内容自理 */}
          {titleExtra ? <div className="flex shrink-0 items-center gap-1.5">{titleExtra}</div> : null}
        </div>
        {meta ? (
          <span className="pointer-events-none relative z-10 shrink-0 text-xs text-muted-foreground">{meta}</span>
        ) : null}
        {actions ? <div className={ACTIONS.compact}>{actions}</div> : null}
      </div>
    )
  }
  return (
    <div {...rest} {...rootRest} className={cn(SHELL.compact, rootClassName, className)}>
      {href ? (
        <Link href={safeHref(href)} onClick={onTitleClick} className={LINK.compact}>
          {iconNode}
          <span className={cn(TITLE.compact, titleClassName)} title={title}>{title}</span>
        </Link>
      ) : (
        <span className="flex items-center gap-2 min-w-0 flex-1">
          {iconNode}
          <span className={cn(TITLE.compact, titleClassName)} title={title}>{title}</span>
        </span>
      )}
      {description ? <span className={cn(DESC.compact, 'min-w-0 flex-1')}>{description}</span> : null}
      {meta ? <span className="shrink-0 text-xs text-muted-foreground">{meta}</span> : null}
      {actions ? <div className={ACTIONS.compact}>{actions}</div> : null}
    </div>
  )
}
