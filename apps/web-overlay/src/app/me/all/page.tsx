import { auth } from '@/lib/auth'
import { canonicalUserId } from '@/lib/me-identity'
import { fetchMeOverview } from '@/lib/server/me-overview'
import { AllView } from './all-view'
import type { Overview } from '@/lib/me-types'

/**
 * 用户中心「全部功能」页（服务端壳，C 档）。
 * 与 /me 概览同一条壳：读会话派生 canonical identity，把概览首屏数据注入
 * 客户端岛（all-view.tsx）。取数失败一律按 null 注入，岛会回落到原有的
 * 「/api/auth/session → /api/me」自取分支，四态语义与概览一致。
 *
 * 必须动态渲染：同一个 URL 对不同 Cookie 要出不同 HTML，静态化会把某个
 * 用户的概览固化给所有人。
 */
export const dynamic = 'force-dynamic'

export const metadata = {
  title: '全部功能',
  description: '用户中心全部功能一览：收藏、追剧清单、成长、设置与数据入口都在这里。',
}

export default async function AllPage() {
  let identity: string | null = null
  try {
    const session = await auth()
    identity = canonicalUserId(session?.user) ?? null
  } catch {
    // 会话读取本身失败时按「未登录」注入 null：客户端会再探一次 /api/auth/session，
    // 那条路径把非 2xx 渲染成 error（而不是谎称匿名），降级语义仍由岛兜住
    identity = null
  }

  const overview: Overview | null = identity ? await fetchMeOverview(identity) : null

  return <AllView initialOverview={overview} />
}
