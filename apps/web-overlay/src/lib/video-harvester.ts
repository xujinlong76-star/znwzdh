import { getFileContent, commitFile, readStorageFresh, getStorageVersionStrict } from '@/lib/github'
import { appendReplacementHistory, markReplacementRolledBack, readReplacementHistory } from './video-library-store'
import {
  isVideoShrinkBlock,
  isVersionConflict as isWriteVersionConflict,
} from './video-write-guard'
import { videoExternalKey } from '@/lib/video-identity'
import {
  harvestGuardRejectReason,
  isHarvestEligibleForItem,
  checkHarvestEligibility,
} from './video-harvest-guard'
import { recordHarvestRun } from '@/lib/video-harvest-metrics'
import { stripHtmlTags } from './html-text'
import { BILI_HEADERS, getWbiMixinKey, signWbiQuery } from '@/lib/bilibili-wbi'
import { safeFetch } from '@/lib/ssrf-guard'
import type {
  NavigationData,
  NavigationSubItem,
  VideoConfig,
  VideoHarvestPolicy,
  VideoPlatformType,
  VideoReplacementRecord,
  VideoStats,
} from '@/types/navigation'

import { calculateQualityScore, calculateFreshnessScore, parseDurationToSeconds } from './video-scoring'
import { parseBilibiliWithXingzhige } from './video-bilibili-hd-parser'
import { enrichVideoItemSeo } from './video-seo'
import {
  routeVideoToSubcategory,
  isFuzzyDuplicateVideo,
  extractTechBadgesAndDifficulty,
  normalizeVideoCoverUrl,
} from './video-subcategory-router'
import {
  attachResolvedSeoMetadata,
  harvestMultiPlatformVideosForKeyword,
  resolveMultiPlatformVideoUrl,
} from './video-multi-platform-harvester'
// 保持既有 import 路径可用（众多组件按 '@/lib/video-harvester' 取这两个函数）
export { calculateQualityScore, calculateFreshnessScore, parseDurationToSeconds } from './video-scoring'
export {
  VIDEO_PLATFORM_REGISTRY,
  detectVideoPlatform,
  extractOpenGraphAndJsonLdFromHtml,
  resolveMultiPlatformVideoUrl,
} from './video-multi-platform-harvester'

const VIDEOS_FILE_PATH = 'src/navsphere/content/videos.json'

/**
 * 外部接口的发布时间（Unix 秒）转 ISO。pubdate/ctime 来自 B 站等外部 API，
 * 类型漂移或脏数据（非数字、NaN、超大值）时裸 `new Date(x*1000).toISOString()`
 * 抛 RangeError：采集循环里一条坏数据会中断整批。无效一律返回 undefined，
 * 调用方不写 publishedAt（不用 now 冒充，见下方采集处注释）。
 */
export function pubdateSecondsToIso(value: unknown): string | undefined {
  const sec = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(sec) || sec <= 0) return undefined
  const date = new Date(sec * 1000)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

interface ResolvedVideoInfo {
  title: string
  href: string
  description?: string
  icon?: string
  videoConfig: VideoConfig
}

/**
 * 智能解析单一视频 URL（支持 Bilibili 与 YouTube）
 */
export async function resolveVideoUrl(rawUrl: string): Promise<ResolvedVideoInfo> {
  const url = rawUrl.trim()
  if (!url) {
    throw new Error('视频链接不能为空')
  }

  // 1. 尝试匹配 Bilibili
  const bvidMatch = url.match(/BV[a-zA-Z0-9]{10}/i)
  const avidMatch = url.match(/\/av(\d+)/i)

  if (bvidMatch || avidMatch) {
    const bvid = bvidMatch ? bvidMatch[0] : undefined
    const aid = avidMatch ? avidMatch[1] : undefined
    const queryParam = bvid ? `bvid=${bvid}` : `aid=${aid}`

    try {
      // 2026-12-05 R71：固定 host 也改走 safeFetch（allowedHosts 钉死 +
      // maxRedirects: 0），堵住“api.bilibili.com 返回 302 到内网就跟随”的残余面。
      const result = await safeFetch(`https://api.bilibili.com/x/web-interface/view?${queryParam}`, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Referer': 'https://www.bilibili.com'
        },
        allowedHosts: ['api.bilibili.com'],
        maxRedirects: 0,
        timeoutMs: 8000,
      })

      if (result.ok) {
        const json = JSON.parse(new TextDecoder('utf-8').decode(result.body))
        if (json.code === 0 && json.data) {
          const d = json.data
          const stats: VideoStats = {
            views: d.stat?.view || 0,
            likes: d.stat?.like || 0,
            coins: d.stat?.coin || 0,
            favorites: d.stat?.favorite || 0,
            danmaku: d.stat?.danmaku || 0
          }

          const durationSec = d.duration || 0
          const pubDate = pubdateSecondsToIso(d.pubdate)
          const qualityScore = calculateQualityScore(stats, durationSec, d.pubdate)
          const freshnessScore = calculateFreshnessScore(pubDate, qualityScore, 90)

          // 规范化封面地址，确保使用 https 并去除可能的 http 前缀
          let coverUrl = d.pic || ''
          if (coverUrl.startsWith('http://')) {
            coverUrl = coverUrl.replace('http://', 'https://')
          } else if (coverUrl.startsWith('//')) {
            coverUrl = `https:${coverUrl}`
          }

          const resolvedBvid = d.bvid || bvid
          const resolvedAid = d.aid ? String(d.aid) : aid
          const resolvedCid = d.cid ? String(d.cid) : undefined

          return attachResolvedSeoMetadata({
            title: d.title || '哔哩哔哩视频',
            href: `https://www.bilibili.com/video/${resolvedBvid}`,
            description: d.desc || '',
            icon: coverUrl,
            videoConfig: {
              type: 'bilibili',
              bvid: resolvedBvid,
              aid: resolvedAid,
              cid: resolvedCid,
              p: 1,
              author: d.owner?.name || '',
              authorUrl: d.owner?.mid ? `https://space.bilibili.com/${d.owner.mid}` : undefined,
              durationSec,
              publishedAt: pubDate,
              harvestedAt: Date.now(),
              lastVerifiedAt: Date.now(),
              qualityScore,
              freshnessScore,
              sourceType: 'manual',
              pinned: true,
              healthStatus: 'healthy',
              stats
            }
          })
        }
      }
    } catch (err) {
      console.warn('[video-harvester] Bilibili API fetch failed, trying Xingzhige b_parse fallback:', err)
    }

    // 1.5 星之阁 b_parse 深度解析兜底（当官方 view 接口被风控或超时时仍可拉取完整标题、封面、UP 主与统计数据）
    try {
      const xz = await parseBilibiliWithXingzhige({ url, bvid, aid })
      if (xz.ok && xz.title) {
        const stats: VideoStats = {
          views: xz.stat?.view || 0,
          likes: xz.stat?.like || 0,
          coins: xz.stat?.coin || 0,
          favorites: xz.stat?.favorite || 0,
          danmaku: xz.stat?.danmaku || 0,
        }
        const pubDate = pubdateSecondsToIso(xz.stat?.ctime)
        // 星之阁解析不返回时长：传 undefined 得 0 分时长项，不按 300 秒猜。
        const qualityScore = calculateQualityScore(stats, undefined, xz.stat?.ctime)
        const freshnessScore = calculateFreshnessScore(pubDate, qualityScore, 90, xz.title)
        const resolvedBvid = xz.bvid || bvid

        return attachResolvedSeoMetadata({
          title: xz.title,
          href: resolvedBvid ? `https://www.bilibili.com/video/${resolvedBvid}` : xz.canonicalUrl,
          description: xz.desc || '',
          icon: xz.coverUrl,
          videoConfig: {
            type: 'bilibili',
            bvid: resolvedBvid,
            aid: xz.aid || aid,
            cid: xz.cid,
            p: xz.p || 1,
            author: xz.owner?.name || '',
            authorUrl: xz.owner?.mid ? `https://space.bilibili.com/${xz.owner.mid}` : undefined,
            publishedAt: pubDate,
            harvestedAt: Date.now(),
            lastVerifiedAt: Date.now(),
            qualityScore,
            freshnessScore,
            sourceType: 'manual',
            pinned: true,
            healthStatus: 'healthy',
            stats,
          },
        })
      }
    } catch (xzErr) {
      console.warn('[video-harvester] Xingzhige b_parse fallback also failed:', xzErr)
    }

    // 官方 view 接口与星之阁兜底都失败：直接拒绝，不返回无 stats、无分数的占位条目。
    // 占位条目带 pinned: true 会绕过入库守卫（置顶豁免），把脏数据写进库；调用方
    // （/api/videos/resolve）已有 try/catch，会如实返回 500「解析视频信息失败」。
    throw new Error('视频解析失败：B 站官方接口与星之阁兜底均不可用')
  }

  // 2. 多平台通用智能解析（支持 YouTube、抖音、快手、西瓜、小红书、腾讯、优酷、Vimeo、TED、Dailymotion、PeerTube、自定义源）
  return resolveMultiPlatformVideoUrl(url)
}


/**
 * 调用公开视频搜索通道（按主题关键词检索高质量稿件）。
 *
 * 相对历史实现修了三处：
 *   1. **串行 → 有界并发**：原来 `for (const kw of keywords)` 逐个 await，每词 6s 超时，
 *      5 个关键词最坏 30s+，叠加分类循环必然撞上函数超时；现在并发 3 + 25s 总预算。
 *   2. **超额采集**：原来的 `if (results.length >= limitPerKeyword * keywords.length) break`
 *      只跳出内层循环，外层继续，实际条数会超过上限。改为每关键词独立计数。
 *   3. **失败不可见**：原来 `catch { console.warn }` 后返回空数组，任务仍报成功；
 *      现在把失败原因写进 `failures`，报告能区分「没采到」与「接口被风控」。
 *
 * 注：B 站 `wbi/search/type` 需要 `w_rid`/`wts` 签名，缺失时接口返回 -352/-412。
 * 这类响应现在会被记为失败原因，而不是伪装成「没有结果」。
 */
export const DEFAULT_HARVEST_PLATFORMS: VideoPlatformType[] = [
  'bilibili',
  'youtube',
  'dailymotion',
  'ted',
]

/**
 * 按关键词采集视频：多平台并行（B 站须带 wbi 签名），按最短时长与每词上限过滤，全局去重。
 * @param keywords 采集关键词列表
 * @param options 平台、最短时长、每词上限、总时间预算（默认 25 秒）、并发数与失败出参
 * @returns 采集到的视频条目（去重后）
 */
export async function harvestVideosForTopic(
  keywords: string[],
  options: {
    platforms?: VideoPlatformType[]
    minDurationSec?: number
    limitPerKeyword?: number
    /** 本次采集的总时间预算（毫秒） */
    totalBudgetMs?: number
    /** 同时在飞的请求数上限 */
    concurrency?: number
    /** 出参：失败/跳过的关键词及原因 */
    failures?: Array<{ keyword: string; reason: string }>
  } = {}
): Promise<NavigationSubItem[]> {
  const {
    platforms = DEFAULT_HARVEST_PLATFORMS,
    minDurationSec = 180,
    limitPerKeyword = 3,
    totalBudgetMs = 25_000,
    concurrency = 3,
    failures,
  } = options

  const results: NavigationSubItem[] = []
  const seenIds = new Set<string>()
  const pending = keywords.map(k => k.trim()).filter(Boolean)
  const deadline = Date.now() + totalBudgetMs

  /**
   * wbi 签名密钥只取一次（并发关键词共用；`getWbiMixinKey` 内部有缓存 + 并发去重）。
   *
   * 拿不到时不要静默降级 —— 无签名请求会被风控挡下并返回空结果，那看起来和
   * 「没有好稿件」一模一样。这里显式记一条 degraded。
   */
  let mixinKey = platforms.includes('bilibili') ? await getWbiMixinKey() : null
  // -352/-412 多为密钥轮换后缓存过期：强制刷新一次并重试（单飞，防并发关键词
  // 同时打 nav 接口）。刷新成功后后续关键词共用新钥。
  let keyRefresh: Promise<string | null> | null = null
  const refreshMixinKey = (): Promise<string | null> => {
    if (!keyRefresh) {
      keyRefresh = getWbiMixinKey({ forceRefresh: true }).then((k) => {
        if (k) mixinKey = k
        return k
      })
    }
    return keyRefresh
  }
  if (platforms.includes('bilibili') && !mixinKey) {
    failures?.push({
      keyword: '(全局)',
      reason: '未能取得 B 站 wbi 签名密钥（/x/web-interface/nav 不可达或结构变化），本次跳过 B 站搜索，不发无签名请求',
    })
  }



  const harvestOne = async (kw: string): Promise<void> => {
    if (Date.now() > deadline) {
      failures?.push({ keyword: kw, reason: '超出本次采集时间预算，未执行' })
      return
    }

    // B 站（主源）与多平台扩展通道并行跑（第 36 轮采集修复）：旧实现先
    // await 多平台再跑 B 站，Dailymotion/YouTube 的逐平台超时（6s×多通道）
    // 会烧光 25s 类目预算，B 站还没开始就被 deadline 挡下——实测单类目
    // 8 词有 2 词「超出预算未执行」、其余全被非 B 站超时占满。多平台侧
    // 与剩余预算赛跑：到点放弃本词多平台结果（记 degraded），不拖 B 站。
    const nonBiliPlatforms = platforms.filter((p) => p !== 'bilibili')
    const multiTask: Promise<void> = (async () => {
      if (nonBiliPlatforms.length === 0) return
      const remaining = deadline - Date.now()
      if (remaining <= 0) return
      const multiItems = await Promise.race([
        harvestMultiPlatformVideosForKeyword(kw, {
          platforms: nonBiliPlatforms,
          minDurationSec,
          limitPerKeyword,
          failures,
        }),
        new Promise<NavigationSubItem[]>((resolve) =>
          setTimeout(() => resolve([]), remaining),
        ),
      ])
      if (multiItems.length === 0 && Date.now() >= deadline) {
        failures?.push({ keyword: kw, reason: '多平台通道超出剩余时间预算，本词仅保留 B 站结果' })
      }
      for (const mItem of multiItems) {
        // 去重键带平台前缀，与全库去重同口径：裸 externalId 会让跨平台同名 ID 误杀
        const extId = videoExternalKey(mItem.videoConfig) ?? `id:${mItem.id}`
        if (!seenIds.has(extId)) {
          seenIds.add(extId)
          results.push(mItem)
        }
      }
    })()

    const biliTask = (async (): Promise<void> => {
    // 拿不到 mixinKey 时不发无签名请求：无签名请求必被风控挡（-352/-412），
    // 发了也拿不到结果，只会浪费预算并把「接口挂了」伪装成「没有好稿件」。
    if (!platforms.includes('bilibili') || !mixinKey) return

    try {
      // 请求 B 站综合排序搜索接口（必须带 wbi 签名，否则风控返回 -352/-412 或空结果）。
      // 能走到这里 mixinKey 一定存在（上面已短路）；无签名分支已删除，不许再悄悄降级。
      const baseParams = {
        search_type: 'video',
        keyword: kw,
        order: 'totalrank',
        duration: 0,
      }
      const searchOnce = async (key: string) => {
        const query = signWbiQuery(baseParams, key, Math.floor(Date.now() / 1000)).query
        const searchUrl = `https://api.bilibili.com/x/web-interface/wbi/search/type?${query}`
        // 2026-12-05 R71：同上，固定 host 走 safeFetch（maxRedirects: 0）。
        const result = await safeFetch(searchUrl, {
          method: 'GET',
          headers: { ...BILI_HEADERS },
          allowedHosts: ['api.bilibili.com'],
          maxRedirects: 0,
          timeoutMs: 6000,
        })
        if (!result.ok) return { httpStatus: result.status as number, json: null as null }
        return { httpStatus: 0, json: JSON.parse(new TextDecoder('utf-8').decode(result.body)) }
      }

      let { httpStatus, json } = await searchOnce(mixinKey)
      // -352/-412 多为 wbi 密钥已轮换而缓存未过期：强制刷新换钥重试一次，
      // 不让整轮采集因一把过期钥匙全部失败（第 36 轮采集修复）。
      if (json && (json.code === -352 || json.code === -412)) {
        const refreshed = await refreshMixinKey()
        if (refreshed) {
          ;({ httpStatus, json } = await searchOnce(refreshed))
        }
      }

      if (httpStatus !== 0 || !json) {
        failures?.push({ keyword: kw, reason: `B 站搜索返回 HTTP ${httpStatus}` })
        return
      }

      // code !== 0 是风控/签名问题，不是「没有结果」
      if (json?.code !== 0) {
        failures?.push({
          keyword: kw,
          reason: `B 站接口 code=${json?.code}${json?.message ? ' ' + json.message : ''}（多为 wbi 签名缺失或被风控）`
        })
        return
      }

      const items = json?.data?.result || []
      let taken = 0

      for (const item of items) {
        if (taken >= limitPerKeyword) break

        const bvid = item.bvid
        if (!bvid || seenIds.has(`bilibili:${bvid}`)) continue

        // 过滤时长
        const durationSec = parseDurationToSeconds(item.duration)
        if (minDurationSec && durationSec > 0 && durationSec < minDurationSec) continue

        // 过滤标题 html 标签（单遍状态机脱标签：单次正则一次删除后嵌套残片会拼成新标签，见 html-text.ts）
        const cleanTitle = stripHtmlTags(item.title || '').trim()
        const cleanDesc = stripHtmlTags(item.description || '').trim()

        const stats: VideoStats = {
          views: item.play || 0,
          likes: item.like || 0,
          danmaku: item.video_review || 0,
          favorites: item.favorites || 0
        }

        // 入库严标准守卫：只认平台返回的真实播放/点赞/弹幕，不达标直接拒收。
        // 此前这里拿 qualityScore 比 minQualityScore（60 分）放行——而
        // qualityScore 不可信（库里 4134 条正好都是 65 分），等于没有门槛。
        const guardVerdict = checkHarvestEligibility({ stats })
        if (!guardVerdict.eligible) {
          failures?.push({
            keyword: kw,
            reason: `「${cleanTitle}」${harvestGuardRejectReason(guardVerdict)}`,
          })
          continue
        }

        const qualityScore = calculateQualityScore(stats, durationSec, item.pubdate)

        // 没有 pubdate 就**不写** publishedAt：原来兜底成 now 会把老视频标成今天发布
        const pubDate = pubdateSecondsToIso(item.pubdate)
        const freshnessScore = calculateFreshnessScore(pubDate, qualityScore, 90, cleanTitle)

        let cover = item.pic || ''
        if (cover.startsWith('//')) cover = `https:${cover}`
        if (cover.startsWith('http://')) cover = cover.replace('http://', 'https://')

        seenIds.add(`bilibili:${bvid}`)
        taken++
        results.push(
          enrichVideoItemSeo({
            id: `harvest_${bvid}_${Date.now()}`,
            title: cleanTitle,
            href: `https://www.bilibili.com/video/${bvid}`,
            description: cleanDesc,
            icon: cover,
            enabled: true,
            videoConfig: {
              type: 'bilibili',
              bvid,
              aid: item.aid ? String(item.aid) : undefined,
              author: item.author || '',
              durationSec,
              ...(pubDate ? { publishedAt: pubDate } : {}),
              harvestedAt: Date.now(),
              lastVerifiedAt: Date.now(),
              qualityScore,
              freshnessScore,
              sourceType: 'auto_trend',
              trendKeyword: kw,
              pinned: false,
              healthStatus: 'healthy',
              stats
            }
          })
        )
      }

      if (taken === 0) {
        failures?.push({ keyword: kw, reason: '接口有响应，但没有满足时长/严标准（真实播放/点赞/弹幕）的稿件' })
      }
    } catch (err) {
      failures?.push({
        keyword: kw,
        reason: err instanceof Error ? err.message : '请求异常'
      })
    }
    })()

    await Promise.all([biliTask, multiTask])
  }

  // js 单线程事件循环下，`pending.shift()` 与 `seenIds` 的检查-写入之间没有 await，
  // 因此不需要额外加锁。
  const workerCount = Math.max(1, Math.min(concurrency, pending.length))
  const workers = Array.from({ length: workerCount }, async () => {
    while (pending.length > 0) {
      const kw = pending.shift()
      if (!kw) break
      await harvestOne(kw)
    }
  })
  await Promise.all(workers)

  return results
}


export interface VideoHarvestReport {
  timestamp: number
  /** 本次是否为试运行（未写库）。通知/简报要如实标注，不能一律说「已应用」。 */
  dryRun: boolean
  totalCheckedCategories: number
  totalHarvestedCount: number
  totalAddedCount: number
  totalReplacedCount: number
  additions: Array<{ categoryTitle: string; subCategoryTitle?: string; item: NavigationSubItem }>
  replacements: VideoReplacementRecord[]
  /**
   * 本次采集失败/跳过的关键词。
   *
   * 为什么需要：历史实现把「接口被风控」和「真的没有好稿件」都吞成空数组，
   * 报告只显示「+0」，运营无法判断是内容饱和还是采集坏了。
   */
  degradedKeywords: Array<{ keyword: string; reason: string }>
  categorySummaries: Array<{
    categoryId: string
    categoryTitle: string
    policyEnabled: boolean
    currentCount: number
    maxCapacity: number
    averageFreshness: number | null
    addedCount: number
    replacedCount: number
  }>
}

/**
 * 核心：执行自动化热点采集与过时内容平滑轮换
 */
export interface HarvestRunOptions {
  dryRun?: boolean
  categoryId?: string
  forceKeywords?: string[]
  accessToken?: string
  platforms?: VideoPlatformType[]
  limitPerKeyword?: number
}

/** 冲突重试上限：每次重试都会重新读库、重新计算，代价是又一轮搜索请求。 */
const HARVEST_CONFLICT_RETRIES = 3
/** 降级原因清单上限：随候选量无界增长会膨胀任务快照与响应。 */
const DEGRADED_KEYWORDS_LIMIT = 200

/**
 * 替换判定（纯函数，2026-12-12 浏览器实测修复）：
 * - 必须正收益：候选分 > 被换分。旧口径「被换 <45 就换」允许候选 5 分
 *   换掉 21 分（负收益 -16），越换越差。
 * - 防抖：被换 >=45 时仍须候选显著超越（+12）。
 * - 防循环：候选若是近期刚被换出的条目（A→B 后 B 又把 A 换回来），
 *   不换——历史里 A→B、B→A 循环互换就是这么来的。
 */
export function shouldReplaceForHarvest(
  candidateScore: number,
  worstScore: number,
  candidateKey: string | null,
  recentlyReplacedOutKeys: ReadonlySet<string>,
): boolean {
  if (candidateKey && recentlyReplacedOutKeys.has(candidateKey)) return false
  if (candidateScore <= worstScore) return false
  if (worstScore < 45) return true
  return candidateScore >= worstScore + 12
}

/** 近期被换出条目的 key 集合（防循环窗口：最近 200 条替换记录）。 */
export function recentlyReplacedOutKeys(
  history: ReadonlyArray<{ oldItem?: { videoConfig?: unknown } }>,
): Set<string> {
  const keys = new Set<string>()
  for (const rec of history.slice(0, 200)) {
    const key = videoExternalKey(rec.oldItem?.videoConfig as never)
    if (key) keys.add(key)
  }
  return keys
}

/**
 * 替换审计最多保留多少条。
 *
 * 为什么必须有上限：每条记录内嵌完整的 `oldItem` / `newItem`（含章节树与逐句字幕），
 * 单条实测 6–10KB。整包文档参与**每一次读取**，留几千条会让视频库变成数 MB 的 JSON。
 * 100 条约数百 KB，按每天数次轮换算可覆盖一两个月。
 *
 * 为什么丢弃时必须告警：原实现是裸的 `slice(0, 100)`，**超出的记录静默消失** ——
 * 运营想回滚两周前的替换时才发现记录没了，而日志里没有任何痕迹。
 *
 * 完整的替换历史在关系库的 `video_replacements` 表里（C6，`dual` / `db` 模式会同步），
 * 所以「永久丢失」只在纯 `json` 模式下成立。
 */
const REPLACEMENT_HISTORY_LIMIT = 100

// 截断替换历史到上限：超限丢最旧的并告警（完整历史在 video_replacements 表）
function capReplacementHistory(records: VideoReplacementRecord[]): VideoReplacementRecord[] {
  if (records.length <= REPLACEMENT_HISTORY_LIMIT) return records
  const dropped = records.length - REPLACEMENT_HISTORY_LIMIT
  console.warn(
    `[video-harvester] 替换历史超过 ${REPLACEMENT_HISTORY_LIMIT} 条，丢弃最旧的 ${dropped} 条` +
      `（完整历史见 video_replacements 表；纯 json 模式下这部分不可恢复）`,
  )
  return records.slice(0, REPLACEMENT_HISTORY_LIMIT)
}

/**
 * 缩水保护拦截（中枢 409）：内容本身需要人工确认，不是「有人比我快」。
 *
 * 此前本文件的局部 `isVersionConflict` 只认 `status === 409`，缩水拦截会被
 * 当成普通版本冲突重放三次（每次都重新发起全部网络搜索），最后还把错误吞进
 * 「降级为临时应用模式」——改动既没落盘，报告却显示成功。引入 video-write-guard
 * 的判据后：缩水 409 不重试、不降级，立即以结构化错误抛出，路由层转 409 语义。
 */
export class VideoShrinkBlockedError extends Error {
  // 视频缩水拦截错误的构造：错误名固定为 VideoShrinkBlockedError
  constructor(message: string) {
    super(message)
    this.name = 'VideoShrinkBlockedError'
  }
}

// 判断写入错误是否为版本冲突（先排除缩水拦截，再用统一判据）
function isVersionConflict(err: unknown): boolean {
  // 复用统一判据：覆盖 StorageError.status 与各适配器的文案形态，且先排除缩水拦截
  return isWriteVersionConflict(err)
}

/**
 * 执行采集与轮换；遇版本冲突时**整体重放**（重读 → 重算 → 重写）。
 *
 * 为什么必须整体重放而不是「重试写入」：写的是整包快照，重试同一个快照只会
 * 再次冲突，或把对方刚写入的条目抹掉。重读后重新计算才能把两边的变更合并。
 */
export async function runVideoHarvestAndRotation(
  options: HarvestRunOptions = {},
  attempt: number = 1,
): Promise<VideoHarvestReport> {
  try {
    return await runVideoHarvestOnce(options)
  } catch (err) {
    // 缩水拦截不重放：内容需要人工确认，重试只会连撞三次
    if (isVideoShrinkBlock(err)) {
      recordHarvestRun({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
      throw new VideoShrinkBlockedError(
        err instanceof Error ? err.message : '写入被缩水保护拦截，需人工确认条目数后重试',
      )
    }
    if (isVersionConflict(err) && attempt < HARVEST_CONFLICT_RETRIES) {
      console.warn(
        `[video-harvester] 写入版本冲突，第 ${attempt} 次重放（重新读取后再合并）`
      )
      await new Promise((resolve) => setTimeout(resolve, 300 * attempt))
      return runVideoHarvestAndRotation(options, attempt + 1)
    }
    // 只在「最终失败」时计一次：重试中的失败不该让失败率虚高
    recordHarvestRun({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}

// 跑一轮完整视频采集：按各分类策略采集新视频、刷新保鲜分、替换过时条目后写回并出报告
async function runVideoHarvestOnce(options: HarvestRunOptions = {}): Promise<VideoHarvestReport> {
  const { dryRun = false, categoryId, forceKeywords, accessToken, platforms, limitPerKeyword } = options

  /**
   * 必须用「绕过一切缓存」的读链路拿基准数据。
   *
   * `getFileContent` 有 2.5s 进程内缓存 + Next Data Cache（默认 60s）。
   * 若版本号来自实时查询、而数据来自 60s 前的缓存，两者会错配：
   * 写回时把这一分钟内的他人变更整包覆盖掉，且版本校验还会通过（版本号是新的）。
   */
  const version = await getStorageVersionStrict(VIDEOS_FILE_PATH)
  const freshData = await readStorageFresh<NavigationData>(VIDEOS_FILE_PATH)
  if (!freshData) {
    // fresh 读为空（中枢抖动/文档缺失）时绝不回落 getFileContent 的缓存或
    // 构建期基线：那正是上文警告的「stale 数据 + fresh 版本号」形态，CAS
    // 校验会通过并整包覆盖真实库。与 mutateVideoLibrary 的 strictFresh 同口径。
    throw new Error('视频库新鲜读为空（缺失或损坏），采集拒绝回退缓存/基线覆盖')
  }
  const data = freshData
  const categories = data.navigationItems || []
  const replacementHistory: VideoReplacementRecord[] = data.replacementHistory || []
  // 防循环窗口与徽标/弹窗/回滚同源：合并独立文件历史（内联只保留最近 100 条）
  const mergedReplacementHistory = (await readReplacementHistory().catch(() => replacementHistory)) as VideoReplacementRecord[]

  // 收集历史已存在的视频（用于全局去重）。
  // 键必须是 `platform:externalId`：只比 bvid/videoId 会让不同平台的同名 ID 互相判重。
  const existingExternalIds = new Set<string>()
  for (const cat of categories) {
    for (const item of cat.items || []) {
      const key = videoExternalKey(item.videoConfig)
      if (key) existingExternalIds.add(key)
    }
    for (const sub of cat.subCategories || []) {
      for (const item of sub.items || []) {
        const key = videoExternalKey(item.videoConfig)
        if (key) existingExternalIds.add(key)
      }
    }
  }

  const additions: Array<{ categoryTitle: string; subCategoryTitle?: string; item: NavigationSubItem }> = []
  const newReplacements: VideoReplacementRecord[] = []
  const categorySummaries: VideoHarvestReport['categorySummaries'] = []
  const degradedKeywords: Array<{ keyword: string; reason: string }> = []

  let totalHarvested = 0
  let checkedCategories = 0

  for (const cat of categories) {
    if (categoryId && cat.id !== categoryId) continue
    checkedCategories++

    const policy: VideoHarvestPolicy = cat.harvestPolicy || {
      enabled: false,
      keywords: [],
      maxItems: 12,
      minDurationSec: 180,
      autoReplaceOutdated: true
    }

    const currentItems = cat.items || []
    const subCategories = cat.subCategories || []
    const allCategoryItems = [...currentItems, ...subCategories.flatMap(s => s.items || [])]

    // 重新计算并刷新分类内所有项目的保鲜分（含 directItems 和 subCategories）。
    // 半衰期统一用 90 天：新入库条目在各采集分支里本来就写死 90，策略里的
    // freshnessHalfLifeDays 已删（死字段），这里跟新条目取同一值。
    for (const item of currentItems) {
      if (item.videoConfig) {
        item.videoConfig.freshnessScore = calculateFreshnessScore(
          item.videoConfig.publishedAt,
          // 缺失/0 分就是 0 分，不按 75 分估算（旧 `|| 75` 会把 0 分视频抬成 60 分保鲜分）
          item.videoConfig.qualityScore ?? 0,
          90,
          item.title
        )
      }
    }
    for (const sub of subCategories) {
      for (const item of sub.items || []) {
        if (item.videoConfig) {
          item.videoConfig.freshnessScore = calculateFreshnessScore(
            item.videoConfig.publishedAt,
            item.videoConfig.qualityScore ?? 0,
            90,
            item.title
          )
        }
      }
    }

    const avgFreshness = allCategoryItems.length > 0
      // 缺失保鲜分按 0 计，不按 70 估算（旧 `|| 70` 凭空抬高均值）；
      // 空分类均分无意义记 null，不编造满分 100
      ? Math.round(allCategoryItems.reduce((acc, it) => acc + (it.videoConfig?.freshnessScore ?? 0), 0) / allCategoryItems.length)
      : null

    const summary = {
      categoryId: cat.id,
      categoryTitle: cat.title,
      policyEnabled: Boolean(policy.enabled),
      currentCount: allCategoryItems.length,
      // 有效容量下限 = 现有条数：存量分类 501–513 条而策略写 400 时，
      // 容量恒小于存量会让新增分支永不可达且 UI 恒标超容（2026-12-12 实测）
      maxCapacity: Math.max(policy.maxItems || 600, allCategoryItems.length),
      averageFreshness: avgFreshness,
      addedCount: 0,
      replacedCount: 0
    }

    if (!policy.enabled && !forceKeywords?.length) {
      categorySummaries.push(summary)
      continue
    }

    const queryKeywords = forceKeywords && forceKeywords.length > 0
      ? forceKeywords
      : policy.keywords || [cat.title]

    if (queryKeywords.length === 0) {
      categorySummaries.push(summary)
      continue
    }

    const targetPlatforms = (platforms && platforms.length > 0)
      ? platforms
      : (policy.platforms && policy.platforms.length > 0 ? policy.platforms : DEFAULT_HARVEST_PLATFORMS)

    // 针对该分类执行检索采集
    const harvestedCandidates = await harvestVideosForTopic(queryKeywords, {
      platforms: targetPlatforms,
      minDurationSec: policy.minDurationSec || 180,
      limitPerKeyword: limitPerKeyword || 5,
      // 失败原因汇总进报告，不再只打 console.warn
      failures: degradedKeywords,
    })

    totalHarvested += harvestedCandidates.length

    // 过滤掉已存在的项目
    const uniqueCandidates = harvestedCandidates.filter(c => {
      const key = videoExternalKey(c.videoConfig)
      if (!key || existingExternalIds.has(key)) return false
      return true
    })

    // 现有分类下所有标题清单（用于模糊去重）
    const existingCategoryTitles = [
      ...currentItems,
      ...subCategories.flatMap(s => s.items || []),
    ].map(it => it.title).filter(Boolean)

    for (const candidate of uniqueCandidates) {
      // 入库前最后一道关：逐条按严标准判定（真实播放/点赞/弹幕），不达标拒绝入库。
      // 上游采集点已有同规则过滤，这里是防「某条新采集路径漏了守卫」的兜底，
      // 同一规则、同一函数，不会分叉。
      const admissionVerdict = isHarvestEligibleForItem(candidate)
      if (!admissionVerdict.eligible) {
        degradedKeywords.push({
          keyword: candidate.title,
          reason: harvestGuardRejectReason(admissionVerdict),
        })
        continue
      }

      // 模糊相似度去重：防同质化教程过度堆积
      const fuzzy = isFuzzyDuplicateVideo(candidate.title, existingCategoryTitles)
      if (fuzzy.isDuplicate) {
        degradedKeywords.push({
          keyword: candidate.title,
          reason: `检测到同类既有教程「${fuzzy.matchedTitle}」（相似度 ${(fuzzy.similarity || 0) * 100}%），已自动去重防同质化`,
        })
        continue
      }

      // 技术栈标签萃取与封面高清化
      const { tags, difficulty } = extractTechBadgesAndDifficulty(candidate.title, candidate.description)
      candidate.tags = Array.from(new Set([...(candidate.tags || []), ...tags]))
      candidate.icon = normalizeVideoCoverUrl(candidate.icon, candidate.videoConfig?.type)
      if (candidate.videoConfig) {
        candidate.videoConfig.tags = candidate.tags
        candidate.videoConfig.difficulty = difficulty
      }

      // 有效容量 = max(策略上限, 现有条数)：策略 400 而存量 501+ 时，
      // 以存量为下限——不膨胀（新增到存量为止），也不恒走替换死路。
      const maxItems = Math.max(policy.maxItems || 600, allCategoryItems.length)
      const candidateScore = candidate.videoConfig?.freshnessScore ?? 0
      const candidateKey = videoExternalKey(candidate.videoConfig)

      // 1. 若分类未满，直接增加（根据技术语义精准分流至对应子分类）
      if (allCategoryItems.length < maxItems) {
        let routedSubTitle: string | undefined = undefined
        if (subCategories.length > 0) {
          const match = routeVideoToSubcategory(
            {
              title: candidate.title,
              description: candidate.description,
              trendKeyword: candidate.videoConfig?.trendKeyword,
              tags: candidate.tags,
            },
            subCategories
          )
          const targetSub = match.targetSub
          routedSubTitle = targetSub.title
          if (candidate.videoConfig) {
            candidate.videoConfig.subCategoryId = targetSub.id
            candidate.videoConfig.subCategoryTitle = targetSub.title
          }
          targetSub.items = [candidate, ...(targetSub.items || [])]
        } else {
          currentItems.unshift(candidate)
        }
        allCategoryItems.unshift(candidate)
        if (candidateKey) existingExternalIds.add(candidateKey)
        existingCategoryTitles.unshift(candidate.title)
        additions.push({
          categoryTitle: cat.title,
          subCategoryTitle: routedSubTitle,
          item: candidate,
        })
        summary.addedCount++
        continue
      }

      // 2. 若分类已满且开启自动替换，寻找最应当淘汰的非锁定旧条目
      if (policy.autoReplaceOutdated) {
        interface ReplaceableRef {
          item: NavigationSubItem
          container: NavigationSubItem[]
          index: number
        }
        const replaceableList: ReplaceableRef[] = []

        currentItems.forEach((item, index) => {
          if (!item.videoConfig?.pinned) {
            replaceableList.push({ item, container: currentItems, index })
          }
        })

        subCategories.forEach((sub) => {
          const items = sub.items || []
          items.forEach((item, index) => {
            if (!item.videoConfig?.pinned) {
              replaceableList.push({ item, container: items, index })
            }
          })
        })

        if (replaceableList.length === 0) continue

        replaceableList.sort((a, b) => {
          // 无保鲜分按 0 计，不按 60 估算：没证据新鲜的条目就是最该换的。
          const scoreA = a.item.videoConfig?.freshnessScore ?? 0
          const scoreB = b.item.videoConfig?.freshnessScore ?? 0
          return scoreA - scoreB
        })

        const worst = replaceableList[0]
        if (!worst) continue

        const worstScore = worst.item.videoConfig?.freshnessScore ?? 0

        // 替换判定：正收益 + 防抖 + 防循环（shouldReplaceForHarvest）。
        // 本轮已换出的也计入防循环集合，防同一轮内 A→B→A。
        const replacedOutKeys = recentlyReplacedOutKeys([...newReplacements, ...mergedReplacementHistory])
        if (shouldReplaceForHarvest(candidateScore, worstScore, candidateKey, replacedOutKeys)) {
          const replacedOldItem = { ...worst.item }

          // 执行平滑替换
          worst.container[worst.index] = candidate
          // 旧条目已出库，它的 key 必须同步移出集合：否则集合只增不减，
          // 写盘前的缩水守卫会拿「初始条数 + 新增 + 替换数」当基线误报——
          // 只要有 1 次替换就必触发（实测 6065 -> 6056 的假缩减，写盘被拦）。
          const oldKey = videoExternalKey(worst.item.videoConfig)
          if (oldKey) existingExternalIds.delete(oldKey)
          if (candidateKey) existingExternalIds.add(candidateKey)

          const rec: VideoReplacementRecord = {
            id: `rep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            timestamp: Date.now(),
            categoryId: cat.id,
            categoryTitle: cat.title,
            oldItem: replacedOldItem,
            newItem: candidate,
            reason: worstScore < 45 ? 'freshness_decay' : 'hot_superseded',
            scoreDiff: candidateScore - worstScore,
            trendKeyword: candidate.videoConfig?.trendKeyword
          }

          newReplacements.push(rec)
          summary.replacedCount++
        } else {
          degradedKeywords.push({
            keyword: candidate.title,
            reason: candidateKey && replacedOutKeys.has(candidateKey)
              ? '该视频近期刚被轮换淘汰，防循环互换跳过'
              : `替换收益不足（候选 ${candidateScore} 分 vs 被换 ${worstScore} 分，须正收益且达防抖门槛）`,
          })
        }
      }
    }

    cat.items = currentItems
    cat.subCategories = subCategories
    categorySummaries.push(summary)
  }

  // 若不是 Dry-Run，将更新结果和审计记录落盘
  if (!dryRun && (additions.length > 0 || newReplacements.length > 0)) {
    const afterCount = categories.reduce((acc, c) => {
      const dir = (c.items || []).length
      const subs = (c.subCategories || []).reduce((sAcc, s) => sAcc + (s.items || []).length, 0)
      return acc + dir + subs
    }, 0)
    if (existingExternalIds.size >= 100 && afterCount < existingExternalIds.size) {
      throw new Error(`[video-harvester] 采集后全库条目数异常缩减 (${existingExternalIds.size} -> ${afterCount})，终止写盘保护现有数据`)
    }
    data.replacementHistory = capReplacementHistory([...newReplacements, ...replacementHistory])
    try {
      await commitFile(
        VIDEOS_FILE_PATH,
        JSON.stringify(data, null, 2),
        `Auto harvest & rotation: +${additions.length} new, ~${newReplacements.length} replaced`,
        accessToken,
        3,
        // 版本号来自实时查询；null 表示该后端不支持版本校验（github/sqlite）
        version ?? undefined
      )
    } catch (commitErr) {
      /**
       * 此前的实现在这里把一切写失败吞成「降级为临时应用模式」：改动只停留在
       * 本次请求的内存对象里（响应一返回就消失），报告却显示已应用——
       * 更糟的是版本冲突 409 也被吞掉，外层的整体重放逻辑成了死代码。
       * 现在一律向上抛：
       *   - 缩水拦截 → VideoShrinkBlockedError（外层立即失败，不重放）；
       *   - 版本冲突 → 外层整体重放（重读重算重写，最多 3 次）；
       *   - 其它（中枢不可达等）→ 外层记失败指标后抛出，调用方如实看到失败。
       */
      throw commitErr
    }

    // 内联历史有容量上限（capReplacementHistory），独立文件是**不截断**的权威副本：
    // 回滚记录不会因为超过上限而永久丢失。失败不影响主流程（主数据已落盘）。
    try {
      await appendReplacementHistory(newReplacements, { token: accessToken })
    } catch (error) {
      console.warn('[video-harvester] 写入独立替换历史失败，回滚记录仅保留在内联上限内', error)
    }
  }

  recordHarvestRun({
    ok: true,
    added: additions.length,
    replaced: newReplacements.length,
    degradedKeywords: degradedKeywords.length,
  })

  return {
    timestamp: Date.now(),
    dryRun,
    // 只数实际处理的分类：指定 categoryId 时旧口径报全库分类数，误导运营判断覆盖面
    totalCheckedCategories: checkedCategories,
    totalHarvestedCount: totalHarvested,
    totalAddedCount: additions.length,
    totalReplacedCount: newReplacements.length,
    additions,
    replacements: newReplacements,
    categorySummaries,
    degradedKeywords: degradedKeywords.slice(0, DEGRADED_KEYWORDS_LIMIT)
  }
}

/**
 * 撤销单条自动替换记录：将旧视频恢复原位并加锁
 */
export async function rollbackReplacement(
  recordId: string,
  accessToken?: string
): Promise<{ success: boolean; message: string }> {
  // 回滚同样是整包覆盖写：基准必须实时读，并带版本号，否则会把
  // 「打开历史弹窗之后」发生的采集结果整批抹掉。
  const rollbackVersion = await getStorageVersionStrict(VIDEOS_FILE_PATH)
  const freshRollback = await readStorageFresh<NavigationData>(VIDEOS_FILE_PATH)
  if (!freshRollback) {
    throw new Error('视频库新鲜读为空（缺失或损坏），回滚拒绝回退缓存/基线覆盖')
  }
  const data = freshRollback
  const mergedHistory = (await readReplacementHistory().catch(() => data.replacementHistory || [])) as VideoReplacementRecord[]
  const record = mergedHistory.find(r => r.id === recordId)

  if (!record) {
    throw new Error('未找到该替换记录')
  }

  if (record.rolledBack) {
    return { success: true, message: '该记录此前已回滚' }
  }

  const cat = data.navigationItems.find(c => c.id === record.categoryId)
  if (!cat) {
    throw new Error(`目标分类 "${record.categoryTitle}" 不存在`)
  }

  // 恢复旧视频并置为锁定状态
  const restoredItem: NavigationSubItem = {
    ...record.oldItem,
    videoConfig: {
      ...record.oldItem.videoConfig,
      // 回滚恢复保留原平台；原条目无 type 时记 custom，不默认标 B 站
      type: record.oldItem.videoConfig?.type ?? 'custom',
      pinned: true
    }
  }

  // 找到新视频在分类中的位置并替换回旧视频，否则直接 push
  const newVideoId = record.newItem.videoConfig?.bvid || record.newItem.id
  const idx = (cat.items || []).findIndex(it => (it.videoConfig?.bvid || it.id) === newVideoId)

  const restoredKey = restoredItem.videoConfig?.bvid || restoredItem.id
  const alreadyRestored = (cat.items || []).some(it => (it.videoConfig?.bvid || it.id) === restoredKey)
  if (alreadyRestored && idx !== -1 && cat.items) {
    // 恢复项已存在（部分回滚/既有重复）：只移除新项，不再复制一份
    cat.items.splice(idx, 1)
  } else if (idx !== -1 && cat.items) {
    cat.items[idx] = restoredItem
  } else if (!alreadyRestored) {
    cat.items = [...(cat.items || []), restoredItem]
  }

  record.rolledBack = true
  const inlineRecord = data.replacementHistory?.find(r => r.id === recordId)
  if (inlineRecord) inlineRecord.rolledBack = true

  await commitFile(
    VIDEOS_FILE_PATH,
    JSON.stringify(data, null, 2),
    `Rollback replacement: restored "${restoredItem.title}"`,
    accessToken,
    3,
    rollbackVersion ?? undefined
  )
  await markReplacementRolledBack(recordId, { token: accessToken }).catch((err) => {
    console.warn('[video-harvester] 独立历史文件回滚标记失败（视频已还原）:', err)
  })

  return { success: true, message: `已成功还原视频 "${restoredItem.title}" 并已自动设为防替换锁定` }
}
