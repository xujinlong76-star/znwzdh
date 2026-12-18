import { Suspense } from 'react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { Footer } from '@/components/footer'
import { SimilarHubClient } from '@/components/similar-hub-client'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { HUB_KEYWORDS } from '@/lib/seo/keywords'

/**
 * 相似网站发现页元信息：有 ?q= 时标题含查询词（分享/回退体验）。
 *
 * 索引口径（#844 平替词簇承接，2026-12-17）：无参 `/similar` 是唯一可索引
 * 承接页（进 sitemap STATIC_PATHS）；`?q=` 变体随查询词无限生成、内容为
 * 实时计算的薄页，与 /search 同口径 noindex,follow，且 canonical/og:url
 * 恒归一 `/similar`——此前无 canonical 且 og:url 随 q 自指，任意查询词
 * 都能产出一个可索引变体，稀释承接页权重。robots.txt 不 Disallow 本路径，
 * 否则爬虫读不到这里的 noindex。
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string | string[] }>
}): Promise<Metadata> {
  const sp = searchParams ? await searchParams : {}
  const rawQ = Array.isArray(sp.q) ? sp.q[0] : sp.q
  const q = typeof rawQ === 'string' ? rawQ.trim().slice(0, 60) : ''

  // 注意：根 layout 已配 title.template = '%s - 山羊胡网址导航大全'，此处不再重复拼接站名后缀
  const title = q ? `与 ${q} 最相似的网站与平替` : '相似网站发现与竞品平替分析'
  const description = q
    ? `基于标签特异性、BGE 语义向量、分类亲缘与图谱受众 5 大维度，为你实时挖掘与「${q}」最相似的网站与高质量平替方案。`
    : '输入任意网址、域名或网站名称，融合标签特异性、语义内容、分类亲缘、产品属性与图谱受众 5 大维度，秒级发现最相似的替代网站。'

  const isCleanDomain = Boolean(q && !q.includes('/') && !/\s/.test(q) && q.includes('.'))
  const canonical = isCleanDomain ? `/similar/${encodeURIComponent(q.toLowerCase())}` : '/similar'

  return {
    title: title,
    description: description,
    keywords: HUB_KEYWORDS.similar,
    alternates: { canonical },
    ...(q ? { robots: { index: false, follow: true } } : {}),
    ...(await pageShareMetadata({
      title,
      description,
      url: canonical,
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

// 相似网站发现页：输入网址/域名/站名，实时挖掘相似站点。
export default function SimilarSitesPage() {
  return (
    <Container as="main" id="main-content" className="min-h-[100dvh]">
      <div className="min-h-[85vh] py-6 sm:py-10 max-w-5xl mx-auto space-y-6">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '相似网站发现', path: '/similar' },
          ]}
        />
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
