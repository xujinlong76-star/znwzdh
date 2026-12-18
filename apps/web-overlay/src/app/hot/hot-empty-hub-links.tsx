'use client'

import Link from 'next/link'
import { Button } from '@/registry/new-york/ui/button'

/**
 * 空态枢纽出口（#844）：三主空态（访问量/新入库/插件排行）此前各只有
 * 一个出口，榜单无数据时用户无路去场景（/scenes）、平替（/similar）与
 * 合集（/collections）三个 P0 承接枢纽，枢纽也少一个空态内链来源。
 * 口径同 /sites、/tags 空态（#989/#987）：裸 URL + 关键词锚文本。
 * 独立成文件：hot-view.tsx 已超 file-line-ratchet 1000 行阈值（#999 门禁红）。
 */
export function HotEmptyHubLinks() {
  return (
    <>
      <Button asChild variant="outline" size="sm" className="text-xs min-h-11">
        <Link href="/scenes">按场景找工具</Link>
      </Button>
      <Button asChild variant="outline" size="sm" className="text-xs min-h-11">
        <Link href="/similar">找相似站与平替</Link>
      </Button>
      <Button asChild variant="outline" size="sm" className="text-xs min-h-11">
        <Link href="/collections">浏览专题合集</Link>
      </Button>
    </>
  )
}
