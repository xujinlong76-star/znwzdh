import type { Metadata } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { notFound, permanentRedirect } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { hubGet } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { safeDecodeParam } from '@/lib/server/route-params'
import type { HubSite } from '@/lib/navhub-api/types'
import { TagResultsBoard } from '@/components/tag-results-board'
import { RelatedTags } from '@/components/related-tags'
import type { RelatedTag } from '@/lib/navhub-api/catalog'
import { MIN_SITES_FOR_TAG_INDEX } from '@/lib/seo/thresholds'
import { isTagSynonymAlias, resolveCanonicalTagSlug } from '@/lib/seo/tag-taxonomy'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { itemListLd } from '@/lib/seo/json-ld'
import { tagMetaDescription } from '@/lib/seo/site-description'
import { tagFaqs, tagIntroParagraphs } from '@/lib/seo/tag-copy'
import { tagKeywords } from '@/lib/seo/keywords'
import { JsonLd } from '@/components/json-ld'

/**
 * 标签结果页（服务端取数 + 客户端岛渲染）。
 *
 * 为什么服务端化：站点卡片标题的 `/site/{id}` 内链必须进 **SSR HTML**。
 * 改版前整页 useEffect 取数，爬虫首轮只看到骨架屏。现在服务端取数经 props
 * 下发，首帧渲染即 SSR，每个标签页 50-100 条站点内链进入 HTML——
 * 这是 `/site/{id}` 详情页除 `/sites` 目录外的第二批入链（孤岛 2163 → ≈71
 * 的关键一步）。
 *
 * limit=100 是中枢 search 的单次上限（也是「加载更多」缺失下的取数上限）：
 * 命中数超过 100 时中枢会回报 hasMore，页面据此把「共 N 个站点」改成
 * 「本页列出 N 个（可能还有更多）」，不给假总数。
 * hubGet 失败返回 null → degraded=true 交给客户端岛出降级提示 + 重试。
 *
 * revalidate=60：369 个标签页每个都直出 50-100 条站点内链（爬虫面）。
 * 带缓存后爬虫重复抓取走 Next Data Cache，不再每次打穿 hub 的 search
 * 聚合查询——这是孤岛收敛后 hub 端最大的负载来源（Phase 6a）。
 * identity 不带：公开检索即可，个性化是客户端重试时的增强项。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/** 空参数列表 = 不在构建期枚举 369 个标签，首次请求按需生成并进 ISR 缓存 */
export async function generateStaticParams() {
  // Cache Components 下 generateStaticParams 返回空数组会报错：取到数据时返回 1 个真实参数预渲染，未列路径仍请求时生成；取不到数据时返回哨兵参数（页面对不存在的条目走 notFound，预渲染出一份 404 壳供构建校验）。
  const tags = await hubGet<Array<{ slug: string }>>('/api/tags', 3600)
  const first = tags?.find((t) => t?.slug)
  return [{ slug: first?.slug ?? '__cc-prerender__' }]
}

/** 标签元信息（resolve 通道）：name 是规范名，description 为回填的标签描述 */
type TagMeta = { ok: boolean; tag: { name: string; slug: string; description: string | null } | null }

/**
 * 服务端取数（generateMetadata 与页面共用；同请求内 fetch memoization 去重）。
 *
 * 两个通道各自的角色：
 * - search hits：**存活站点数**（候选集过滤 deleted_at/enabled），是
 *   B-8 noindex 分层与 404 判定的权威口径；
 * - resolve：标签规范名与描述（82 条由 scripts/tag-descriptions.mjs 回填）。
 */
async function loadTagPage(slug: string) {
  // Cache Components：页面/metadata 顶层直接 await hubGet 属未缓存数据，预渲染
  // 直接报错（2026-12-07 CI 构建实测 /tags/[slug] prerender 失败）；取数收进
  // 'use cache' 一档（60s + 中枢标签），与 /tags 列表页 loadTags 同形。
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const [res, tagRes, rawRelated] = await Promise.all([
    // status=active 必须下推到中枢：标签页只展示存活站点，而 limit=100 是硬上限。
    // 不带这个参数时，broken/pending 会先占掉名额，页面再过滤就可能把本来达标的
    // 标签误判成薄页（noindex），与 /api/tags 的存活计数、sitemap 门槛不同口径。
    hubGet<{ hits: Array<{ site: HubSite }>; hasMore?: boolean }>(
      '/api/search?q=&status=active&tag=' + encodeURIComponent(slug) + '&limit=100',
      60,
    ),
    hubGet<TagMeta>('/api/tags/resolve?q=' + encodeURIComponent(slug), 60),
    hubGet<{ ok: boolean; tagSlug: string; related: RelatedTag[] }>(
      '/api/tags/' + encodeURIComponent(slug) + '/related?limit=12',
      60,
    ),
  ])
  // 索引门槛按 **active** 站点算：broken 站点仍会出现在 search 候选集里，
  // 但它们不该为一个薄标签页凑数（实测唯一达标的标签有 2/5 是 broken）。
  const sites = (res?.hits ?? [])
    .map((h) => h.site)
    .filter((s): s is HubSite => Boolean(s))
    .filter((s) => s.status === 'active')
  const related = (rawRelated && (rawRelated as { ok?: boolean; related?: RelatedTag[] }).ok)
    ? (rawRelated as { ok?: boolean; related?: RelatedTag[] }).related ?? []
    : null
  return { res, sites, tagRes, related }
}

/**
 * 每页独立的 title/description/robots（2026-10-21 从 layout 迁到 page）。
 *
 * 为什么迁：改版前 layout 里是写死的 `title: '标签详情'`——369 个标签页
 * 共享同一个 title/description，正是方案验收表「重复 title 页面 2100 → 0」
 * 要消灭的对象。且实测 `/tags/layout.tsx` 的字符串 title 会截断根
 * title.template 向孙级传递，放 layout 里连品牌后缀都拿不到；page 级
 * metadata 不受影响（与 /sites、/site/[id] 同构）。
 *
 * B-8 薄标签分层（方案 §4.1 定稿，count 驱动、无写死名单）：
 * - 存活站点 ≥ MIN_SITES_FOR_TAG_INDEX（3）→ 默认可索引，进 sitemap；
 * - <3（1–2 站长尾）→ `noindex,follow`：页面保留、内链照常传权重，
 *   但不进搜索索引——薄内容页不与站点详情页竞争同一词；
 * - 0 站与不存在的标签 → 页面侧 notFound()（真 404，见下方）。
 *
 * 规范 URL：resolve 通道命中别名时 canonical 指向规范页；resolve 抖动时
 * 退回 tag-taxonomy.json 的静态同义词映射，避免旧大小写/空格 URL 自指。
 * 301/410 刻意不用：标签计数随站点增删会变，noindex 是唯一可逆的处置。
 */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()
  const { res, sites, tagRes, related } = await loadTagPage(safeSlug)
  const name = tagRes?.tag?.name ?? safeSlug
  // resolve 返回的是规范 slug：别名/原名 URL（如 /tags/AI 编程）与规范页
  // 内容完全相同，canonical 必须指向规范页，否则同一内容在两个 URL 上竞争。
  // resolve 失败（中枢抖动）时退回请求 slug，至少保持自指不串页。
  const canonicalSlug = tagRes?.tag?.slug ?? resolveCanonicalTagSlug(safeSlug) ?? safeSlug
  // search 失败（res === null）时按可索引处理：降级渲染不该把整批标签页
  // 临时标成 noindex；只有确认了真实存活数才降档。
  const indexable = res === null || sites.length >= MIN_SITES_FOR_TAG_INDEX
  const canonical = `/tags/${encodeURIComponent(canonicalSlug)}`
  const title = `「${name}」相关站点`
  const topSiteTitles = sites.map((s) => s.title)
  const relatedNames = (related ?? []).map((r) => r.name || r.slug)
  const description = tagMetaDescription({
    name,
    rawDescription: tagRes?.tag?.description,
    siteCount: sites.length,
    truncated: Boolean(res?.hasMore),
    topSiteTitles,
    relatedNames,
  })
  return {
    title,
    description,
    keywords: tagKeywords({ name, relatedNames, topSiteTitles }),
    alternates: { canonical },
    // og/twitter 走工厂：裸 openGraph 会整体替换根层默认值（丢 image/type/site_name/locale）
    ...(await pageShareMetadata({
      url: canonical,
      title,
      description,
      // 中枢没答上来时不指动态卡（卡片拿不到真实站点数，默认品牌卡更诚实）
      ...(res === null ? {} : { imageUrl: ogImageUrl(canonical), imageAlt: `${name} · 山羊胡标签` }),
    })),
    ...(indexable ? {} : { robots: { index: false, follow: true } }),
  }
}

/**
 * 标签详情服务端页：该标签下的站点列表与相关标签。
 *
 * 数据来源：loadTagPage；同义词旧 slug 308 到规范页，0 命中 404。
 */
export default async function TagDetailPage({ params }: { params: Promise<{ slug: string }> }) {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()
  const { res, sites, tagRes, related } = await loadTagPage(safeSlug)
  const canonicalSlug = tagRes?.tag?.slug ?? resolveCanonicalTagSlug(safeSlug) ?? safeSlug
  // 旧同义词/大小写 URL 走 308 到规范页。必须放在 0 命中 notFound 之前：
  // 归并后旧 slug 已从检索索引移除，先判 404 会把合法别名页误判成不存在。
  // tagRes 命中才跳：中枢未确认规范标签时只输出 canonical，避免跳到空页。
  if (tagRes?.tag && isTagSynonymAlias(safeSlug) && canonicalSlug !== safeSlug) {
    permanentRedirect(`/tags/${encodeURIComponent(canonicalSlug)}`)
  }
  // 真 404（软 404 消灭战）：search 成功但 0 命中 = 标签无存活站点或压根
  // 不存在（方案 §4.1：两类都 404）。search **失败**（res === null）不 404——
  // 中枢挂了不该把整站标签页打成 404，降级渲染由岛负责。
  if (res !== null && sites.length === 0) notFound()
  const indexable = res === null || sites.length >= MIN_SITES_FOR_TAG_INDEX
  const name = tagRes?.tag?.name ?? safeSlug
  const origin = configuredSiteOrigin()
  // 标签页正文（2026-12-16，分类页同构落地）：站点列表之外补「介绍 + FAQ」消薄内容。
  // 只在可索引（存活站点 ≥3 且非降级）时输出：noindex 的薄标签页不需要正文，
  // 避免几十上百个 1–2 站的标签页批量生成近似文案。全部 SSR 输出，不挂 FAQPage 标记。
  const copyInput = {
    name,
    total: sites.length,
    truncated: Boolean(res?.hasMore),
    topSiteTitles: sites.slice(0, 3).map((s) => s.title),
    related: (related ?? []).map((r) => ({ name: r.name || r.slug, sharedSites: r.sharedSites })),
  }
  const introParagraphs = indexable && sites.length > 0 ? tagIntroParagraphs(copyInput) : []
  const faqs = indexable && sites.length > 0 ? tagFaqs(copyInput) : []
  return (
    <Container as="main" id="main-content">
      {indexable && origin && sites.length > 0 ? (
        <JsonLd data={itemListLd(origin, sites, `「${name}」相关站点`)} />
      ) : null}
      <div className="py-4 sm:py-8 space-y-5 sm:space-y-6">
        <Breadcrumbs
          jsonLd={indexable}
          items={[
            { label: '首页', path: '/' },
            { label: '标签云', path: '/tags' },
            { label: name, path: `/tags/${encodeURIComponent(canonicalSlug)}` },
          ]}
        />
        {origin && indexable && sites.length > 0 ? (
          <JsonLd
            data={itemListLd(
              origin,
              sites.map((site) => ({ id: site.id, title: site.title })),
              `「${name}」相关站点`,
            )}
          />
        ) : null}
        <TagResultsBoard
          slug={canonicalSlug}
          initialSites={sites}
          degraded={res === null}
          initialTruncated={Boolean(res?.hasMore)}
          tagDescription={tagRes?.tag?.description ?? null}
        />
        <RelatedTags tagSlug={canonicalSlug} related={related} />
        {/* 标签介绍与 FAQ（2026-12-16 · 分类页同构 SEO 正文）：
            标签页此前除 hero 与站点卡片外无可读正文，属薄内容。
            这里补 2 段基于真实数字的介绍 + 3 条 FAQ，全部 SSR 输出。 */}
        {introParagraphs.length > 0 ? (
          <section aria-labelledby="tag-about-title" className="space-y-3 border-t border-border/60 pt-3">
            <h2 id="tag-about-title" className="text-sm font-semibold text-foreground">
              关于「{name}」
            </h2>
            <div className="space-y-2 text-sm leading-6 text-muted-foreground">
              {introParagraphs.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
            {faqs.length > 0 ? (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-foreground">常见问题</h3>
                {faqs.map((faq) => (
                  <details key={faq.question} className="rounded-lg border border-border/60 px-3 py-2">
                    <summary className="cursor-pointer text-sm font-medium text-foreground">
                      {faq.question}
                    </summary>
                    <p className="mt-1.5 text-sm leading-6 text-muted-foreground">{faq.answer}</p>
                  </details>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
      <Footer />
    </Container>
  )
}
