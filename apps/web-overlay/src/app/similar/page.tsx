import { Suspense } from 'react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { Footer } from '@/components/footer'
import { SimilarHubClient } from '@/components/similar-hub-client'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { clampMetaTitle } from '@/lib/seo/meta-title'

/**
 * 相似网站发现枢纽页（/similar，平替词簇承接页）收录口径：
 *
 * - 无 ?q= 的枢纽页可索引，canonical 自指 /similar；
 * - ?q= 变体是查询参数薄页（结果全在客户端岛，SSR 无内容），组合无限，
 *   一律 noindex,follow + canonical 归一 /similar（同 /search 口径）；
 *   真正承接「X 平替」长尾的是服务端渲染的 /similar/[domain]。
 * - 进 sitemap STATIC_PATHS 待 sitemap-entries.ts 在途 PR 合入后跟进，
 *   本文件不碰该清单，避免与在途改动冲突。
 */
type SimilarSearchParams = Promise<{ q?: string | string[] }>

/**
 * q 归一化唯一判定：generateMetadata 的 noindex 与正文 BreadcrumbList
 * 门控共用，避免两处口径漂移（noindex 页仍输出结构化数据）。
 */
async function parseSimilarQuery(searchParams?: SimilarSearchParams): Promise<string> {
  const sp = searchParams ? await searchParams : {}
  const rawQ = Array.isArray(sp.q) ? sp.q[0] : sp.q
  return typeof rawQ === 'string' ? rawQ.trim().slice(0, 60) : ''
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams?: SimilarSearchParams
}): Promise<Metadata> {
  const q = await parseSimilarQuery(searchParams)

  // 注意：根 layout 已配 title.template = '%s - 58q8网址导航大全'，此处不再重复拼接站名后缀
  const title = clampMetaTitle(q ? `与 ${q} 最相似的网站与平替` : '相似网站发现与竞品平替分析')
  const description = q
    ? `基于标签特异性、BGE 语义向量、分类亲缘与图谱受众 5 大维度，为你实时挖掘与「${q}」最相似的网站与高质量平替方案。`
    : '输入任意网址、域名或网站名称，融合标签特异性、语义内容、分类亲缘、产品属性与图谱受众 5 大维度，秒级发现最相似的替代网站。'

  return {
    title,
    description,
    alternates: { canonical: '/similar' },
    ...(q ? { robots: { index: false, follow: true } } : {}),
    // pageShareMetadata 是 async 工厂：漏 await 展开的是 Promise，
    // og/twitter 会整组丢失（此前本页正是如此，全仓唯一一处）。
    ...(await pageShareMetadata({
      title,
      description,
      url: '/similar',
    })),
  }
}

/** SSR 内链枢纽：任务锚文本链向真实路由，爬虫与落地用户都能继续走。 */
const HUB_LINKS = [
  { href: '/scenes', label: '按场景找能办完一件事的网站流程' },
  { href: '/category', label: '按分类浏览 AI 工具与网站目录' },
  { href: '/sites', label: '全部收录网站列表' },
  { href: '/graph', label: '平替图谱：看同类工具的替代关系' },
  { href: '/hot', label: '近期热门网站与工具' },
] as const

const SIMILAR_CRUMBS = [
  { label: '首页', path: '/' },
  { label: '相似网站发现', path: '/similar' },
]

/**
 * 面包屑结构化数据与 metadata 同口径：?q= 变体 noindex，BreadcrumbList
 * 同步关闭（breadcrumbs.tsx 既定口径）；可见面包屑照常渲染。
 * searchParams 读取隔离在 Suspense 内（同 /search 的 Cache Components
 * 惯例），静态壳（H1/内链）不被查询参数拖成动态渲染。
 */
async function SimilarBreadcrumbs({
  searchParams,
}: {
  searchParams?: SimilarSearchParams
}) {
  const q = await parseSimilarQuery(searchParams)
  return <Breadcrumbs jsonLd={!q} items={SIMILAR_CRUMBS} />
}

// 相似网站发现页：输入网址/域名/站名，实时挖掘相似站点。
export default function SimilarSitesPage({
  searchParams,
}: {
  searchParams?: SimilarSearchParams
}) {
  return (
    <Container as="main" id="main-content" className="min-h-[100dvh]">
      <div className="min-h-[85vh] py-6 sm:py-10 max-w-5xl mx-auto space-y-6">
        <Suspense fallback={<Breadcrumbs jsonLd={false} items={SIMILAR_CRUMBS} />}>
          <SimilarBreadcrumbs searchParams={searchParams} />
        </Suspense>
        {/* SSR 正文：H1 与说明不依赖客户端岛，爬虫落地即可抓到主题与内链 */}
        <header className="space-y-2">
          <h1 className="text-xl sm:text-2xl font-bold text-foreground">
            相似网站发现与竞品平替分析
          </h1>
          <p className="text-xs sm:text-sm leading-relaxed text-muted-foreground">
            输入任意网址、域名或网站名称，按标签特异性、语义内容、分类亲缘、产品属性与图谱受众
            5 大维度，找出最相似的替代网站与高质量平替方案；每个结果都带匹配理由，不排名、不打分。
          </p>
          <nav aria-label="相关发现入口" className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
            {HUB_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="text-xs sm:text-sm text-primary hover:underline"
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </header>
        <Suspense
          fallback={
            <div className="h-64 rounded-3xl border border-border/70 bg-card/50 animate-pulse" />
          }
        >
          <SimilarHubClient />
        </Suspense>
      </div>
      <Footer />
    </Container>
  )
}
