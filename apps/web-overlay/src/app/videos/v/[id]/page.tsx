import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { loadVideoCatalog, loadVideoCategoryByIdentifier } from '@/lib/video-catalog-read'
import { safeDecodeParam } from '@/lib/server/route-params'
import { safeHref, safeSrc } from '@/lib/safe-url'
import { jsonLdScript } from '@/lib/seo/json-ld'
import { getCspNonce } from '@/lib/csp-nonce'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { clampMetaDescription } from '@/lib/seo/site-description'
import {
  buildVideoEmbedUrlForSeo,
  enrichVideoItemSeo,
  generateVideoBreadcrumbSchema,
  generateVideoObjectSchema,
} from '@/lib/video-seo'
import { lookupVideoPlatform } from '@/lib/video-platform-registry'
import { signIcon } from '@/lib/media-proxy'
import { getRelatedVideos } from '@/lib/video-recommendation'
import { VideoEmbedFacade } from '@/components/video-embed-facade'
import { VideoAiSummary } from '@/components/video-ai-summary'
import { chapterStartSec, type NavigationData, type NavigationSubItem } from '@/types/navigation'
import { clampMetaTitle } from '@/lib/seo/meta-title'

/**
 * 视频独立 SEO 索引落地页（/videos/v/[id]）
 *
 * 设计规范：
 * 1. /videos 与 /videos/player 承载交互式工作台（保持 noindex 避免参数噪音），
 *    而每条经过质量与健康度校验的视频拥有独立的静态/ISR 语义化详情页 /videos/v/[id]，
 *    显式开启搜索引擎索引（index: true, follow: true）并输出相对自引用 canonical。
 * 2. 内联注入完整 Schema.org VideoObject（含 Clip 关键时刻、SeekToAction、InteractionCounter）
 *    与 BreadcrumbList JSON-LD 结构化数据。
 * 3. 服务端直出语义化 HTML（<h1>、课程导读、可抓取章节时间戳目录、完整逐字稿索引与同分类相关课程内链），
 *    确保 Google / Bing / 百度爬虫无需执行复杂客户端脚本即可完整收录视频正文。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

// 视频详情页不预渲染静态参数（按需生成）。
export async function generateStaticParams() {
  // Cache Components 下 generateStaticParams 返回空数组会报错：取到数据时返回 1 个真实参数预渲染，未列路径仍请求时生成；取不到数据时返回哨兵参数（页面对不存在的条目走 notFound，预渲染出一份 404 壳供构建校验）。视频 id 形态不一，直接用哨兵参数（页面对不存在的视频走 notFound）。
  return [{ id: '__cc-prerender__' }]
}

interface MatchedVideoContext {
  item: NavigationSubItem
  categoryId: string
  categoryTitle: string
  subCategoryTitle?: string
  relatedItems: NavigationSubItem[]
}

/** 在单个分类内按原线性扫描语义找条目（直属条目先于子分类条目） */
function matchInCategory(cat: NavigationData["navigationItems"][number], safeId: string): MatchedVideoContext | null {
  const catItems: NavigationSubItem[] = [
    ...(cat.items || []),
    ...(cat.subCategories || []).flatMap((s) => s.items || []),
  ]

  for (const candidate of cat.items || []) {
    if (matchesVideoIdentifier(candidate, safeId)) {
      const enriched = enrichVideoItemSeo(candidate, cat.title)
      // 相关推荐只链有 videoConfig 的条目：无配置条目详情页已按不存在
      // 处理（matchesVideoIdentifier），链过去只会 404。
      const relatedPool = catItems.filter((it) => it.id !== candidate.id && it.enabled !== false && !!it.videoConfig)
      const related = getRelatedVideos(candidate, relatedPool, 6)
        .map((it) => enrichVideoItemSeo(it, cat.title))
      return {
        item: enriched,
        categoryId: cat.id,
        categoryTitle: cat.title,
        relatedItems: related,
      }
    }
  }

  for (const sub of cat.subCategories || []) {
    for (const candidate of sub.items || []) {
      if (matchesVideoIdentifier(candidate, safeId)) {
        const enriched = enrichVideoItemSeo(candidate, `${cat.title} ${sub.title}`)
        // 相关推荐只链有 videoConfig 的条目：无配置条目详情页已按不存在
      // 处理（matchesVideoIdentifier），链过去只会 404。
      const relatedPool = catItems.filter((it) => it.id !== candidate.id && it.enabled !== false && !!it.videoConfig)
        const related = getRelatedVideos(candidate, relatedPool, 6)
          .map((it) => enrichVideoItemSeo(it, cat.title))
        return {
          item: enriched,
          categoryId: cat.id,
          categoryTitle: cat.title,
          subCategoryTitle: sub.title,
          relatedItems: related,
        }
      }
    }
  }

  return null
}

/**
 * 按标识定位视频上下文（条目 + 分类 + 相关视频）。
 *
 * @param rawId 路由 id（id / seoSlug / bvid / videoId 均可）
 * @returns 匹配到的视频上下文；数据降级时查无此条抛错延迟定性 404
 */
async function loadVideoContext(rawId: string): Promise<MatchedVideoContext | null> {
  const safeId = safeDecodeParam(rawId)
  if (!safeId) return null
  // Cache Components 哨兵参数：构建期取不到真实条目时 GSP 返回哨兵，
  // 此处直接按不存在处理预渲染 404 壳，避免下方降级抛错打断构建校验；
  // 真实条目请求不经过哨兵值。
  if (safeId === '__cc-prerender__') return null

  // 分片优先：idmap 把标识定位到单个分类分片时只读那一片（详情页原本是
  // 整包读 + 线性扫描 6007 条，且整包读 no-store 让本页 ISR 失效）。
  // 分片未命中/不可用 → 回落全量扫描，匹配语义与原实现逐字一致。
  const hit = await loadVideoCategoryByIdentifier(safeId)
  if (hit) {
    const matched = matchInCategory(hit.category, safeId)
    if (matched) return matched
  }

  const load = await loadVideoCatalog()
  const data = load.data as NavigationData
  const categories = data?.navigationItems || []

  for (const cat of categories) {
    const matched = matchInCategory(cat, safeId)
    if (matched) return matched
  }

  // 数据降级（分片不可用回落、或整包读拿到基线替代）时查无此条不能定性
  // 404：基线/旧分片可能只是还没收录刚写入的新条目，而 404 会被 ISR 按
  // revalidate=300 缓存、把秒级数据滞后放大成数分钟不可见。抛错让本次
  // 生成不落缓存（错误响应不进 ISR 缓存），数据恢复后下个请求即成功。
  // 纪律全文见 lib/video-catalog-read.ts 文件头的 degraded 说明。
  if (load.degraded) {
    throw new Error(
      '[videos] 目录数据降级期间无法确认条目不存在，延迟定性 404：' + safeId,
    )
  }

  return null
}

// 判断视频条目是否匹配目标标识（id / seoSlug / bvid / videoId）。
// 无 videoConfig 的条目一律不匹配（含 id 直达）：详情页正文依赖
// videoConfig 渲染播放器与 VideoObject，无配置条目此前可 id 命中后在
// 正文解引用抛错 500，且 metadata 给 index:true，与 videos sitemap /
// ItemList「无 videoConfig 排除」的口径不一致。按不存在处理走 404，
// 三方同口径。
function matchesVideoIdentifier(item: NavigationSubItem, target: string): boolean {
  if (!item) return false
  const vc = item.videoConfig
  if (!vc) return false
  if (item.id === target) return true
  if (vc.seoSlug && vc.seoSlug === target) return true
  if (vc.bvid && vc.bvid.toLowerCase() === target.toLowerCase()) return true
  if (vc.videoId && vc.videoId === target) return true
  return false
}

// 视频时长格式化为 H:MM:SS 或 MM:SS；缺失/非法/负数返回「未知」。
function formatDurationHuman(seconds?: number): string {
  // 无时长数据不编造：缺失/非法/负数显示「未知」，0 是合法的章节起点。
  if (seconds === undefined || seconds === null || Number.isNaN(seconds) || seconds < 0) return '未知'
  if (seconds === 0) return '00:00'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * 发布日期渲染。
 *
 * publishedAt 可能是 ISO 字符串，也可能是时间戳（number）——类型里两者都允许，
 * 但原先这里直接 `.slice(0, 10)`，遇到时间戳会抛「slice 不存在」。
 * 字符串按原样截前 10 位（保持既有渲染口径），数字才按时间戳转。
 */
function formatPublishedAt(value: string | number): string {
  if (typeof value === 'string') return value.slice(0, 10)
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString().slice(0, 10)
}

/**
 * 视频详情页元信息：标题与描述取自视频 SEO 配置或条目本身。
 *
 * 数据来源：loadVideoContext；查无此条给「未找到」兜底且不收录。
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>
}): Promise<Metadata> {
  const { id } = await params
  const ctx = await loadVideoContext(id)
  if (!ctx) {
    return {
      title: '未找到视频课程',
      // 路由标题守卫要求 title 与 description 同源齐备：缺描述会让分享卡片
      // 退回站点级默认文案，与「未找到」的语义对不上。
      description: '该视频课程不存在或已下架，请返回视频列表重新选择。',
      robots: { index: false, follow: false },
    }
  }

  const { item, categoryTitle } = ctx
  const vc = item.videoConfig
  const canonical = `/videos/v/${encodeURIComponent(item.id)}`
  const title = clampMetaTitle(vc?.seoTitle || `${item.title} · ${categoryTitle}精选视频`)
  // 160 上限 + 纯空白兜底统一走 clampMetaDescription（与详情/分类页同口径）：
  // seoDescription/item.description 直用时超长被搜索引擎截半句、纯空白产出空摘要。
  const description = clampMetaDescription(
    vc?.seoDescription?.trim() ? vc.seoDescription : item.description,
    `${item.title}（${categoryTitle}精选视频课程，支持章节跳转与字幕检索）。`,
  )
  const isIndexable = !!vc && vc.indexable !== false && vc.healthStatus !== 'broken' && item.enabled !== false

  return {
    title,
    description,
    keywords: vc?.seoKeywords?.join(', '),
    robots: isIndexable ? { index: true, follow: true } : { index: false, follow: true },
    alternates: { canonical },
    ...(await pageShareMetadata({
      url: canonical,
      title,
      description,
      imageUrl: signIcon(item).mediaProxyIconUrl || item.icon || null,
      imageAlt: item.title,
    })),
  }
}

/**
 * 视频详情服务端页：播放器、章节与 VideoObject 结构化数据。
 *
 * 数据来源：loadVideoContext；查无此条 404。
 */
export default async function VideoSeoDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {

  const { id } = await params
  const ctx = await loadVideoContext(id)
  if (!ctx) notFound()

  const { item, categoryId, categoryTitle, subCategoryTitle, relatedItems } = ctx
  const vc = item.videoConfig!
  const platformMeta = lookupVideoPlatform(vc.type)
  // origin 未配置时不回退假域名：JSON-LD 宁可不输出，也不把 canonical 级
  // 结构化数据指向假域名（与 sitemap route 503 口径一致）。
  const siteUrl = configuredSiteOrigin()
  const rawEmbedUrl = buildVideoEmbedUrlForSeo(vc)
  const embedUrl = safeSrc(rawEmbedUrl)

  const jsonLdPayload = siteUrl
    ? {
        '@context': 'https://schema.org',
        '@graph': [
          generateVideoObjectSchema(item, siteUrl),
          generateVideoBreadcrumbSchema(item, categoryTitle, categoryId, siteUrl),
        ].filter(Boolean),
      }
    : null
  const nonce = await getCspNonce()

  return (
    <main id="main-content" className="min-h-screen bg-slate-950 text-slate-100 py-8 px-4 sm:px-6 lg:px-8">
      {jsonLdPayload ? (
        <script
          type="application/ld+json"
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: jsonLdScript(jsonLdPayload) }}
        />
      ) : null}

      <div className="max-w-5xl mx-auto space-y-8">
        {/* 语义化面包屑导航 */}
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <Link href="/" className="hover:text-amber-400 transition-colors">
            首页
          </Link>
          <span>/</span>
          <Link href="/videos" className="hover:text-amber-400 transition-colors">
            视频教程导航
          </Link>
          <span>/</span>
          <Link
            href={`/videos?c=${encodeURIComponent(categoryId)}`}
            className="hover:text-amber-400 transition-colors"
          >
            {categoryTitle}
          </Link>
          {subCategoryTitle ? (
            <>
              <span>/</span>
              <span className="text-slate-300">{subCategoryTitle}</span>
            </>
          ) : null}
          <span>/</span>
          <span className="text-slate-200 font-medium truncate max-w-xs" aria-current="page">
            {item.title}
          </span>
        </nav>

        {/* 主体视频文章区 */}
        <article className="rounded-2xl border border-slate-800/90 bg-slate-900/70 overflow-hidden shadow-2xl">
          {/* 顶部标题与平台元信息 */}
          <header className="p-6 sm:p-8 border-b border-slate-800/80 space-y-4">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <span
                className="px-2.5 py-0.5 rounded-full font-semibold text-white"
                style={{ backgroundColor: platformMeta.badgeColor }}
              >
                {platformMeta.name}
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300">
                {categoryTitle}
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-slate-800/80 text-slate-400">
                时长 {formatDurationHuman(vc.durationSec)}
              </span>
              {vc.qualityScore ? (
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-950/80 border border-emerald-700/40 text-emerald-300">
                  质量评分 {vc.qualityScore}
                </span>
              ) : null}
              {vc.publishedAt ? (
                <time dateTime={String(vc.publishedAt)} className="text-slate-400">
                  发布于 {formatPublishedAt(vc.publishedAt)}
                </time>
              ) : null}
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white leading-snug">
              {item.title}
            </h1>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1 text-sm text-slate-300">
              <div className="flex items-center gap-3">
                {vc.author && (
                  <span>
                    创作者：<strong className="text-white">{vc.author}</strong>
                  </span>
                )}
                {vc.stats?.views ? (
                  <span className="text-slate-400">
                    · {vc.stats.views.toLocaleString()} 次观看
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <Link
                  href={`/videos/player?id=${encodeURIComponent(item.id)}`}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors"
                >
                  进入沉浸式演播室（高清切源 / 弹幕 / 笔记）
                </Link>
                {item.href ? (
                  <a
                    href={safeHref(item.href)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 hover:border-slate-500 text-slate-200 text-xs transition-colors"
                  >
                    前往 {platformMeta.shortName} 原站观看 ↗
                  </a>
                ) : null}
              </div>
            </div>
          </header>

          {/* 嵌入式视频预览容器（点击后加载门面，见 components/video-embed-facade.tsx） */}
          <div className="aspect-video w-full bg-black relative">
            {embedUrl ? (
              <VideoEmbedFacade
                embedUrl={embedUrl}
                title={item.title}
                poster={signIcon(item).mediaProxyIconUrl || item.icon || null}
                platformName={platformMeta.shortName}
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center space-y-3">
                <p className="text-sm text-slate-300">
                  该平台（{platformMeta.name}）建议在沉浸式演播室或原站打开观看
                </p>
                <Link
                  href={`/videos/player?id=${encodeURIComponent(item.id)}`}
                  className="px-4 py-2 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs"
                >
                  打开高清播放器
                </Link>
              </div>
            )}
          </div>

          {/* 课程内容摘要与 SEO 关键词标签 */}
          <div className="p-6 sm:p-8 space-y-6">
            <section aria-labelledby="video-summary-heading" className="space-y-2.5">
              <h2 id="video-summary-heading" className="text-lg font-semibold text-white">
                课程内容简介
              </h2>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed whitespace-pre-line">
                {item.description || vc.seoDescription || `${item.title} — 收录于「${categoryTitle}」专栏。`}
              </p>
            </section>

            {/* 问 AI · 视频摘要：只给 B 站视频；章节/字幕是模板合成的
                （synthetic=true）时绝不拿来当真实资料喂给摘要——那种大纲
                是示例，不是视频原内容，见 types/navigation.ts 的 synthetic
                说明与 video-metadata-policy.ts。 */}
            {vc.type === 'bilibili' ? (
              <VideoAiSummary
                bvid={vc.bvid}
                title={item.title}
                description={item.description || vc.seoDescription}
                chapters={
                  vc.synthetic
                    ? []
                    : (vc.chapters || []).map((ch) => ({ title: ch.title, startSec: chapterStartSec(ch) }))
                }
                transcript={
                  vc.synthetic
                    ? []
                    : (vc.transcript || []).map((line) => ({ startSec: line.startSec, text: line.text }))
                }
              />
            ) : null}

            {/* 结构化章节时间轴（Google Key Moments 对应 HTML 锚点） */}
            {Array.isArray(vc.chapters) && vc.chapters.length > 0 ? (
              <section aria-labelledby="video-chapters-heading" className="space-y-3 pt-4 border-t border-slate-800/80">
                <h2 id="video-chapters-heading" className="text-lg font-semibold text-white">
                  章节目录与关键时刻 (Key Moments)
                  {vc.synthetic ? (
                    <span className="ml-2 align-middle rounded-full border border-amber-500/40 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                      示例大纲（模板生成，非视频原章节）
                    </span>
                  ) : null}
                </h2>
                <ol className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {vc.chapters.map((ch, idx) => (
                    <li key={`${chapterStartSec(ch)}-${idx}`}>
                      <Link
                        href={`/videos/player?id=${encodeURIComponent(item.id)}&t=${Math.max(0, Math.floor(chapterStartSec(ch)))}`}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-800/50 hover:bg-slate-800 border border-slate-700/50 transition-colors"
                      >
                        <span className="text-sm text-slate-200 font-medium truncate">
                          {idx + 1}. {ch.title}
                        </span>
                        <span className="text-xs font-mono px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 shrink-0">
                          {formatDurationHuman(chapterStartSec(ch))}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}

            {/* 可检索视频字幕与讲稿全文（高价值长尾词索引区） */}
            {Array.isArray(vc.transcript) && vc.transcript.length > 0 ? (
              <section aria-labelledby="video-transcript-heading" className="space-y-3 pt-4 border-t border-slate-800/80">
                <h2 id="video-transcript-heading" className="text-lg font-semibold text-white">
                  视频语音字幕与要点文稿
                  {vc.synthetic ? (
                    <span className="ml-2 align-middle rounded-full border border-amber-500/40 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                      示例文稿（模板生成，非视频原字幕）
                    </span>
                  ) : null}
                </h2>
                <div className="space-y-2 max-h-80 overflow-y-auto pr-2 text-sm text-slate-300">
                  {vc.transcript.map((line, idx) => (
                    <p key={`${line.startSec}-${idx}`} className="flex gap-3 leading-relaxed">
                      <span className="font-mono text-xs text-slate-400 shrink-0 pt-0.5">
                        [{formatDurationHuman(line.startSec)}]
                      </span>
                      <span>{line.text}</span>
                    </p>
                  ))}
                </div>
              </section>
            ) : null}

            {/* SEO 聚合关键词标签 */}
            {Array.isArray(vc.seoKeywords) && vc.seoKeywords.length > 0 ? (
              <section aria-label="课程关键词标签" className="flex flex-wrap gap-2 pt-4 border-t border-slate-800/80">
                {vc.seoKeywords.map((kw) => (
                  <span
                    key={kw}
                    className="px-2.5 py-1 rounded-md bg-slate-800/90 text-slate-300 text-xs"
                  >
                    #{kw}
                  </span>
                ))}
              </section>
            ) : null}
          </div>
        </article>

        {/* 同分类相关视频推荐（加强站内爬虫深度抓取内链） */}
        {relatedItems.length > 0 ? (
          <section aria-labelledby="related-videos-heading" className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="related-videos-heading" className="text-lg font-semibold text-white">
                同分类相关视频推荐（{categoryTitle}）
              </h2>
              <Link
                href={`/videos?c=${encodeURIComponent(categoryId)}`}
                className="text-xs text-amber-400 hover:underline"
              >
                查看全部 {categoryTitle} 视频 →
              </Link>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {relatedItems.map((rel) => {
                // 无 videoConfig.type 不标平台（此前默认 Bilibili 会误标）
                const relPlatform = rel.videoConfig?.type
                  ? lookupVideoPlatform(rel.videoConfig.type)
                  : null
                return (
                  <Link
                    key={rel.id}
                    href={`/videos/v/${encodeURIComponent(rel.id)}`}
                    className="group p-4 rounded-xl border border-slate-800 bg-slate-900/60 hover:border-amber-500/50 transition-all space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="font-medium text-slate-300">{relPlatform?.shortName ?? ''}</span>
                      <span>{formatDurationHuman(rel.videoConfig?.durationSec)}</span>
                    </div>
                    <h3 className="text-sm font-semibold text-slate-100 group-hover:text-amber-300 line-clamp-2">
                      {rel.title}
                    </h3>
                    {rel.description ? (
                      <p className="text-xs text-slate-400 line-clamp-2">{rel.description}</p>
                    ) : null}
                  </Link>
                )
              })}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  )
}
