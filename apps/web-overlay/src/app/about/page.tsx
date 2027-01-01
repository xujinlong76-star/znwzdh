import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { GlobalTopBar } from '@/components/global-top-bar'

// 关于页元信息：自指 canonical + 统一分享卡（og/twitter），照 /submit 的 pageShareMetadata 写法。
export async function generateMetadata(): Promise<Metadata> {
  const title = '关于'
  const description = '58q8导航是 AI 工具选型与网址导航目录：按分类、场景、标签与合集整理收录站点，提供搜索、热榜与每日简报；收录与排序原则、付费隔离与核验方法公开可查，付费不买排序与核验结论。'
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
            这一节是本站可被核查的承诺：只写已经做到、且你能在页面上验证的规则。
            规则变更会在此更新并注明日期（本版 2026-12-17）。
          </p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              只指向官方入口：收录以产品或服务的官方地址为准绳，不收录镜像站、共享账号与账号分享类站点；
              发现非官方入口请通过站内反馈告诉我们，核实后会修正或下线。
            </li>
            <li>
              排序因素只有类别、没有买卖：分类、搜索与榜单的自然结果按相关性与使用数据排列，
              具体权重不公开（防刷量），但付费永远不在因素之列。
            </li>
            <li>
              付费隔离三句：付费不买自然排序位置，不买评分与平替首选，不买核验结论；
              如出现推广内容，会显著标注「广告」并与自然结果分开呈现，不与自然条目混排。
            </li>
            <li>
              核验方法：价格、免费额度、地区可用性与商用条件等决策信息逐项回官方页面核对，
              标注核验日期与来源；未核验的明示「待核验」，不以抓取或更新时间冒充核验时间，
              过期信息降级呈现。信息可能变化，最终以官方页面为准。
            </li>
            <li>
              核验覆盖（截至 2026-12-17）：已逐项回官网核验 27 个工具的价格、免费额度与商用条件，
              以短视频创作相关工具优先；覆盖不足的类目不展示中位价等类目统计，避免小样本误导，
              未覆盖工具的决策信息一律明示「待核验」。
            </li>
            <li>
              纠错闭环：详情页核验信息可逐行纠错，也可走站内反馈；经核实后修正条目并更新核验时间，
              无法核实的信息不写入目录冒充事实。
            </li>
          </ul>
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
