import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { CenterPageHeader } from '@/components/user-center/center-page-header'
import { GrowthPanel } from '@/components/user-center/growth-panel'
import { TrendingUp } from 'lucide-react'

export const metadata = {
  title: '我的成长',
  description: '等级、经验、连胜、任务、赛季与徽章——用本站功能攒经验，规则在页面底部。',
}

/**
 * 我的成长独立页（C 档）：成长面板从概览搬到这里独占一页。
 * 成长档案只存在本机浏览器里（localStorage，不回传服务端），
 * 所以本页不需要服务端取数，直接挂载客户端面板即可。
 */
export default function GrowthPage() {
  return (
    <Container as="main" id="main-content" className="space-y-5 pb-8 pt-3 sm:space-y-6 sm:pb-10 sm:pt-4">
      <CenterPageHeader
        title="我的成长"
        eyebrow="用户中心 · 成长"
        icon={TrendingUp}
        back={{ href: '/me', label: '返回用户中心' }}
        description="等级、经验、连胜、任务、赛季与徽章——用本站功能攒经验，规则在页面底部。"
      />
      <GrowthPanel />
      <Footer />
    </Container>
  )
}
