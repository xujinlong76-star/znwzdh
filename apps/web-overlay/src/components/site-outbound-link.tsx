'use client'

import type { ReactNode } from 'react'
import { getIdentity } from '@/lib/identity'
import { reportClick, type ClickReportContext } from '@/lib/navhub-api/search'
import { recordOfflineVisit } from '@/lib/offline-recent'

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
  linkTitle,
  rel = 'noopener noreferrer',
  children,
}: {
  siteId?: string | null
  href: string
  title?: string
  icon?: string | null
  context?: ClickReportContext
  className?: string
  ariaLabel?: string
  linkTitle?: string
  rel?: string
  children: ReactNode
}) {
  const handleClick = () => {
    if (!siteId) return
    recordOfflineVisit({ id: siteId, title: title ?? '', href, icon: icon ?? undefined })
    reportClick(siteId, getIdentity(), context)
  }
  return (
    <a
      href={href}
      target="_blank"
      rel={rel}
      className={className}
      aria-label={ariaLabel}
      title={linkTitle}
      onClick={handleClick}
    >
      {children}
    </a>
  )
}
