import { cacheLife } from 'next/cache'
import { computeHomeTodayBadge, type HomeTodayBadgeSummary } from '@/lib/home-today-summary'

/**
 * 首页「今日」角标的缓存读（Cache Components）：角标按天/节点变化，
 * 'use cache' 60s 一档足够新（跨午夜最多迟 60s 翻天，与原 ISR 60s 同口径）；
 * 时钟只在缓存填充时读，预渲染路径不触碰 Date.now()。
 * home-today-summary 本体被客户端组件共用，缓存读放服务端模块。
 */
export async function loadHomeTodayBadge(): Promise<HomeTodayBadgeSummary> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  return computeHomeTodayBadge(Date.now())
}
