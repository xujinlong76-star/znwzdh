import type { Metadata } from 'next'
import Link from 'next/link'
import { cacheLife, cacheTag } from 'next/cache'
import { ArrowRight, ExternalLink, Scale, Sparkles } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { Footer } from '@/components/footer'
import { JsonLd } from '@/components/json-ld'
import { SiteFavicon } from '@/components/site-favicon'
import { hubGetProbe } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { loadSiteDecision } from '@/lib/server/site-decision'
import type { HubSearchResult, HubSite } from '@/lib/navhub-api/types'
import { loadCurrentYear, pageShareMetadata } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { itemListLd } from '@/lib/seo/json-ld'
import { platformLabelsOf, pricingDisplay, pricingDisplayOfFacets, rankDisplay } from '@/lib/site-decision'

function accessLabelOf(site: HubSite): string {
  const access = (site.facets?.access ?? []).map((v) => String(v).toLowerCase())
  if (access.some((v) => v === 'cn_direct' || v === 'cn-direct')) return '国内直连'
  if (access.some((v) => v === 'proxy_needed' || v === 'overseas')) return '需海外网络'
  return '请实测连通性'
}

function parseVsPair(raw: string): { left: string; right: string } | null {
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    decoded = raw
  }
  const idx = decoded.toLowerCase().indexOf('-vs-')
  if (idx <= 0 || idx >= decoded.length - 4) return null
  const left = decoded.slice(0, idx).trim()
  const right = decoded.slice(idx + 4).trim()
  if (!left || !right || left === right) return null
  return { left, right }
}

function normHost(raw: string): string {
  try {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    return new URL(withProto).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return raw.toLowerCase().replace(/^www\./, '')
  }
}

async function resolveOneSide(query: string): Promise<HubSite | null> {
  const clean = query.trim()
  if (!clean) return null
  // 1. 先按 ID 直查单站（覆盖 /similar/ 页面生成的 UUID / nav-* 链接）
  const directProbe = await hubGetProbe<HubSite>(
    `/api/sites/${encodeURIComponent(clean)}`,
    0,
    8000,
  )
  if (directProbe.status === 'failed') {
    throw new Error('vs direct probe failed')
  }
  if (directProbe.status === 'ok' && directProbe.data?.id) {
    return directProbe.data
  }
  // 2. 再走轻量检索（/api/search 返回 hits[].site，覆盖域名 / 标题形态如 cursor.com-vs-github.com）
  const searchProbe = await hubGetProbe<HubSearchResult>(
    `/api/search?status=active&limit=10&record=0&q=${encodeURIComponent(clean)}`,
    0,
    8000,
  )
  if (searchProbe.status === 'failed') {
    throw new Error('vs search probe failed')
  }
  const candidates =
    searchProbe.status === 'ok'
      ? (searchProbe.data?.hits ?? []).map((h) => h.site).filter((s): s is HubSite => Boolean(s?.id))
      : []
  const qLower = clean.toLowerCase()
  const hit =
    candidates.find((s) => normHost(s.url) === qLower) ??
    candidates.find((s) => s.title.toLowerCase() === qLower) ??
    candidates.find((s) => normHost(s.url).includes(qLower)) ??
    candidates[0]
  return hit ?? null
}

async function loadVsData(pairRaw: string) {
  'use cache'
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 })
  cacheTag(HUB_CACHE_TAG)
  if (pairRaw === '__cc-prerender__') return null
  const parsed = parseVsPair(pairRaw)
  if (!parsed) return null

  const [leftSite, rightSite] = await Promise.all([
    resolveOneSide(parsed.left),
    resolveOneSide(parsed.right),
  ])
  const [leftDecision, rightDecision] = await Promise.all([
    leftSite ? loadSiteDecision(leftSite.id) : Promise.resolve(null),
    rightSite ? loadSiteDecision(rightSite.id) : Promise.resolve(null),
  ])
  return { parsed, leftSite, rightSite, leftDecision, rightDecision }
}

async function safeLoadVsData(pairRaw: string) {
  try {
    return await loadVsData(pairRaw)
  } catch {
    return null
  }
}

export function generateStaticParams() {
  return [{ pair: '__cc-prerender__' }]
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ pair: string }>
}): Promise<Metadata> {
  const { pair } = await params
  const [data, year] = await Promise.all([safeLoadVsData(pair), loadCurrentYear()])
  const aName = data?.leftSite?.title ?? data?.parsed.left ?? '产品 A'
  const bName = data?.rightSite?.title ?? data?.parsed.right ?? '产品 B'
  const validBoth = Boolean(data?.leftSite && data?.rightSite)

  const title = validBoth
    ? `${aName} vs ${bName} 对比选型（${year} 收费额度、直连与平替差异）`
    : `${aName} vs ${bName} 工具横向对比`
  const description = validBoth
    ? `实测对比 ${aName} 与 ${bName} 的免费额度、国内直连可用性、开源属性、适用平台与分类排名差异，帮你快速决策选型。`
    : `查看站内工具对比矩阵，按免费额度、访问门槛、开源属性和适用场景快速选型。`
  const canonical = `/vs/${encodeURIComponent(pair)}`
  return {
    title,
    description,
    alternates: { canonical },
    ...(!validBoth ? { robots: { index: false, follow: true } } : {}),
    ...(await pageShareMetadata({ title, description, url: canonical })),
  }
}

export default async function VsPairPage({
  params,
}: {
  params: Promise<{ pair: string }>
}) {
  const { pair } = await params
  const [data, origin, year] = await Promise.all([
    safeLoadVsData(pair),
    Promise.resolve(configuredSiteOrigin()),
    loadCurrentYear(),
  ])

  const left = data?.leftSite ?? null
  const right = data?.rightSite ?? null
  const leftDec = data?.leftDecision ?? null
  const rightDec = data?.rightDecision ?? null
  const aName = left?.title ?? data?.parsed.left ?? '待对比产品 A'
  const bName = right?.title ?? data?.parsed.right ?? '待对比产品 B'

  const sides = [
    { site: left, dec: leftDec, label: aName },
    { site: right, dec: rightDec, label: bName },
  ].filter((x): x is { site: HubSite; dec: typeof leftDec; label: string } => x.site !== null)

  return (
    <Container as="main" id="main-content">
      {origin && sides.length === 2 ? (
        <JsonLd
          data={itemListLd(
            origin,
            sides.map((s) => ({ id: s.site.id, title: s.site.title, description: s.site.description })),
            `${aName} vs ${bName} 选型对比`,
          )}
        />
      ) : null}

      <div className="py-6 sm:py-10 max-w-4xl mx-auto space-y-6">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '相似网站发现', path: '/similar' },
            { label: `${aName} vs ${bName}`, path: `/vs/${encodeURIComponent(pair)}` },
          ]}
        />

        <header className="rounded-2xl border border-border/70 bg-card/85 p-5 sm:p-6 space-y-3">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
            <Scale className="w-3.5 h-3.5" aria-hidden />
            <span>双品对比决策 · {year} 实测数据</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
            {aName} vs {bName} 选型对比
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            基于站内真实收录档案对比双方在免费门槛、国内直连、开源状态与适用场景上的核心差异。
          </p>
        </header>

        {!left || !right ? (
          <div className="rounded-2xl border border-border/70 bg-card/70 p-6 text-center space-y-3">
            <p className="text-sm text-muted-foreground">
              暂未同时在活跃收录库中匹配到「{aName}」与「{bName}」。你可以在相似站发现中心搜单个域名并勾选任意 2–4 个站点自由横评。
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Link
                href="/similar"
                className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground"
              >
                <span>前往相似网站与平替中心</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
              <Link
                href="/compare"
                className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-border px-3.5 py-2 text-xs font-medium text-foreground hover:bg-muted"
              >
                <span>进入多站自由对比台</span>
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto rounded-2xl border border-border/70 bg-card/90">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-border/70 bg-muted/35">
                    <th className="p-3.5 font-semibold text-muted-foreground w-32 sm:w-40">对比维度</th>
                    {[
                      { site: left, dec: leftDec },
                      { site: right, dec: rightDec },
                    ].map(({ site }) => (
                      <th key={site.id} className="p-3.5 font-bold text-foreground">
                        <div className="flex items-center gap-2">
                          <SiteFavicon title={site.title} url={site.url} icon={site.iconKey ?? undefined} className="w-6 h-6 rounded-md shrink-0" />
                          <Link href={`/site/${encodeURIComponent(site.id)}`} className="relative inline-flex items-center after:absolute after:-inset-y-3.5 after:-inset-x-1.5 after:content-[''] hover:text-primary hover:underline">
                            {site.title}
                          </Link>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  <tr>
                    <td className="p-3.5 font-medium text-muted-foreground">核心定位</td>
                    <td className="p-3.5 text-foreground leading-relaxed">{left.description || '暂无描述'}</td>
                    <td className="p-3.5 text-foreground leading-relaxed">{right.description || '暂无描述'}</td>
                  </tr>
                  <tr>
                    <td className="p-3.5 font-medium text-muted-foreground">收费与免费门槛</td>
                    <td className="p-3.5 text-foreground">
                      {(leftDec?.pricing ? pricingDisplay(leftDec.pricing) : pricingDisplayOfFacets(left.facets)).label}
                    </td>
                    <td className="p-3.5 text-foreground">
                      {(rightDec?.pricing ? pricingDisplay(rightDec.pricing) : pricingDisplayOfFacets(right.facets)).label}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3.5 font-medium text-muted-foreground">访问门槛</td>
                    <td className="p-3.5 text-foreground">{accessLabelOf(left)}</td>
                    <td className="p-3.5 text-foreground">{accessLabelOf(right)}</td>
                  </tr>
                  <tr>
                    <td className="p-3.5 font-medium text-muted-foreground">支持平台</td>
                    <td className="p-3.5 text-muted-foreground">
                      {platformLabelsOf(left.facets).join(' · ') || 'Web 端'}
                    </td>
                    <td className="p-3.5 text-muted-foreground">
                      {platformLabelsOf(right.facets).join(' · ') || 'Web 端'}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3.5 font-medium text-muted-foreground">类目排名</td>
                    <td className="p-3.5 text-muted-foreground">
                      {rankDisplay(leftDec?.categoryRank ?? null)?.text ?? '收录在架'}
                    </td>
                    <td className="p-3.5 text-muted-foreground">
                      {rankDisplay(rightDec?.categoryRank ?? null)?.text ?? '收录在架'}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3.5 font-medium text-muted-foreground">特性标签</td>
                    <td className="p-3.5 text-muted-foreground">
                      {(left.tags ?? []).slice(0, 5).map((t) => `#${t}`).join(' ') || '暂无标签'}
                    </td>
                    <td className="p-3.5 text-muted-foreground">
                      {(right.tags ?? []).slice(0, 5).map((t) => `#${t}`).join(' ') || '暂无标签'}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3.5 font-medium text-muted-foreground">快捷入口</td>
                    <td className="p-3.5">
                      <div className="flex flex-wrap gap-2">
                        <a href={left.url} target="_blank" rel="noopener noreferrer" className="relative inline-flex items-center gap-1 after:absolute after:-inset-y-3.5 after:-inset-x-1.5 after:content-[''] text-primary hover:underline font-medium">
                          <span>官网</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <Link href={`/site/${encodeURIComponent(left.id)}`} className="relative inline-flex items-center after:absolute after:-inset-y-3.5 after:-inset-x-1.5 after:content-[''] text-muted-foreground hover:text-foreground">
                          详评
                        </Link>
                      </div>
                    </td>
                    <td className="p-3.5">
                      <div className="flex flex-wrap gap-2">
                        <a href={right.url} target="_blank" rel="noopener noreferrer" className="relative inline-flex items-center gap-1 after:absolute after:-inset-y-3.5 after:-inset-x-1.5 after:content-[''] text-primary hover:underline font-medium">
                          <span>官网</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <Link href={`/site/${encodeURIComponent(right.id)}`} className="relative inline-flex items-center after:absolute after:-inset-y-3.5 after:-inset-x-1.5 after:content-[''] text-muted-foreground hover:text-foreground">
                          详评
                        </Link>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/30 p-4 text-xs">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Sparkles className="w-4 h-4 text-primary shrink-0" />
                <span>想再拉入第 3 或第 4 个备选同屏对比？</span>
              </div>
              <Link
                href={`/compare?siteIds=${encodeURIComponent(`${left.id},${right.id}`)}`}
                className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-primary px-3 py-1.5 font-semibold text-primary-foreground hover:opacity-95"
              >
                <span>在对比工作台打开</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </>
        )}
      </div>

      <Footer />
    </Container>
  )
}
