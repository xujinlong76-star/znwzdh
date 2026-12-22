import { Suspense } from 'react'
import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
import AskView from './ask-view'
import { GlobalTopBar } from '@/components/global-top-bar'

/**
 * 问问我的收藏（/ask，登录用户专属的个人工具页）。
 *
 * ?q= 深链预填问题；问答本身是客户端岛：状态与流式问答都带登录身份取数，
 * SSR 壳里不出现任何用户数据（与 /brief 的在追提醒岛同一口径）。
 * 个人工具页不参与索引。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '问问我的收藏'
  const description = '在自己的收藏里带引用问答：每条结论都链到原收藏条目，找不到就老实说不知道。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909 /videos/player 口径）。
    ...(await pageShareMetadata({ url: '/ask', title, description })),
  }
}

/**
 * 站内问答页：取 query 里的 q（最多 500 字）作初始问题。
 */
export default function AskPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  return (
    <Suspense fallback={null}>
      <AskBody searchParams={searchParams} />
    </Suspense>
  )
}

async function AskBody({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  const q = sp.q
  const initialQ = typeof q === 'string' ? q.slice(0, 500) : ''
  return (
    <>
      <GlobalTopBar />
      <main id="main-content">
        <AskView initialQ={initialQ} />
      </main>
    </>
  )
}
