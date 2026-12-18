import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { SubmissionFeedbackView } from '@/components/user-center/submission-feedback-view'

/**
 * 用户中心「收录反馈」：提交网址后的收录情况汇报（提交时间 / 网址 /
 * 状态 / 原因说明）。审核通过与未通过都给原因（AI 生成的面向投稿人说明），
 * 状态或原因更新后刷新即见最新。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '收录反馈 · 用户中心'
  const description = '查看你投稿网站的收录审核结果与原因说明。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/feedback', title, description })),
  }
}

// 反馈页：渲染投稿反馈视图（main 地标在页面壳上）。
export default function MeFeedbackPage() {
  // 主内容地标在页面壳上（照其它用户中心页的写法）：视图组件只负责内容
  return (
    <main id="main-content">
      <SubmissionFeedbackView />
    </main>
  )
}
