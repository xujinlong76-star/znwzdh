import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { GlobalTopBar } from '@/components/global-top-bar'

// 关于页元信息：自指 canonical + 统一分享卡（og/twitter），照 /submit 的 pageShareMetadata 写法。
export async function generateMetadata(): Promise<Metadata> {
  const title = '关于'
  const description = '网址导航目录：分类目录、搜索、热榜、每日简报与精选合集；收录与排序原则、付费隔离与核验方法公开可查。'
  return {
    title,
    description,
    alternates: { canonical: '/about' },
    ...(await pageShareMetadata({
      url: '/about',
      title,
      description,
    })),
  }
}

/**
 * 关于页：说明本站定位与主要入口。文案只写可核实的事实，
 * 联系渠道走站内反馈入口，不写未核实的运营主体信息。
 */
export default function AboutPage() {
  return (
    <>
      <GlobalTopBar />
      <main id="main-content" className="container mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-extrabold tracking-tight">关于58q8</h1>
        <div className="mt-6 space-y-4 text-sm leading-relaxed text-muted-foreground">
          <p>
            58q8是一个网址导航目录，收录并整理各类网站与在线工具，按分类、标签与专题组织，
            帮你更快找到值得用的站点。
          </p>
          <p>主要入口：</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li><Link href="/category" className="text-primary hover:underline">分类目录</Link>：按主题浏览收录站点</li>
            <li><Link href="/scenes" className="text-primary hover:underline">按场景找工具</Link>：按任务场景选 AI 工具与工作流</li>
            <li><Link href="/similar" className="text-primary hover:underline">找相似站与平替</Link>：为常用工具找可替代的同类站点</li>
            <li><Link href="/hot" className="text-primary hover:underline">热榜</Link>与<Link href="/brief" className="text-primary hover:underline">今日简报</Link>：看看大家最近在用什么</li>
            <li><Link href="/collections" className="text-primary hover:underline">精选合集</Link>：人工策划的主题专题</li>
            <li><Link href="/drama" className="text-primary hover:underline">短剧专区</Link>：短剧平台入口与追剧清单</li>
            <li><Link href="/marketplace" className="text-primary hover:underline">插件市场</Link>：扩展导航体验的插件</li>
          </ul>
          <p>
            目录中的站点为第三方网站，链接指向其官方地址；第三方站点的内容与服务由其运营者负责。
            发现好站可以<Link href="/submit" className="text-primary hover:underline">投稿</Link>，
            发现信息有误或有任何建议，欢迎通过
            <Link href="/me/feedback" className="text-primary hover:underline">站内反馈</Link>告诉我们。
          </p>
          <h2 id="trust" className="scroll-mt-20 pt-2 text-base font-bold text-foreground">收录、排序与付费隔离规则</h2>
          <p>
            只指向官方入口；付费不买自然排序位置，不买评分与平替首选，不买核验结论；
            决策信息逐项回官方页面核对并标注核验日期与来源，未核验的明示「待核验」。
            完整规则（核验覆盖、存活巡检判定、纠错闭环）见
            <Link href="/trust" className="text-primary hover:underline">核验与透明度</Link>，
            那里是唯一详版，本页不再重复一份以免口径漂移。
          </p>
          <p>
            另见<Link href="/privacy" className="text-primary hover:underline">隐私政策</Link>与
            <Link href="/terms" className="text-primary hover:underline">服务条款</Link>。
          </p>
        </div>
      </main>
      <Footer />
    </>
  )
}
