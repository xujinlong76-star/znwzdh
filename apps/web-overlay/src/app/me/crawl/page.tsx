import type { Metadata } from 'next'
import { UserCrawlView } from '@/components/user-center/user-crawl-view'

/**
 * 用户中心「个人采集」：
 * - 采集配置（URL/类型/条数/间隔）可保存在云端并跨设备同步；
 * - 采集到的站点与内容结果严格仅保存在用户当前电脑浏览器（IndexedDB/localStorage），绝不上传服务器。
 */
export const metadata: Metadata = {
  title: '个人采集 · 用户中心',
  description: '配置属于你自己的网站采集源：采集配置可云端同步，采集结果仅保存在你的电脑本地。',
  robots: { index: false, follow: true },
}

export default function MeCrawlPage() {
  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen">
      <UserCrawlView />
    </main>
  )
}
