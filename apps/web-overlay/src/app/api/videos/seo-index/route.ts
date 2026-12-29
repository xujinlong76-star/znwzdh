import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { mutateVideoLibrary, readVideoLibrary } from '@/lib/video-library-store'
import { auditVideoSeoReadiness, enrichVideoItemSeo, submitUrlsToIndexNow } from '@/lib/video-seo'
import { VIDEO_PLATFORM_REGISTRY } from '@/lib/video-multi-platform-harvester'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import type { NavigationSubItem } from '@/types/navigation'
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * GET /api/videos/seo-index
 * 返回全库视频的 SEO 收录就绪度审计报告、多平台分布统计与可索引落地页清单
 */
export async function GET() {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
    }

    const data = await readVideoLibrary()
    const items: NavigationSubItem[] = []
    const platformCounts: Record<string, number> = {}

    for (const cat of data.navigationItems || []) {
      for (const it of cat.items || []) {
        const enriched = enrichVideoItemSeo(it, cat.title)
        items.push(enriched)
        // 无 videoConfig.type 计 unknown，不默认算 B 站（审计数字须真实）
        const p = enriched.videoConfig?.type || 'unknown'
        setOwnRecordValue(platformCounts, p, ((Object.hasOwn(platformCounts, p) ? platformCounts[p] : undefined) || 0) + 1)
      }
      for (const sub of cat.subCategories || []) {
        for (const it of sub.items || []) {
          const enriched = enrichVideoItemSeo(it, `${cat.title} ${sub.title}`)
          items.push(enriched)
          const p = enriched.videoConfig?.type || 'unknown'
          setOwnRecordValue(platformCounts, p, ((Object.hasOwn(platformCounts, p) ? platformCounts[p] : undefined) || 0) + 1)
        }
      }
    }

    const audit = auditVideoSeoReadiness(items)
    const siteOrigin = configuredSiteOrigin() || ''

    return NextResponse.json({
      ok: true,
      audit,
      platformCounts,
      indexNowConfigured: Boolean(process.env.NAVHUB_INDEXNOW_KEY?.trim() || process.env.INDEXNOW_KEY?.trim()),
      supportedPlatforms: Object.values(VIDEO_PLATFORM_REGISTRY),
      sitemapUrl: `${siteOrigin}/videos/sitemap.xml`,
      rssFeedUrl: `${siteOrigin}/videos/feed.xml`,
      sampleLandingUrls: items
        .filter((it) => it.enabled !== false && it.videoConfig?.indexable !== false)
        .slice(0, 12)
        .map((it) => ({
          id: it.id,
          title: it.title,
          platform: it.videoConfig?.type || 'unknown',
          url: `${siteOrigin}/videos/v/${encodeURIComponent(it.id)}`,
          seoSlug: it.videoConfig?.seoSlug,
        })),
    })
  } catch (error) {
    console.error('Failed to audit video seo readiness:', error)
    return NextResponse.json(
      { ok: false, error: 'SEO 审计失败' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/videos/seo-index
 * 批量为全量视频补齐/刷新 SEO 结构化字段（seoSlug、seoTitle、seoDescription、seoKeywords、indexable），
 * 并支持可选的 IndexNow 搜索引擎主动推送。
 *
 * `mode: 'indexnow'`：只做 IndexNow 推送，**不重写视频库**。
 * 此前前端「推送 IndexNow」按钮也走本端点，于是每次推送都会顺带把全库 6000+ 条
 * 重写一遍（lastIndexedAt 全被刷新），而且空 Key 时既没推也没提示——两件事混在
 * 一个动作里，运维完全看不出发生了什么。
 */
export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
    }

    // 空 body/坏 JSON 不得真跑全库 enrich：解析失败或非对象回 400，管理端合法 {} 保持默认。
    const parsed: unknown = await request.json().catch(() => null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ success: false, error: '请求体必须是 JSON 对象' }, { status: 400 })
    }
    const body = parsed as { mode?: unknown; indexNowKey?: string }
    const mode = body?.mode === 'indexnow' ? 'indexnow' : 'enrich'
    const nowIso = new Date().toISOString()
    // lastIndexedAt 在类型里是 number（毫秒时间戳，video-seo.ts 也这么写）。
    // 这里原先塞的是 ISO 字符串，类型对不上——而且两种口径混用会让「何时索引过」
    // 这个值没法直接比较。
    const nowMs = Date.now()

    // 只推送时不碰视频库：跳过整包富化写回
    let enrichedCount = 0
    if (mode === 'enrich') {
      const outcome = await mutateVideoLibrary(
        (data) => {
          let count = 0
          const nextCategories = (data.navigationItems || []).map((cat) => {
            const nextItems = (cat.items || []).map((it) => {
              if (!it.videoConfig) return it
              count++
              const enriched = enrichVideoItemSeo(it, cat.title)
              return {
                ...enriched,
                videoConfig: {
                  ...enriched.videoConfig!,
                  lastIndexedAt: nowMs,
                },
              }
            })

            const nextSubCategories = (cat.subCategories || []).map((sub) => ({
              ...sub,
              items: (sub.items || []).map((it) => {
                if (!it.videoConfig) return it
                count++
                const enriched = enrichVideoItemSeo(it, `${cat.title} ${sub.title}`)
                return {
                  ...enriched,
                  videoConfig: {
                    ...enriched.videoConfig!,
                    lastIndexedAt: nowMs,
                  },
                }
              }),
            }))

            return {
              ...cat,
              items: nextItems,
              subCategories: nextSubCategories,
            }
          })

          return {
            next: {
              ...data,
              navigationItems: nextCategories,
            },
            result: { enrichedCount: count },
            skip: count === 0,
          }
        },
        'SEO batch enrichment: enrich video items with seoSlug, seoTitle, seoDescription, and seoKeywords',
        { token: authCheck.githubToken || undefined }
      )

      if (!outcome.ok) {
        return NextResponse.json(
          { ok: false, error: '视频库写入版本冲突，请稍后重试' },
          { status: 409 }
        )
      }
      enrichedCount = outcome.result.enrichedCount
    }

    // 可选：如果配置了 IndexNow Key，则主动向 Bing / Yandex / IndexNow 推送最新视频落地页
    let indexNowSubmitted = 0
    let indexNowError: string | undefined
    let indexNowTruncated = false
    let indexNowTotal = 0
    const indexNowKey = body?.indexNowKey || process.env.NAVHUB_INDEXNOW_KEY || process.env.INDEXNOW_KEY
    const siteOrigin = configuredSiteOrigin()
    if (!siteOrigin) {
      indexNowError = '站点 origin 未配置，未推送 IndexNow'
    } else {
      try {
        const freshData = await readVideoLibrary()
        // 只推可索引落地页：indexable=false 是运营决定 noindex（详情页 robots 同口径），
        // 主动推 IndexNow 与收录决定相悖；sitemap.xml 本身不是落地页，不进 urlList。
        const urlList: string[] = []
        for (const cat of freshData.navigationItems || []) {
          for (const it of [
            ...(cat.items || []),
            ...(cat.subCategories || []).flatMap((s) => s.items || []),
          ]) {
            if (it.id?.trim() && it.enabled !== false && it.videoConfig?.indexable !== false && it.videoConfig?.healthStatus !== 'broken') {
              urlList.push(`${siteOrigin}/videos/v/${encodeURIComponent(it.id)}`)
            }
          }
        }
        const pingResult = await submitUrlsToIndexNow(urlList, {
          key: indexNowKey,
          siteOrigin,
        })
        indexNowSubmitted = pingResult.submitted
        indexNowError = pingResult.error
        indexNowTruncated = pingResult.truncated === true
        indexNowTotal = pingResult.totalUrls ?? 0
      } catch (err) {
        // 推送失败不影响主流程，但必须可见：此前纯空 catch，「推送失败」与
        // 「没配 Key 所以没推」在响应里长得一模一样
        indexNowError = err instanceof Error ? err.message : 'IndexNow 请求异常'
        console.warn('[seo-index] IndexNow 推送失败:', indexNowError)
      }
    }

    return NextResponse.json({
      ok: true,
      mode,
      enrichedCount,
      indexNowSubmitted,
      indexNowTruncated,
      indexNowTotal,
      // undefined = 正常；有值 = 未配置 Key 或推送异常，调用方据此区分「没推」与「推了失败」
      indexNowError,
      indexedAt: nowIso,
    })
  } catch (error) {
    console.error('Failed to batch enrich video seo:', error)
    return NextResponse.json(
      { ok: false, error: '批量生成 SEO 索引失败' },
      { status: 500 }
    )
  }
}
