import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { GlobalTopBar } from '@/components/global-top-bar'

// 核验透明页元信息：自指 canonical + 统一分享卡，照 /about 的 pageShareMetadata 写法。
export async function generateMetadata(): Promise<Metadata> {
  const title = '核验与透明度'
  const description =
    '58q8 的收录、排序、付费隔离、决策信息核验与存活巡检方法：只写已做到且可在页面上验证的规则，无真实数据不写数字、不造评分。'
  return {
    title,
    description,
    alternates: { canonical: '/trust' },
    ...(await pageShareMetadata({
      url: '/trust',
      title,
      description,
    })),
  }
}

/**
 * 核验透明页（/trust）：本站信任规则的唯一详版。
 *
 * 此前详版只在 /about 的 #trust 小节里，用户要核查排序与核验口径时
 * 入口不显眼；2026-12-29 提升为独立页，/about 只保留摘要与本页链接，
 * 避免两处各写一份、口径漂移（旧 /about#trust 锚点仍落在摘要小节）。
 *
 * 文案纪律：每条主张都对应站内已实现的机制——
 * - 决策信息核验：site-decision.ts 只翻服务端信封（verifiedAt/sourceUrl），
 *   pending/unavailable 明示「待核验」，stale 标过期降级；
 * - 存活巡检：site-health.ts 单次失败只记疑似、连续两次失败加硬条件才升
 *   「已失效」，401/403/429 记疑似反爬不判死，未巡检不显示结论；
 * - 评分：json-ld.ts 红线——站内没有评价体系，不写 aggregateRating/假星。
 * 无真实数据支撑的数字一律不写；覆盖数只沿用 /about 已公开且带日期的口径。
 */
export default function TrustPage() {
  return (
    <>
      <GlobalTopBar />
      <main id="main-content" className="container mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-extrabold tracking-tight">核验与透明度</h1>
        <div className="mt-6 space-y-4 text-sm leading-relaxed text-muted-foreground">
          <p>
            这一页是本站可被核查的承诺：只写已经做到、且你能在页面上验证的规则。
            规则变更会在此更新并注明日期（本版 2026-12-29），站点变更记录见
            <Link href="/changelog" className="text-primary hover:underline">更新日记</Link>。
          </p>

          <h2 className="scroll-mt-20 pt-2 text-base font-bold text-foreground">收录：只指向官方入口</h2>
          <p>
            收录以产品或服务的官方地址为准绳，不收录镜像站、共享账号与账号分享类站点；
            发现非官方入口请通过
            <Link href="/me/feedback" className="text-primary hover:underline">站内反馈</Link>
            告诉我们，核实后会修正或下线。目录中的站点为第三方网站，
            其内容与服务由其运营者负责。
          </p>

          <h2 className="scroll-mt-20 pt-2 text-base font-bold text-foreground">排序与付费隔离</h2>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              排序因素只有类别、没有买卖：分类、搜索与榜单的自然结果按相关性与使用数据排列，
              具体权重不公开（防刷量），但付费永远不在因素之列。
            </li>
            <li>
              付费隔离三句：付费不买自然排序位置，不买评分与平替首选，不买核验结论；
              如出现推广内容，会显著标注「广告」并与自然结果分开呈现，不与自然条目混排。
            </li>
            <li>
              不造评分：站内没有用户评价体系，因此不展示编造的星级与评分，
              结构化数据里也不写 aggregateRating。没有真实评价数据，就不写数字。
            </li>
          </ul>

          <h2 className="scroll-mt-20 pt-2 text-base font-bold text-foreground">决策信息核验：有日期、有来源，未核验就明说</h2>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              价格、免费额度、地区可用性与商用条件等决策信息逐项回官方页面核对，
              标注核验日期与来源；未核验的明示「待核验」，不以抓取或更新时间冒充核验时间，
              过期信息降级呈现。信息可能变化，最终以官方页面为准。
            </li>
            <li>
              核验覆盖（截至 2026-12-17）：已逐项回官网核验 27 个工具的价格、免费额度与商用条件，
              以短视频创作相关工具优先；覆盖不足的类目不展示中位价等类目统计，避免小样本误导，
              未覆盖工具的决策信息一律明示「待核验」。覆盖数更新时会在此注明新的日期，
              不拿旧数字冒充现状。
            </li>
          </ul>

          <h2 className="scroll-mt-20 pt-2 text-base font-bold text-foreground">存活巡检：单次失败不判死</h2>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              站点卡片与详情页的存活徽标来自巡检记录，悬停可看巡检日期；
              没有巡检记录的站点不显示存活结论，不把「没查过」写成「正常」。
            </li>
            <li>
              单次巡检失败只记疑似，不直接判「已失效」；连续两次失败且命中硬条件
              （失效语义状态码，或内容审计判定软 404 / 疑似停放）才升「已失效」。
            </li>
            <li>
              401 / 403 / 429 这类反爬、登录墙与限流响应记为「疑似反爬」，不作失效证据——
              巡检被挡不等于站点已死。
            </li>
            <li>
              已失效站点保留收录并明示失效，详情页保留存档信息与平替入口（如有），
              而不是悄悄删掉让你无从核查。
            </li>
          </ul>

          <h2 className="scroll-mt-20 pt-2 text-base font-bold text-foreground">纠错闭环</h2>
          <p>
            详情页核验信息可逐行纠错，也可走
            <Link href="/me/feedback" className="text-primary hover:underline">站内反馈</Link>；
            经核实后修正条目并更新核验时间，无法核实的信息不写入目录冒充事实。
            发现好站可以<Link href="/submit" className="text-primary hover:underline">投稿</Link>。
          </p>
          <p>
            另见<Link href="/about" className="text-primary hover:underline">关于58q8</Link>、
            <Link href="/privacy" className="text-primary hover:underline">隐私政策</Link>与
            <Link href="/terms" className="text-primary hover:underline">服务条款</Link>。
          </p>
        </div>
      </main>
      <Footer />
    </>
  )
}
