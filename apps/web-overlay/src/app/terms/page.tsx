import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { pageShareMetadata } from '@/lib/seo/metadata'

const TITLE = '服务条款'
const DESCRIPTION = '服务内容、账号、投稿与插件、第三方站点责任说明。'

// 2026-12-18 深测 N2：此前只有 title/description，缺 canonical 与 og:url。
// canonical 只写相对路径、origin 交 metadataBase（与站内其他页同一主机
// 口径）；og:url 经 pageShareMetadata 工厂产出，避免手写 openGraph
// 整体替换掉根布局的 og:image 等字段（同 /about 修复口径）。
export async function generateMetadata(): Promise<Metadata> {
  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: '/terms' },
    ...(await pageShareMetadata({ url: '/terms', title: TITLE, description: DESCRIPTION })),
  }
}

/**
 * 服务条款页：只写与本站实际功能对应的约定，不编造法律承诺。
 * 法律口径定稿前须站长过目（2026-12-12 手机端实测发现本站无此页后补建）。
 */
export default function TermsPage() {
  return (
    <>
      <GlobalTopBar />
      <main id="main-content" className="container mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-extrabold tracking-tight">服务条款</h1>
        <div className="mt-6 space-y-6 text-sm leading-relaxed text-muted-foreground">
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">服务内容</h2>
            <p>
              山羊胡提供网址导航目录、搜索、热榜、简报、合集与插件市场等服务。
              目录中的站点为第三方网站，其内容、可用性与服务质量由各站点运营者负责，
              本站不作保证；收录不代表本站对该站点的背书。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">账号</h2>
            <p>
              注册时请提供真实可用的邮箱，并妥善保管密码；账号下的操作视为你本人的操作。
              不得利用本站从事违法活动，不得批量抓取、攻击或以其他方式干扰本站正常运行。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">投稿与插件</h2>
            <p>
              投稿的站点须合法合规、信息真实；插件市场中的插件由其作者提供并负责。
              本站有权下架不符合要求的内容与插件。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">服务变更</h2>
            <p>
              本站可能调整、暂停或终止部分功能；重要变更会通过站内公告或本页说明。
              继续使用本站即表示接受更新后的条款。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">联系我们</h2>
            <p>
              对条款有任何疑问，请通过
              <Link href="/me/feedback" className="text-primary hover:underline">站内反馈</Link>
              联系我们。另见<Link href="/privacy" className="text-primary hover:underline">隐私政策</Link>。
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </>
  )
}
