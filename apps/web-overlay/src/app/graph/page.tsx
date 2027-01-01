import { Suspense } from 'react'
import { Metadata } from 'next'
import Link from 'next/link'
import { EcosystemGraph } from '@/components/ecosystem-graph'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { Container } from '@/components/ui/container'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 标题只写页面名：站点名由根 layout 的 title.template 统一追加。
 * 这里再拼一次品牌名会渲染成「技术生态与平替拓扑图谱 - NavHub - NavHub」。
 */
// 自愈周期（ISR 3600s）：本页是静态外壳（数据都在客户端）。缺 NAVHUB_SITE_URL 的
// 构建会把 http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示「给它 revalidate」
// 补一份自愈周期即可。生产配置了 NAVHUB_SITE_URL 时地址本就正确，行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

// 平替图谱页元信息：标题与描述面向「平替/替代工具」搜索词。
export async function generateMetadata(): Promise<Metadata> {
  // 标题/描述说搜索用户的话（2026-11-11）：旧版「平替拓扑图谱」是自造词，
  // 用户搜的是「平替/替代工具/开源替代」。页面内容不变，只改 meta 口径；
  // 面包屑末级仍用站内名，与 H1 保持一致。
  const title = '工具平替图谱 - 找开源与免费替代工具'
  const description = '交互式查看前端、AI、开发与设计工具之间的替代关系，按分类、标签与平替连线探索，帮你为常用付费工具找到开源、免费或更高性价比的平替方案；不排名、不打分，取舍以各工具官网为准。'
  return {
    title,
    description,
    alternates: { canonical: '/graph' },
    ...(await pageShareMetadata({ url: '/graph', title, description })),
  }
}

// 工具平替图谱页：渲染交互图谱与读图指南。
export default function GraphPage() {
  // 面包屑末级与页面标题同名（与 metadata.title 一致）。
  // 可见 DOM 与 JSON-LD 由 Breadcrumbs 同源渲染，不再手写 JsonLd 块。
  return (
    <>
      <Breadcrumbs
        items={[
          { label: '首页', path: '/' },
          { label: '技术生态与平替拓扑图谱', path: '/graph' },
        ]}
      />
      {/* useSearchParams 需要 Suspense 边界（否则构建期静态渲染会抛错） */}
      <Suspense fallback={<div className="w-full h-[calc(100vh-64px)] flex items-center justify-center text-sm text-muted-foreground">图谱加载中…</div>}>
        <EcosystemGraph />
      </Suspense>
      {/* 静态说明：图谱本身是 SVG 与交互控件，没有可读正文；
          这里用真实存在的功能补齐文本内容，也是页面参与收录的依据。 */}
      <section aria-labelledby="graph-guide-title" className="border-t border-border/60 bg-muted/20 py-10">
        <Container>
          <h2 id="graph-guide-title" className="text-lg font-semibold tracking-tight">
            如何读这张图谱
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            图谱把工具按开发、设计、AI、效率四类场景铺开：每个节点是一个工具或站点，连线表示它们之间的关系。
            这里不做排行榜、不给工具打分，只呈现可核对的分类、标签与替代关系；具体取舍请以各工具官网为准。
          </p>
          <dl className="mt-6 grid gap-x-8 gap-y-5 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="font-medium">粉色虚线：平替候选</dt>
              <dd className="mt-1 leading-relaxed text-muted-foreground">
                用途相近、可互相替代的工具，例如 Cursor 与 Continue.dev。部分连线由共享标签自动推导，详情里会标注共同标签。
              </dd>
            </div>
            <div>
              <dt className="font-medium">靛蓝实线：生态链路</dt>
              <dd className="mt-1 leading-relaxed text-muted-foreground">
                同一子分类站点之间的关联，用来发现同一条工作流里的上下游与同域生态项目。
              </dd>
            </div>
            <div>
              <dt className="font-medium">翠绿外环与 OS 徽标：开源项目</dt>
              <dd className="mt-1 leading-relaxed text-muted-foreground">
                只标记有开源标签（含开源免费 / Open Source 变体）或链接到开源仓库的项目；可自托管不等于开源，不混标。
              </dd>
            </div>
            <div>
              <dt className="font-medium">抽样方式：生态簇优先</dt>
              <dd className="mt-1 leading-relaxed text-muted-foreground">
                图谱每次展示 24–36 站，优先抽取互相连通的生态簇（每簇 3–6 站，如「开源簇」「短剧簇」），孤立站点不超过 15%；点「换一批生态簇」可探索另一批子图。
              </dd>
            </div>
            <div>
              <dt className="font-medium">搜索与筛选</dt>
              <dd className="mt-1 leading-relaxed text-muted-foreground">
                顶部搜索框检索站内全部收录站点（不只当前抽样的 24 站），选中后进入平替雷达，以该站点为中心展示一跳平替与上下游生态；场景按钮在全部、研发全栈、UI &amp; 设计、AI 实验室、效率创作之间切换，切换时重新抽样；图例可点击过滤：只看开源、仅看平替关系、仅看生态链路，再点一次取消。
              </dd>
            </div>
            <div>
              <dt className="font-medium">视图操作</dt>
              <dd className="mt-1 leading-relaxed text-muted-foreground">
                点击节点打开详情抽屉，可直达官网并查看关联拓扑；放大、缩小按钮调整比例，重置视图恢复初始位置，按住画布拖拽可平移。
              </dd>
            </div>
            <div>
              <dt className="font-medium">键盘漫游</dt>
              <dd className="mt-1 leading-relaxed text-muted-foreground">
                用 Tab 聚焦节点后，方向键按画面方位移动到相邻节点，回车打开详情。
              </dd>
            </div>
          </dl>
          {/* SSR 内链枢纽：图谱为客户端渲染，爬虫与落地用户此前无法从本页
              流向平替/对比/场景承接页。锚文本用任务词，目标均为站内现有路由。 */}
          <nav aria-label="平替与选型入口" className="mt-10 border-t border-border/60 pt-6">
            <h3 className="text-base font-semibold tracking-tight">从图谱继续选型</h3>
            <ul className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <li>
                <Link href="/similar" className="text-primary underline-offset-4 hover:underline">
                  按工具找平替与替代方案
                </Link>
              </li>
              <li>
                <Link href="/compare" className="text-primary underline-offset-4 hover:underline">
                  工具对比：免费额度与商用核验
                </Link>
              </li>
              <li>
                <Link href="/scenes" className="text-primary underline-offset-4 hover:underline">
                  按场景选工具与工作流
                </Link>
              </li>
              <li>
                <Link href="/sites" className="text-primary underline-offset-4 hover:underline">
                  浏览全部收录工具
                </Link>
              </li>
              <li>
                <Link href="/category" className="text-primary underline-offset-4 hover:underline">
                  按分类浏览 AI 工具
                </Link>
              </li>
            </ul>
          </nav>
        </Container>
      </section>
    </>
  )
}
