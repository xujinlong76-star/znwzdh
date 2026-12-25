import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { ArrowRight, ExternalLink, Lightbulb, PlayCircle, Sparkles, Star } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { SceneFavoriteButton } from '@/components/scenes/scene-actions'
import { SceneShareButton } from '@/components/scenes/scene-share-button'
import { SceneProgressBar, SceneStartBeacon, SceneStepToggle } from '@/components/scenes/scene-progress'
import { SceneFunnelTracker, SceneOutboundTracker } from '@/components/scenes/scene-outbound-tracker'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { costLabel, groupOfScene, groupTitle, levelLabel, stepShortLabel } from '@/components/scenes/scene-groups'
import { sceneGroupStyle } from '@/components/scenes/scene-visual'
import { loadSceneDetail, loadScenes, type HubSceneDetail } from '@/lib/server/scenes'
import { sceneFactBadges } from '@/lib/site-decision'
import { safeDecodeParam } from '@/lib/server/route-params'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { itemListLd } from '@/lib/seo/json-ld'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import { safeHref } from '@/lib/safe-url'
import { sceneMetaDescription, sceneMetaTitle } from '@/lib/seo/scene-meta'
import { siteDetailPath } from '@/lib/seo/site-url'

/**
 * 场景落地页（/scenes/{id}，服务端渲染 + 按需 ISR）。
 *
 * 页面内容就是场景的真东西：编辑好的场景说明、按定义顺序的步骤、每一步
 * 中枢按与 AI 找站同一套检索真实召回的站点（跨步去重）。爬虫与用户看到
 * 的是同一份 HTML；想动手办这件事的人点「用 AI 按这个场景找站」回首页，
 * 场景会自动展开（/?scene={id}#ai-finder）。
 *
 * 404 纪律与分类/合集页一致：只有中枢明确回 404 才 notFound()；
 * 中枢不可达是降级渲染（通用元数据 + 说明壳），不把抖动误伤成 404。
 * revalidate=60 与中枢场景接口的 maxAge 对齐。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

// 场景详情页静态参数：枚举全部场景 id 预渲染。
export async function generateStaticParams() {
  const scenes = await loadScenes(3600)
  // Cache Components 下 generateStaticParams 返回空数组会报错：取到数据时返回 1 个真实参数预渲染，未列路径仍请求时生成；取不到数据时返回哨兵参数（页面对不存在的条目走 notFound，预渲染出一份 404 壳供构建校验）。
  if (!scenes || scenes.length === 0) return [{ id: '__cc-prerender__' }]
  return scenes.map((s) => ({ id: s.id }))
}

// 场景详情页 canonical 路径（id 编码）。
function sceneCanonical(id: string): string {
  return `/scenes/${encodeURIComponent(id)}`
}

/**
 * 场景详情页元信息：标题与描述取自场景本身，失败给通用兜底。
 *
 * 数据来源：loadSceneDetail；用户生成清单不进搜索索引。
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {

  const { id } = await params
  const safeId = safeDecodeParam(id)
  if (!safeId) notFound()
  const probe = await loadSceneDetail(safeId)
  if (probe.status === 'miss') notFound()
  if (probe.status !== 'ok') {
    // 取数失败：通用元数据（标题与索引页区分），不从 URL 段编造场景名/计数
    const canonical = sceneCanonical(safeId)
    const title = '场景包详情'
    const description = '按步骤把一件事办完的网站流程：每一步都给能直接打开的网站。'
    return {
      title,
      robots: { index: false, follow: true },
      description,
      alternates: { canonical },
      // 降级分支同样补分享卡（根布局 openGraph 无 url/title）；不指
      // 动态卡——场景名/计数没取到，默认品牌卡更诚实（同 tags 口径）。
      ...(await pageShareMetadata({ url: canonical, title, description })),
    }
  }
  const scene = probe.data.scene
  const canonical = sceneCanonical(scene.id)
  const title = sceneMetaTitle(scene.title)
  const description = sceneMetaDescription({
    title: scene.title,
    description: scene.description,
    stepCount: scene.steps.length,
    siteCount: scene.siteCount,
    stepLabels: scene.steps.map((s) => s.label),
    topSiteTitles: scene.steps.flatMap((s) => s.sites.map((x) => x.title)).slice(0, 3),
  })
  // ok 态降级/空场景同样不进索引（#844）：degraded 为部分检索失败、
  // steps/siteCount 为 0 为空壳，正文已渲染降级提示，metadata 此前
  // 只看 generated，真实标题的半成品快照会被 ISR 缓存并收录；与
  // failed 降级壳（#869）同口径 noindex,follow，恢复完整后自动消失。
  const degradedOrEmpty =
    Boolean(probe.data.degraded) || scene.steps.length === 0 || scene.siteCount === 0
  return {
    title,
    description,
    alternates: { canonical },
    // 用户生成清单不进搜索索引：内容随原话变化、站点为实时召回，索引价值低且易变
    ...(scene.generated || degradedOrEmpty ? { robots: { index: false, follow: true } } : {}),
    ...(await pageShareMetadata({ url: canonical, title, description, imageUrl: ogImageUrl(canonical) })),
  }
}

/**
 * 场景详情服务端页：按步骤展示配套网站与同类场景。
 *
 * 数据来源：loadSceneDetail（场景详情）+ loadScenes（同类场景）。
 */
export default async function SceneDetailPage({ params }: { params: Promise<{ id: string }> }) {

  const { id } = await params
  const safeId = safeDecodeParam(id)
  if (!safeId) notFound()
  const probe = await loadSceneDetail(safeId)
  if (probe.status === 'miss') notFound()

  const origin = configuredSiteOrigin()
  const ok = probe.status === 'ok'
  const scene: HubSceneDetail | null = ok ? probe.data.scene : null
  const degraded = ok ? probe.data.degraded : null
  const summaries = ok ? await loadScenes(300) : null
  const siblings = (summaries ?? []).filter((s) => s.id !== safeId).slice(0, 8)
  const allSites = scene ? scene.steps.flatMap((s) => s.sites) : []

  return (
    <Container as="main" id="main-content">
      <div className="space-y-5 py-4 sm:space-y-6 sm:py-8">
        <Breadcrumbs
          jsonLd={ok}
          items={[
            { label: '首页', path: '/' },
            { label: '场景包', path: '/scenes' },
            { label: scene?.title ?? '场景详情', path: sceneCanonical(safeId) },
          ]}
        />
        {origin && scene ? (
          <JsonLd
            data={itemListLd(
              origin,
              allSites.map((site) => ({ id: site.siteId, title: site.title })),
              `「${scene.title}」配套网站`,
            )}
          />
        ) : null}

        {scene ? (
          <>
            <SceneStartBeacon sceneId={scene.id} />
            <header className="space-y-3">
              <h1 className="text-2xl font-bold text-foreground sm:text-3xl">{scene.title}：全流程网站与步骤</h1>
              <p className="max-w-3xl text-base leading-relaxed text-muted-foreground">{scene.description}</p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {(() => {
                  const gid = groupOfScene(scene)
                  const style = sceneGroupStyle(gid)
                  return (
                    <span className={`inline-flex min-h-7 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium ${style.tile}`}>
                      <style.Icon className="h-3.5 w-3.5" aria-hidden />
                      {groupTitle(gid)}
                    </span>
                  )
                })()}
                {costLabel(scene.cost) ? (
                  <span className="inline-flex min-h-7 items-center rounded-full border border-border/70 px-2.5 text-[11px]">
                    {costLabel(scene.cost)}
                  </span>
                ) : null}
                {levelLabel(scene.level) ? (
                  <span className="inline-flex min-h-7 items-center rounded-full border border-border/70 px-2.5 text-[11px]">
                    {levelLabel(scene.level)}
                  </span>
                ) : null}
              </div>
              <p className="text-sm text-muted-foreground">
                共 {scene.steps.length} 步 · {scene.siteCount} 个可直接打开的网站
              </p>
              <SceneProgressBar sceneId={scene.id} totalSteps={scene.steps.length} />
              <div className="flex flex-wrap items-center gap-3">
                <SceneFavoriteButton sceneId={scene.id} showLabel className="min-h-10 px-3 text-sm" />
                <SceneShareButton sceneId={scene.id} title={scene.title} />
                {scene.generated ? (
                  <span className="inline-flex min-h-7 items-center gap-1 rounded-full border border-pinned/40 bg-pinned/10 px-2.5 text-[11px] text-foreground">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden />
                    AI 生成·未审核
                  </span>
                ) : null}
                <Link
                  href={`/?scene=${encodeURIComponent(scene.id)}#ai-finder`}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground"
                >
                  <PlayCircle className="h-4 w-4" />
                  用 AI 按这个场景找站
                </Link>
                <span className="text-xs text-muted-foreground">回首页后会自动展开这个场景，也可以直接照下面的步骤自己打开网站。</span>
              </div>
            </header>

            {degraded ? (
              <p className="rounded-xl border border-scene-life/40 bg-scene-life/10 px-4 py-3 text-sm text-foreground">
                站内检索刚刚出了点问题，下面列出的站点可能不全；过一会儿刷新本页，或回首页用 AI 找站再试一次。
              </p>
            ) : null}

            {scene.steps.length >= 2 ? (
              <nav
                aria-label="步骤直达"
                data-testid="scene-step-quickjump"
                className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3"
              >
                <span className="shrink-0 text-xs font-medium text-muted-foreground">一步直达：</span>
                {scene.steps.map((step, idx) => (
                  <a
                    key={`jump-${step.label}`}
                    href={`#step-${idx + 1}`}
                    className="inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                  >
                    <span className="font-mono text-[11px] text-primary">{idx + 1}</span>
                    <span>{stepShortLabel(step.label)}</span>
                    {step.fallback ? (
                      <span className="text-[10px] text-muted-foreground">相关推荐</span>
                    ) : null}
                  </a>
                ))}
              </nav>
            ) : null}

            <div className="space-y-6">
              {scene.steps.map((step, stepIndex) => (
                <section
                  key={step.label}
                  id={`step-${stepIndex + 1}`}
                  aria-label={step.label}
                  className="scroll-mt-20 space-y-3"
                >
                  <h2 className="flex flex-wrap items-center justify-between gap-2 text-lg font-semibold text-foreground">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      {step.label}
                      {step.fallback ? (
                        <span className="rounded-full border border-scene-life/40 bg-scene-life/10 px-2 py-0.5 text-xs font-medium text-foreground">
                          相关推荐
                        </span>
                      ) : null}
                      {!step.fallback && step.recommendedSiteId && step.sites.length > 1 ? (
                        <span className="text-xs font-normal text-muted-foreground">不想挑的话，点编辑推荐的那个</span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 flex-wrap items-center gap-2">
                      {step.sites.length > 0 ? (
                        <span className="text-xs font-normal text-muted-foreground">{step.sites.length} 个网站</span>
                      ) : null}
                      <SceneShareButton
                        sceneId={scene.id}
                        title={`${scene.title} · ${stepShortLabel(step.label)}`}
                        stepAnchor={`step-${stepIndex + 1}`}
                        label="分享此步"
                        className="min-h-11 sm:min-h-9 px-2.5 text-xs"
                      />
                      <SceneStepToggle sceneId={scene.id} stepIndex={stepIndex} />
                    </span>
                  </h2>
                  {step.fallback ? (
                    <p className="text-sm text-muted-foreground">
                      这一步暂无对口工具，下面是按关键词找到的相关网站，仅供参考。
                    </p>
                  ) : null}
                  {step.tip ? (
                    <p className="flex items-start gap-2 rounded-xl border border-scene-office/30 bg-scene-office/5 px-3 py-2 text-sm leading-relaxed text-muted-foreground">
                      <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-scene-office-foreground" aria-hidden />
                      <span>{step.tip}</span>
                    </p>
                  ) : null}
                  {/* 宽屏三列用任意值变体 min-[1536px]：Tailwind 4.1.12 里数字开头的
                      断点前缀恒不生成候选（死类），tw-variant-guard 全仓禁写。 */}
                  <div className="grid gap-3 sm:grid-cols-2 min-[1536px]:grid-cols-3">
                    {step.sites.map((site) => (
                      <article
                        key={site.siteId}
                        className={
                          step.fallback
                            ? 'flex flex-col rounded-2xl border border-dashed border-border bg-card p-4'
                            : 'flex flex-col rounded-2xl border border-border bg-card p-4'
                        }
                      >
                        {site.siteId === step.recommendedSiteId ? (
                          <span className="mb-1.5 inline-flex w-fit items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-foreground">
                            <Star className="h-3 w-3" aria-hidden />
                            首选推荐
                          </span>
                        ) : null}
                        <SceneFunnelTracker kind="scene_tool_select" sceneId={scene.id} stepIndex={stepIndex} siteId={site.siteId}>
                        <Link
                          href={siteDetailPath({ id: site.siteId, slug: site.slug })}
                          className="text-base font-semibold text-foreground underline-offset-4 hover:underline"
                        >
                          {site.title}
                        </Link>
                        </SceneFunnelTracker>
                        {/* 卡片只渲染 reason 其一：reason 已含简介（有本步用途时为「用途——简介」），
                            不再另渲 description，否则同一段简介在卡片里出现两次。 */}
                        <p className="mt-1 flex-1 text-sm leading-relaxed text-muted-foreground">{site.reason}</p>
                        {/* 核验徽章（战略轮次12实验）：免费/起价、商用、核验日期前置到点击前；
                            无核验记录不渲染，过期字段不上卡（见 sceneFactBadges 纪律）。 */}
                        {sceneFactBadges(site.toolFacts).length > 0 ? (
                          <span className="mt-2 flex flex-wrap gap-1.5">
                            {sceneFactBadges(site.toolFacts).map((badge) => (
                              <span
                                key={badge}
                                className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
                              >
                                {badge}
                              </span>
                            ))}
                          </span>
                        ) : null}
                        <SceneOutboundTracker sceneId={scene.id} stepIndex={stepIndex} siteId={site.siteId}>
                        <SiteOutboundLink
                          siteId={site.siteId}
                          href={safeHref(site.url)}
                          title={site.title}
                          className="mt-3 inline-flex min-h-10 w-fit items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-medium text-foreground"
                        >
                          打开网站
                          <ExternalLink className="h-4 w-4" />
                        </SiteOutboundLink>
                        </SceneOutboundTracker>
                      </article>
                    ))}
                  </div>
                </section>
              ))}
            </div>

            {siblings.length > 0 ? (
              <section aria-label="其他场景" className="space-y-3 border-t border-border pt-5">
                <h2 className="text-lg font-semibold text-foreground">其他场景</h2>
                <div className="flex flex-wrap gap-2">
                  {siblings.map((s) => (
                    <Link
                      key={s.id}
                      href={`/scenes/${s.id}`}
                      className="inline-flex min-h-10 items-center gap-1 rounded-full border border-border bg-card px-3.5 text-sm text-foreground transition-colors hover:border-primary/50"
                    >
                      {s.title}
                      <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                    </Link>
                  ))}
                  <Link
                    href="/scenes"
                    className="inline-flex min-h-10 items-center rounded-full border border-primary/40 bg-primary/5 px-3.5 text-sm font-medium text-foreground"
                  >
                    全部场景包
                  </Link>
                </div>
              </section>
            ) : null}
          </>
        ) : (
          <div className="rounded-2xl border border-border bg-card p-5">
            <h1 className="text-xl font-semibold text-foreground">这个场景暂时加载不出来</h1>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              站内数据服务暂时不可用，场景内容没能取到。可以先去场景包总览看看，或回首页用一句话找网站。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link
                href="/scenes"
                className="inline-flex min-h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground"
              >
                看全部场景包
              </Link>
              <Link
                href="/"
                className="inline-flex min-h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground"
              >
                回首页找站
              </Link>
            </div>
          </div>
        )}
        {/* SSR 枢纽内链：场景页此前只有同级场景出口，爬虫与落地用户无法流向
            平替/分类/目录/图谱承接页（#844；锚文本对齐 #883/#884）。置于
            scene 条件之外，正常渲染与降级壳共用同一份 nav。 */}
        <nav aria-label="选型入口" className="border-t border-border/60 pt-5">
          <h2 className="text-lg font-semibold text-foreground">从场景继续选型</h2>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <li>{scene ? (<SceneFunnelTracker kind="scene_compare_view" sceneId={scene.id} code="similar"><Link href="/similar" className="text-primary underline-offset-4 hover:underline">按工具找平替与替代方案</Link></SceneFunnelTracker>) : (<Link href="/similar" className="text-primary underline-offset-4 hover:underline">按工具找平替与替代方案</Link>)}</li>
            <li><Link href="/category" className="text-primary underline-offset-4 hover:underline">按分类浏览 AI 工具</Link></li>
            <li><Link href="/sites" className="text-primary underline-offset-4 hover:underline">浏览全部收录工具</Link></li>
            <li>{scene ? (<SceneFunnelTracker kind="scene_compare_view" sceneId={scene.id} code="graph"><Link href="/graph" className="text-primary underline-offset-4 hover:underline">平替图谱：看同类工具的替代关系</Link></SceneFunnelTracker>) : (<Link href="/graph" className="text-primary underline-offset-4 hover:underline">平替图谱：看同类工具的替代关系</Link>)}</li>
          </ul>
        </nav>
      </div>
      <Footer />
    </Container>
  )
}
