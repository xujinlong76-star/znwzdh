'use client'

import type { ReactNode } from 'react'
import { getIdentity } from '@/lib/identity'
import { reportClick } from '@/lib/navhub-api'

/**
 * 搜索结果页的站外链接（Wave C 第 14 项）。
 *
 * 根因：搜索结果页是服务端组件，ResultRow / RelationBand 的站外 <a> 没有
 * onClick，reportClick 只在首页卡片（navigation-card）、超级搜索
 * （spotlight-modal）、搜索调色板（search-palette）三处接了线——用户在
 * /search 点站，画像里 click 永远是 0（C14 真机复现：点 2 次仍为 0）。
 * 点按语义与 navigation-card 一致：不阻止默认导航（新标签打开），只顺带
 * 上报一次点击；同日同站由 reportClick 的 eventId 幂等键去重。
 * 调用方已用 isSafeHttpUrl 把关才渲染本站外链，这里不再重复验 URL。
 */
export function SearchResultLink({
  siteId,
  href,
  query,
  target,
  rel,
  className,
  children,
}: {
  siteId: string
  href: string
  query?: string
  target?: string
  rel?: string
  className?: string
  children: ReactNode
}) {
  return (
    <a
      href={href}
      target={target}
      rel={rel}
      className={className}
      onClick={() => {
        reportClick(siteId, getIdentity(), query ? { query } : undefined)
      }}
    >
      {children}
    </a>
  )
}
