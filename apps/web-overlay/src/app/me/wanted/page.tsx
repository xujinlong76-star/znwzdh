import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { WantedSearchesView } from '@/components/user-center/wanted-searches-view'

/**
 * 用户中心「我的待找」：零结果时存下的查询，投稿审核通过、新站收录时
 * 命中的待找会在站内通知一次。登录态服务端按账号保存，匿名只存当前设备。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '我的待找 · 用户中心'
  const description = '搜不到站时存下的查询，收录时站内通知你。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/wanted', title, description })),
  }
}

// 想找的搜索页：渲染想找搜索视图（main 地标在本页）。
export default function MeWantedPage() {
  // 主内容地标在页面壳上（照其它用户中心页的写法）：视图组件只负责内容，
  // 不再自己渲染 main，避免一页出现两个 main 地标。
  return (
    <main id="main-content">
      <WantedSearchesView />
    </main>
  )
}
