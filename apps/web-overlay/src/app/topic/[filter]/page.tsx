import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { cacheLife, cacheTag } from 'next/cache'
import { ArrowRight, CheckCircle2, Compass, ExternalLink, Scale, Sparkles } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { Footer } from '@/components/footer'
import { JsonLd } from '@/components/json-ld'
import { SiteFavicon } from '@/components/site-favicon'
import { hubGet } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { fetchPagedCatalog } from '@/lib/server/sites-catalog'
import type { HubSite } from '@/lib/navhub-api/types'
import { loadCurrentYear, pageShareMetadata } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { itemListLd } from '@/lib/seo/json-ld'
import { pricingDisplayOfFacets } from '@/lib/site-decision'
import { loadCategories } from '@/lib/server/categories'

export interface TopicDefinition {
  slug: string
  title: string
  shortLabel: string
  summary: string
  match: (site: HubSite, categoryTitleMap: Map<string, string>) => boolean
}

const OPEN_SOURCE_TAGS = new Set(['开源', 'open-source', 'opensource', 'oss', 'foss', 'self-hosted', '自托管', 'mit'])

function hasFacet(site: HubSite, key: string, values: string[]): boolean {
  const arr = site.facets?.[key]
  if (!Array.isArray(arr)) return false
  return arr.some((v) => values.includes(String(v).toLowerCase()))
}

const AI_TOKEN_RE = /(?:^|[\s#/\-_])(ai|aigc|llm|agent|rag|mcp|gpt|deepseek|claude|大模型|智能体|人工智能)(?:$|[\s/\-_])/i
const NON_AI_CAT_RE = /电商|购物|生活|娱乐|影视|短剧|体育|旅游|美食|政务|金融|招聘|医疗|健康/

function isAiSite(site: HubSite, categoryTitleMap: Map<string, string>): boolean {
  const catName = (site.categoryId ? categoryTitleMap.get(site.categoryId) : '') ?? ''
  if (NON_AI_CAT_RE.test(catName)) return false
  if (/(?:^|[\s/])ai|智能体|大模型|aigc/i.test(catName)) return true
  if (hasFacet(site, 'scene', ['ai'])) return true
  const tags = (site.tags ?? []).map((t) => t.toLowerCase())
  return tags.some((t) => t !== 'ai-赋能' && AI_TOKEN_RE.test(t))
}

function isCnDirectSite(site: HubSite): boolean {
  const tags = (site.tags ?? []).map((t) => t.toLowerCase())
  return (
    hasFacet(site, 'access', ['cn_direct', 'cn-direct']) ||
    tags.some((t) => t.includes('国内直连') || t === '国产' || t === '中文')
  )
}

function isOpenSourceSite(site: HubSite): boolean {
  const tags = (site.tags ?? []).map((t) => t.toLowerCase())
  return (
    hasFacet(site, 'pricing', ['open_source']) ||
    tags.some((t) => OPEN_SOURCE_TAGS.has(t)) ||
    String(site.url ?? '').toLowerCase().includes('github.com')
  )
}

function isFreeSite(site: HubSite): boolean {
  const tags = (site.tags ?? []).map((t) => t.toLowerCase())
  return (
    hasFacet(site, 'pricing', ['free', 'open_source', 'freemium']) ||
    tags.some((t) => t.includes('免费') || OPEN_SOURCE_TAGS.has(t))
  )
}

function isEfficiencySite(site: HubSite, categoryTitleMap: Map<string, string>): boolean {
  const catName = (site.categoryId ? categoryTitleMap.get(site.categoryId) : '') ?? ''
  const tags = (site.tags ?? []).map((t) => t.toLowerCase())
  return (
    /办公|效率|笔记|协作|写作|文档/i.test(catName) ||
    hasFacet(site, 'scene', ['efficiency']) ||
    tags.some((t) => /办公|协作|笔记|效率|ppt|文档|思维导图/.test(t))
  )
}

export const TOPIC_DEFINITIONS: readonly TopicDefinition[] = [
  {
    slug: 'cn-direct-ai',
    title: '国内直连 AI 工具精选',
    shortLabel: '国内直连 AI',
    summary: '筛选无需额外网络门槛即可直接访问的实用 AI 产品，覆盖对话问答、长文写作、代码辅助与图像生成。',
    match: (site, catMap) => isAiSite(site, catMap) && isCnDirectSite(site),
  },
  {
    slug: 'open-source-ai',
    title: '免费开源 AI 工具与大模型项目',
    shortLabel: '开源免费 AI',
    summary: '汇聚支持私有化部署、开放源码或遵循 MIT/Apache 等协议的开源 AI 智能体、推理框架与客户端工具。',
    match: (site, catMap) => isAiSite(site, catMap) && isOpenSourceSite(site),
  },
  {
    slug: 'free-ai-tools',
    title: '免费与免费增值 AI 工具合集',
    shortLabel: '免费 AI 工具',
    summary: '整理提供免费基础额度、开源免费或免费增值方案的精选 AI 工具，帮助个人与小团队零门槛上手。',
    match: (site, catMap) => isAiSite(site, catMap) && isFreeSite(site),
  },
  {
    slug: 'efficiency-office',
    title: '效率办公与协作文档工具精选',
    shortLabel: '效率办公专题',
    summary: '围绕知识库笔记、多人协作文档、AI 写作排版与待办流转整理的高频生产力站点，兼顾国内访问与免费可用性。',
    match: (site, catMap) => isEfficiencySite(site, catMap),
  },
] as const

export function findTopic(filter: string): TopicDefinition | null {
  return TOPIC_DEFINITIONS.find((t) => t.slug === filter) ?? null
}

async function loadTopicSites(filter: string) {
  'use cache'
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 })
  cacheTag(HUB_CACHE_TAG)
  const def = findTopic(filter)
  if (!def) return null
  const [catalog, categories] = await Promise.all([
    // 显式钉住翻页上界（默认 10x1000；超过 1 万条让 truncated 如实暴露，不许无界翻页）
    fetchPagedCatalog<HubSite>(
      (offset, limit) =>
        hubGet<HubSite[]>(`/api/sites?status=active&limit=${limit}&offset=${offset}`, 60, 8000),
      { maxChunks: 10 },
    ),
    loadCategories(60),
  ])
  // 失败/空表绝不进 'use cache'：避免构建期或短暂抖动把 0 站结果缓存一整轮
  if (catalog.failed || catalog.items.length === 0) {
    throw new Error('topic catalog unavailable')
  }
  const catMap = new Map<string, string>()
  for (const c of categories ?? []) {
    catMap.set(c.id, c.title)
  }
  const matched = catalog.items
    .filter((s) => (s as HubSite & { enabled?: boolean }).enabled !== false && def.match(s, catMap))
    .slice(0, 60)
  return { sites: matched, degraded: false, catEntries: Array.from(catMap.entries()) }
}

async function safeLoadTopicSites(filter: string) {
  try {
    return await loadTopicSites(filter)
  } catch {
    return null
  }
}

export function generateStaticParams() {
  return TOPIC_DEFINITIONS.map((t) => ({ filter: t.slug }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ filter: string }>
}): Promise<Metadata> {
  const { filter } = await params
  const def = findTopic(filter)
  if (!def) {
    return {
      title: '专题未找到',
      description: '请求的专题聚合页不存在，请浏览全站分类或首页目录。',
      robots: { index: false, follow: true },
    }
  }
  const [data, year] = await Promise.all([safeLoadTopicSites(filter), loadCurrentYear()])
  const count = data?.sites.length ?? 0
  const title = count > 0 ? `${def.title}（${year}年 ${count} 款实录）` : def.title
  const topNames = (data?.sites ?? []).slice(0, 4).map((s) => s.title).join('、')
  const description = topNames
    ? `${def.summary} 当前已收录 ${count} 个相关工具，包括 ${topNames} 等，支持详情查看与同类平替对比。`
    : def.summary
  const canonical = `/topic/${encodeURIComponent(def.slug)}`
  return {
    title,
    description,
    alternates: { canonical },
    ...(await pageShareMetadata({ title, description, url: canonical })),
  }
}

export default async function TopicFilterPage({
  params,
}: {
  params: Promise<{ filter: string }>
}) {
  const { filter } = await params
  const def = findTopic(filter)
  if (!def) notFound()

  const [data, origin, year] = await Promise.all([
    safeLoadTopicSites(filter),
    Promise.resolve(configuredSiteOrigin()),
    loadCurrentYear(),
  ])
  const sites = data?.sites ?? []
  const catMap = new Map<string, string>(data?.catEntries ?? [])
  const cnCount = sites.filter(isCnDirectSite).length
  const freeCount = sites.filter(isFreeSite).length

  return (
    <Container as="main" id="main-content">
      {origin && sites.length > 0 ? (
        <JsonLd
          data={itemListLd(
            origin,
            sites.map((s) => ({ id: s.id, title: s.title, description: s.description })),
            def.title,
          )}
        />
      ) : null}

      <div className="py-6 sm:py-10 max-w-5xl mx-auto space-y-6">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '全站目录', path: '/sites' },
            { label: def.shortLabel, path: `/topic/${def.slug}` },
          ]}
        />

        <header className="rounded-2xl border border-border/70 bg-card/80 p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-primary font-medium">
              <Sparkles className="w-3.5 h-3.5" aria-hidden />
              <span>专题聚合 · {year} 实测目录</span>
            </span>
            <span>共匹配 {sites.length} 个活跃站点</span>
          </div>

          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">{def.title}</h1>

          <p className="text-sm text-muted-foreground leading-relaxed">{def.summary}</p>

          {/* GEO 可引用摘要卡 */}
          {sites.length > 0 && (
            <div className="rounded-xl border border-border/60 bg-muted/35 p-3.5 text-xs text-foreground leading-relaxed">
              <span className="font-semibold">选型事实摘要（{year} 站内数据）：</span>
              本专题共精选 <strong>{sites.length}</strong> 款工具，其中{' '}
              <strong>{cnCount}</strong> 款支持国内直连、<strong>{freeCount}</strong>{' '}
              款提供免费额度或开源可用；代表站点包括{' '}
              {sites.slice(0, 4).map((s, i) => (
                <span key={s.id}>
                  {i > 0 ? '、' : ''}
                  <Link href={`/site/${encodeURIComponent(s.id)}`} className="text-primary hover:underline font-medium">
                    {s.title}
                  </Link>
                </span>
              ))}
              。
            </div>
          )}

          {/* 专题切换胶囊 */}
          <nav aria-label="其他属性专题" className="flex flex-wrap items-center gap-1.5 pt-1">
            {TOPIC_DEFINITIONS.map((t) => {
              const active = t.slug === def.slug
              return (
                <Link
                  key={t.slug}
                  href={`/topic/${t.slug}`}
                  className={
                    active
                      ? 'inline-flex items-center rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground'
                      : 'inline-flex items-center rounded-full border border-border/70 bg-background px-3 py-1 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground transition-colors'
                  }
                >
                  {t.shortLabel}
                </Link>
              )
            })}
          </nav>
        </header>

        {sites.length === 0 ? (
          <div className="rounded-2xl border border-border/60 bg-card/60 p-8 text-center space-y-3">
            <Compass className="w-8 h-8 text-muted-foreground mx-auto" />
            <p className="text-sm text-muted-foreground">暂时未拉取到专题站点，请稍后刷新或浏览全部分类。</p>
            <Link href="/category" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
              <span>前往全站分类目录</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        ) : (
          <ol className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {sites.map((site, idx) => {
              const pricing = pricingDisplayOfFacets(site.facets)
              const catName = site.categoryId ? catMap.get(site.categoryId) : null
              let host = ''
              try {
                host = new URL(site.url).hostname.replace(/^www\./, '')
              } catch {
                host = ''
              }
              return (
                <li
                  key={site.id}
                  className="rounded-xl border border-border/70 bg-card/85 p-4 flex flex-col justify-between gap-3 hover:border-primary/40 transition-colors"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <span className="text-[11px] font-mono text-muted-foreground w-5 shrink-0">#{idx + 1}</span>
                        <SiteFavicon
                          title={site.title}
                          url={site.url}
                          icon={site.iconKey ?? undefined}
                          className="w-7 h-7 rounded-lg shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <Link
                            href={`/site/${encodeURIComponent(site.id)}`}
                            className="font-semibold text-sm text-foreground hover:text-primary hover:underline truncate block"
                          >
                            {site.title}
                          </Link>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            {catName && <span>{catName}</span>}
                            {isCnDirectSite(site) && (
                              <span className="inline-flex items-center gap-0.5 text-success font-medium">
                                <CheckCircle2 className="w-3 h-3" aria-hidden />
                                国内直连
                              </span>
                            )}
                            {pricing && <span>· {pricing.label}</span>}
                          </div>
                        </div>
                      </div>
                    </div>

                    {site.description && (
                      <p className="text-xs text-muted-foreground leading-relaxed line-clamp-2">
                        {site.description}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/50 text-xs">
                    <div className="flex items-center gap-2">
                      <Link
                        href={`/site/${encodeURIComponent(site.id)}`}
                        className="text-primary hover:underline font-medium"
                      >
                        详情与评测
                      </Link>
                      {host && (
                        <Link
                          href={`/similar/${encodeURIComponent(host)}`}
                          className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                        >
                          <Scale className="w-3 h-3" aria-hidden />
                          <span>找平替</span>
                        </Link>
                      )}
                    </div>
                    <a
                      href={site.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-muted-foreground hover:text-primary"
                    >
                      <span>访问</span>
                      <ExternalLink className="w-3 h-3" aria-hidden />
                    </a>
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </div>

      <Footer />
    </Container>
  )
}
