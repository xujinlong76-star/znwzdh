'use client'

import type {
  CSSProperties,
  FocusEventHandler,
  MouseEvent,
  MouseEventHandler,
  PointerEventHandler,
  ReactNode,
} from 'react'
import { getIdentity } from '@/lib/identity'
import { reportClick, type ClickReportContext } from '@/lib/navhub-api/search'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { isSafeHttpUrl, safeHref } from '@/lib/safe-url'

/**
 * 出站到收录站点的统一链接（A8 访问历史接线）。
 *
 * 此前只有首页卡片（site-item-shell）、hot、搜索浮层等面在点击时
 * reportClick + recordOfflineVisit；目录网格、分类板、站点详情、
 * 合集详情、场景页、搜索页的出站锚点是裸 <a>，登录用户走最主要的
 * 浏览路径访问站点后 /api/me/visits 恒空。本组件把上报收敛到一处，
 * 服务端组件也能用（客户端边界在本组件内）。
 *
 * siteId 缺失（无收录 id 的外部链接）时只渲染普通锚点，不编造上报。
 */
export function SiteOutboundLink({
  siteId,
  href,
  title,
  icon,
  context,
  className,
  ariaLabel,
  ariaDescribedBy,
  linkTitle,
  rel = 'noopener noreferrer',
  target = '_blank',
  style,
  tabIndex,
  dataHost,
  onClick,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onFocus,
  onBlur,
  children,
}: {
  siteId?: string | null
  href: string
  title?: string
  icon?: string | null
  context?: ClickReportContext
  className?: string
  ariaLabel?: string
  ariaDescribedBy?: string
  linkTitle?: string
  rel?: string
  /** 外部链接打开方式偏好（useExternalLinkTarget）；缺省新窗口 */
  target?: string
  /** 单 DOM 两态排布用（详情页子站区 CSS order）；缺省不输出 */
  style?: CSSProperties
  /** 视觉折叠时移出 Tab 序；缺省不输出 */
  tabIndex?: number
  /** 可选域名属性（详情页子站卡以 CSS ::after 展示，节省 DOM 节点） */
  dataHost?: string
  onClick?: MouseEventHandler<HTMLAnchorElement>
  onPointerEnter?: PointerEventHandler<HTMLAnchorElement>
  onPointerLeave?: PointerEventHandler<HTMLAnchorElement>
  onPointerDown?: PointerEventHandler<HTMLAnchorElement>
  onFocus?: FocusEventHandler<HTMLAnchorElement>
  onBlur?: FocusEventHandler<HTMLAnchorElement>
  children: ReactNode
}) {
  const safeTarget = safeHref(href, '')
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented) return
    // 只对 http(s) 绝对地址上报：调用方常以 safeHref(url) 默认 '#' fallback
    // 预清洗，被拦 href 到这里是 '#'（相对锚点），不能当真实出站（第 39 轮 P1）
    if (!siteId || !isSafeHttpUrl(safeTarget)) return
    recordOfflineVisit({ id: siteId, title: title ?? '', href: safeTarget, icon: icon ?? undefined })
    reportClick(siteId, getIdentity(), context)
  }
  return (
    <a
      href={safeTarget || '#'}
      target={target}
      rel={rel}
      className={className}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      title={linkTitle}
      style={style}
      tabIndex={tabIndex}
      data-host={dataHost}
      onClick={handleClick}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDown={onPointerDown}
      onFocus={onFocus}
      onBlur={onBlur}
      // 中键打开同样是真实访问（第 36 轮 F-N5-5）：auxclick 只认中键，
      // 右键菜单「在新标签页打开」浏览器不给事件，如实漏记不编造。
      onAuxClick={(e) => {
        if (e.button === 1) handleClick(e as unknown as MouseEvent<HTMLAnchorElement>)
      }}
    >
      {children}
    </a>
  )
}
