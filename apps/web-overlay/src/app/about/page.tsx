import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { JsonLd } from '@/components/json-ld'
import { aboutPageLd } from '@/lib/seo/json-ld'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'

const TITLE = '关于'
const DESCRIPTION = '网址导航目录：分类目录、搜索、热榜、每日简报与精选合集，帮你更快找到好网站。'

// 2026-12-17 深测 A3：此前只有 title/description，缺 canonical 与 og:url、
// 无 JSON-LD（其余关键页齐全）。canonical 只写相对路径、origin 交
// metadataBase（与站内其他页同一主机口径）；og:url 经 pageShareMetadata
// 工厂产出，避免手写 openGraph 整体替换掉根布局的 og:image 等字段。
export async function generateMetadata(): Promise<Metadata> {
  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: '/about' },
    ...(await pageShareMetadata({ url: '/about', title: TITLE, description: DESCRIPTION })),
  }
}

/**
 * 关于页：说明本站定位与主要入口。文案只写可核实的事实，
 * 联系渠道走站内反馈入口，不写未核实的运营主体信息。
 */
export default function AboutPage() {
  // origin 只读配置（configuredSiteOrigin），不读 headers()：本页是静态页，
  // 缺配置时 JSON-LD 不输出、地址保持相对（与 Breadcrumbs 同一降级口径）。
  const origin = configuredSiteOrigin()
  return (
    <>
      {origin ? (
        <JsonLd data={aboutPageLd(origin, { name: '关于山羊胡', description: DESCRIPTION })} />
      ) : null}
      <main id="main-content" className="container mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-extrabold tracking-tight">关于山羊胡</h1>
        <div className="mt-6 space-y-4 text-sm leading-relaxed text-muted-foreground">
          <p>
            山羊胡是一个网址导航目录，收录并整理各类网站与在线工具，按分类、标签与专题组织，
            帮你更快找到值得用的站点。
          </p>
          <p>主要入口：</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li><Link href="/category" className="text-primary hover:underline">分类目录</Link>：按主题浏览收录站点</li>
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
          <h2 className="pt-2 text-base font-bold text-foreground">收录与排序原则</h2>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              只指向官方入口：收录以产品或服务的官方地址为准绳，不收录镜像站、共享账号与账号分享类站点；
              发现非官方入口请通过站内反馈告诉我们，核实后会修正或下线。
            </li>
            <li>
              付费不决定自然排序：分类、搜索与榜单的自然结果按相关性与使用数据排列，不出售自然排名；
              如出现推广内容，会明确标注并与自然结果分开呈现，不与自然条目混排。
            </li>
            <li>
              核验信息带时间：价格、免费额度、地区可用性与商用条件等决策信息标注核验时间与来源，
              未核验的明示「待核验」，不以抓取或更新时间冒充核验时间；信息可能变化，最终以官方页面为准。
            </li>
            <li>
              纠错闭环：投稿与反馈经核实后修正条目并更新核验时间；无法核实的信息不写入目录冒充事实。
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
