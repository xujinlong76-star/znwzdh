import type { NavigationData, NavigationSubItem, VideoPlatformType, VideoReplacementRecord } from '@/types/navigation'
import { videoLog } from './video-log'
import { recordSweepRun } from '@/lib/video-harvest-metrics'
import { guardedFetch, safeFetch } from '@/lib/ssrf-guard'
import {
  decodeHealthCursor,
  flattenVideoItems,
  pageVideoItems,
  type HealthSweepCoverage,
} from '@/lib/video-health-cursor'
import { parseYoutubeEmbeddable } from '@/lib/youtube-embeddable'

/** B 站业务码回包（只取判定需要的字段；其余字段按需扩展） */
interface BiliApiResponse {
  code: number
  message?: string
  data?: {
    cid?: number
    duration?: number
    pages?: Array<{ cid?: number }>
  }
}

/** safeFetch 返回的是字节体（无 .json()），B 站业务码判定前先解码 */
function parseJsonBody(body: Uint8Array): BiliApiResponse {
  return JSON.parse(new TextDecoder('utf-8').decode(body)) as BiliApiResponse
}

export const PRUNE_AFTER_CONSECUTIVE_FAILURES = 2

export interface ProbeResult {
  videoId: string
  title: string
  platform: VideoPlatformType
  healthy: boolean
  /**
   * 探活三态。
   *
   * 为什么必须有中间态：`healthy: false` 把「视频被删了」和「这次没连上」混为一谈，
   * 而下游 `autoPrune` 会据此**永久删除**条目 —— 一次网络抖动就丢内容。
   * 口径与本仓其它探活一致：只有平台明确回答「不存在」才算 dead；
   * 超时、403/429、5xx 一律 unverified（不可判定），不进删除分母。
   *
   * 该字段可选以兼容外部注入的 prober（测试里只给 healthy 布尔），
   * `sweepVideoHealth` 会按 `state ?? (healthy ? 'healthy' : 'dead')` 归一化。
   */
  state?: 'healthy' | 'dead' | 'unverified'
  statusCode?: number
  reason?: string
  latencyMs: number
}

/**
 * B 站 playurl 探活分类（fullscan-1211）：view 接口 code=0 只证明视频存在，
 * 不证明能嵌播——地区/版权限制的视频 view 正常、播放器里却只播 17 秒
 * 「无法播放」提示片（现网实测两条）。playurl 是播放器实际取流接口：
 * 明确限制码（-10403 地区限制等）= 对本站用户不可播，按 dead 处理；
 * 其它非 0（风控/登录态差异）不可判定，保留 view 的 healthy 结论，
 * 不因一次取流探活误杀。
 */
export function classifyBilibiliPlayurl(code: number): 'playable' | 'embed_blocked' | 'inconclusive' {
  if (code === 0) return 'playable'
  const blockedCodes = new Set([-10403, -10404, -10405, 62002, 62004, -404])
  return blockedCodes.has(code) ? 'embed_blocked' : 'inconclusive'
}

export interface SweepReport {
  timestamp: string
  totalScanned: number
  healthyCount: number
  brokenCount: number
  unverifiedCount?: number
  prunedCount?: number
  brokenItems: Array<{ id: string; title: string; reason: string }>
  replacementRecords: VideoReplacementRecord[]
  updatedData?: NavigationData
  /**
   * 本页在本轮全库巡检里的位置（游标分页新增）。
   * `totalScanned` 仍是本页探测数；想看“全库扫了多少 / 还剩多少”读这里。
   * 空库时 total 为 0、scanned 为 0、done 为 true——一轮合法的空巡检。
   */
  coverage?: HealthSweepCoverage
  /** 扫完全库时为 null；否则原样传回下一页（`cursor` 参数）可断点续扫 */
  nextCursor?: string | null
}


/**
 * Checks single video embed/metadata status.
 */
export async function probeVideoAvailability(
  item: NavigationSubItem,
  timeoutMs: number = 4000
): Promise<ProbeResult> {
  const start = Date.now()
  const config = item.videoConfig

  if (!config) {
    return {
      videoId: item.id,
      title: item.title,
      platform: 'custom',
      healthy: true,
      latencyMs: Date.now() - start,
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    if (config.type === 'bilibili') {
      const bvid = config.bvid || config.videoId
      if (!bvid) throw new Error('Missing Bilibili BV ID')

      // Official Bilibili public view metadata API
      // 2026-12-05 R71：固定 host 也改走 safeFetch（allowedHosts 钉死 +
      // maxRedirects: 0），堵住“api.bilibili.com 返回 302 到内网就跟随”的残余面。
      const apiUrl = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`
      const result = await safeFetch(apiUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Referer': 'https://www.bilibili.com',
        },
        allowedHosts: ['api.bilibili.com'],
        maxRedirects: 0,
        timeoutMs,
        signal: controller.signal,
      })
      clearTimeout(timer)

      if (result.ok) {
        const json = parseJsonBody(result.body)
        // code 0 = normal; -404 = doesn't exist; 62002 = invisible/deleted; 62004 = under review
        if (json.code === 0) {
          // view 存在 ≠ 能嵌播：再探 playurl（播放器实际取流接口）。
          // 明确限制码 → dead（对本站用户不可播）；探不到/风控 → 保留 healthy。
          const cid = json.data?.pages?.[0]?.cid ?? json.data?.cid
          if (typeof cid === 'number' && cid > 0) {
            const playUrl = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${cid}&qn=16&fnval=0&fourk=0`
            const play = await safeFetch(playUrl, {
              method: 'GET',
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Referer': 'https://www.bilibili.com',
              },
              allowedHosts: ['api.bilibili.com'],
              maxRedirects: 0,
              timeoutMs,
            }).catch(() => { /* B站播放接口请求失败按未确认处理，不误判死链 */ return null })
            if (play?.ok) {
              const playJson = parseJsonBody(play.body)
              if (classifyBilibiliPlayurl(playJson.code) === 'embed_blocked') {
                return {
                  videoId: item.id,
                  title: item.title,
                  platform: 'bilibili',
                  healthy: false,
                  state: 'dead',
                  statusCode: playJson.code,
                  reason: `Bilibili embed blocked (playurl ${playJson.code}): ${playJson.message || 'region/rights restricted'}`,
                  latencyMs: Date.now() - start,
                }
              }
            }
          }
          // 时长口径核对：平台现时长与库里标注差 >120s 说明源已变更/被替换，
          // 标注不可信——记 unverified 待重采，不直接删。
          const platformDuration = json.data?.duration
          const storedDuration = (config as { durationSec?: number }).durationSec
          if (
            typeof platformDuration === 'number' &&
            typeof storedDuration === 'number' &&
            storedDuration > 0 &&
            Math.abs(platformDuration - storedDuration) > 120
          ) {
            return {
              videoId: item.id,
              title: item.title,
              platform: 'bilibili',
              healthy: false,
              state: 'unverified',
              statusCode: 200,
              reason: `duration_mismatch: stored ${storedDuration}s vs platform ${platformDuration}s`,
              latencyMs: Date.now() - start,
            }
          }
          return {
            videoId: item.id,
            title: item.title,
            platform: 'bilibili',
            healthy: true,
            state: 'healthy',
            statusCode: 200,
            latencyMs: Date.now() - start,
          }
        }

        // 只有平台明确回答「这条视频没了」才算 dead
        const deadCodes = new Set([-404, 62002, 62004])
        const isDead = deadCodes.has(json.code)
        return {
          videoId: item.id,
          title: item.title,
          platform: 'bilibili',
          healthy: false,
          state: isDead ? 'dead' : 'unverified',
          statusCode: json.code,
          reason: json.message || `Bilibili API error code ${json.code}`,
          latencyMs: Date.now() - start,
        }
      }

      // 404/410 = 资源不存在；403/412(风控)/429(限流)/5xx = 不可判定
      const deadHttp = result.status === 404 || result.status === 410
      return {
        videoId: item.id,
        title: item.title,
        platform: 'bilibili',
        healthy: false,
        state: deadHttp ? 'dead' : 'unverified',
        statusCode: result.status,
        reason: `HTTP status ${result.status}`,
        latencyMs: Date.now() - start,
      }
    } else if (config.type === 'youtube') {
      const videoId = config.videoId || config.bvid
      if (!videoId) throw new Error('Missing YouTube videoId')

      // YouTube oEmbed standard API
      // 2026-12-05 R71：同 B 站分支，固定 host 走 safeFetch（maxRedirects: 0）。
      const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`
      const result = await safeFetch(oembedUrl, {
        method: 'GET',
        allowedHosts: ['www.youtube.com'],
        maxRedirects: 0,
        timeoutMs,
        signal: controller.signal,
      })
      clearTimeout(timer)

      if (result.ok) {
        // M7：oEmbed 对禁嵌视频仍回 200，必须再查 watch 页 playableInEmbed。
        // 禁嵌/年龄限制对本站播放器不可播，按 B 站 embed_blocked 同口径判 dead；
        // watch 页取不到或无信号时保持 oEmbed 的 healthy，不误杀。
        const watch = await safeFetch(
          `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
          {
            method: 'GET',
            allowedHosts: ['www.youtube.com'],
            maxRedirects: 0,
            timeoutMs,
            signal: controller.signal,
          },
        ).catch(() => { /* YouTube 嵌入页请求失败按未确认处理，不误判死链 */ return null })
        if (watch?.ok) {
          const verdict = parseYoutubeEmbeddable(new TextDecoder('utf-8').decode(watch.body))
          if (verdict === 'embed_blocked') {
            return {
              videoId: item.id,
              title: item.title,
              platform: 'youtube',
              healthy: false,
              state: 'dead',
              statusCode: 200,
              reason: 'YouTube embed blocked (playableInEmbed=false or age-restricted)',
              latencyMs: Date.now() - start,
            }
          }
        }
        return {
          videoId: item.id,
          title: item.title,
          platform: 'youtube',
          healthy: true,
          state: 'healthy',
          statusCode: 200,
          latencyMs: Date.now() - start,
        }
      }

      const ytDead = result.status === 404 || result.status === 410
      return {
        videoId: item.id,
        title: item.title,
        platform: 'youtube',
        healthy: false,
        state: ytDead ? 'dead' : 'unverified',
        statusCode: result.status,
        reason: ytDead ? 'YouTube video deleted or private' : `HTTP error ${result.status}`,
        latencyMs: Date.now() - start,
      }
    } else {
      /**
       * 其余平台（vimeo / ted / dailymotion / peertube / custom）没有
       * 统一的元数据 API，此前直接返回 healthy —— 巡检对它们完全空转，死链永远
       * 绿灯。现在对条目的落地页做真实 HTTP 探测，口径与 B 站/YouTube 一致：
       * 404/410 = dead；2xx/3xx = healthy；403/429/5xx 与超时/网络错误 =
       * unverified（不可判定，绝不进删除分母）。
       *
       * 目标 URL 来自本站视频库（管理员维护），不是匿名用户输入；探测只读页面
       * 存在性，不解析内容体。非 http(s) 目标（无 href / 特殊 scheme）无从探测，
       * 保持 healthy 并注明原因。
       */
      const target = (item.href || '').trim()
      const platform = config.type || 'custom'
      if (!/^https?:\/\//i.test(target)) {
        clearTimeout(timer)
        return {
          videoId: item.id,
          title: item.title,
          platform,
          healthy: true,
          state: 'healthy',
          reason: '无 http(s) 落地页可探测，跳过（不判死）',
          latencyMs: Date.now() - start,
        }
      }

      // 先 HEAD（省流量）；405/501 说明站点不支持 HEAD，再用 GET 复核一次。
      // 2026-12-05 R64：改走 guardedFetch（DNS 后 IP 校验 + 连接级 pinning +
      // 逐跳重定向校验），只取状态码、不读响应体。目标 URL 来自管理员维护的
      // 视频库，但仍是服务端代为请求任意落地页——此前的裸 fetch +
      // redirect:'follow' 会把状态码/存活变成内网探针（High）。
      // 被守卫拦截（私网/保留地址、超限）时抛错，外层 catch 收敛为 unverified。
      const probeStatus = async (method: 'HEAD' | 'GET'): Promise<number> => {
        const { response } = await guardedFetch(target, {
          timeoutMs,
          maxRedirects: 3,
          allowPrivateNetworks: false,
          signal: controller.signal,
        }, {
          method,
          headers: { 'User-Agent': 'NavHubBot/0.1 (+video-health-sweep)' },
        })
        const status = response.status
        // 只要状态码：立即断流，不读体、不占内存
        await response.body?.cancel().catch(() => { /* 上游已断时忽略 */ })
        return status
      }
      let status = await probeStatus('HEAD')
      if (status === 405 || status === 501) {
        status = await probeStatus('GET')
      }
      clearTimeout(timer)

      if (status === 404 || status === 410) {
        return {
          videoId: item.id,
          title: item.title,
          platform,
          healthy: false,
          state: 'dead',
          statusCode: status,
          reason: `落地页返回 HTTP ${status}（资源不存在）`,
          latencyMs: Date.now() - start,
        }
      }
      if (status >= 200 && status < 400) {
        return {
          videoId: item.id,
          title: item.title,
          platform,
          healthy: true,
          state: 'healthy',
          statusCode: status,
          latencyMs: Date.now() - start,
        }
      }
      // 403（防盗链）/429（限流）/5xx 等一律不可判定
      return {
        videoId: item.id,
        title: item.title,
        platform,
        healthy: false,
        state: 'unverified',
        statusCode: status,
        reason: `落地页返回 HTTP ${status}，无法确认是否失效`,
        latencyMs: Date.now() - start,
      }
    }
  } catch (err: unknown) {
    clearTimeout(timer)
    // 超时 / 连接失败 / 证书错误：无法判定，不是「已失效」
    return {
      videoId: item.id,
      title: item.title,
      platform: config.type || 'custom',
      healthy: false,
      state: 'unverified',
      reason: err instanceof Error && err.name === 'AbortError'
        ? '探测超时，未能在时限内确认状态'
        : '网络错误，未能确认状态',
      latencyMs: Date.now() - start,
    }
  }
}

/**
 * Sweeps video catalog for dead assets, marks health status, and optionally auto-prunes invalid items.
 *
 * 返回值是 `{ report, updatedData }`（历史声明的 `Promise<SweepReport>` 与实现不符，
 * 靠 `ignoreBuildErrors` 一直没暴露）。
 */
export async function sweepVideoHealth(
  navigationData: NavigationData,
  options?: {
    maxItemsToCheck?: number
    timeoutMs?: number
    prober?: (item: NavigationSubItem) => Promise<ProbeResult>
    autoPrune?: boolean
    /** 同时在飞的探测数（默认 6）。串行 30 条 × 3.5s 最坏 105s，必然撞函数超时。 */
    concurrency?: number
    /**
     * 断点续扫游标（`pageVideoItems` / 上一页报告的 `nextCursor` 原样传回）。
     * 非法游标按新开一轮处理，不报错。
     */
    cursor?: string | null
    /**
     * 每页探测条数。默认 = 全库（不传 = 一次扫完全部可探测条目，6007 条的库
     * 请由调用方按页循环，不要一次全量调——见 `video-health-sweep-service`）。
     * 与 `maxItemsToCheck` 二选一：`pageSize` 优先，`maxItemsToCheck` 是旧名，
     * 保留只为兼容已有调用。
     */
    pageSize?: number
  }
): Promise<{ report: SweepReport; updatedData: NavigationData; nextCursor: string | null; coverage: HealthSweepCoverage }> {
  const timeoutMs = options?.timeoutMs || 4000
  // 默认不删：删除是不可逆操作，必须显式开启（并有回滚记录）
  const autoPrune = options?.autoPrune ?? false
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 6, 10))
  const prober = options?.prober || ((item) => probeVideoAvailability(item, timeoutMs))

  /**
   * 游标分页，全库覆盖。
   *
   * 旧实现是 `allItems.filter(...).slice(0, maxItems)`：默认 50、路由默认 30、
   * 上限 500——6007 条的库永远只扫前几十条，后面的死链永不被发现。
   * 现在按游标切页：不传 pageSize/maxItemsToCheck 时一页就是全库（小库与
   * 已有测试的行为不变）；传了页大小就只探本页，返回 nextCursor 供下一页
   * 续扫，coverage 说明本轮扫到哪了。
   */
  const allVideoItems = flattenVideoItems(navigationData)
  const explicitPageSize = options?.pageSize ?? options?.maxItemsToCheck
  const { page: videoItems, nextCursor, coverage } = pageVideoItems(
    allVideoItems,
    decodeHealthCursor(options?.cursor),
    explicitPageSize ?? Number.POSITIVE_INFINITY,
  )

  let healthyCount = 0
  let brokenCount = 0
  let unverifiedCount = 0
  const brokenItems: Array<{ id: string; title: string; reason: string }> = []
  const replacementRecords: VideoReplacementRecord[] = []
  const brokenIds = new Set<string>()

  /**
   * 有界并发探测。
   *
   * 原实现是 `for (const item of videoItems) { await prober(item) }`：30 条 × 3.5s
   * 超时 = 最坏 105 秒，直接超过多数 Serverless 函数上限，导致「巡检跑一半被掐断、
   * 状态只落了一部分」。并发 6 后同样的量级压到 ~20s 以内。
   *
   * 计数器与 Set 的读写在 `await` 之后都是同步块，JS 单线程下不需要额外加锁。
   */
  const queue = [...videoItems]
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (;;) {
      const item = queue.shift()
      if (!item) return

      const result = await prober(item)
      // 兼容只给 healthy 布尔的外部 prober
      const state: 'healthy' | 'dead' | 'unverified' = result.state ?? (result.healthy ? 'healthy' : 'dead')

      if (state === 'healthy') {
        healthyCount++
        if (item.videoConfig) {
          item.videoConfig.healthStatus = 'healthy'
          item.videoConfig.lastVerifiedAt = Date.now()
          // 恢复健康即清零：中间偶发一次失败不该累积到「下次直接删」
          item.videoConfig.failStreak = 0
        }
        continue
      }

      if (state === 'unverified') {
        unverifiedCount++
        // 只标记「没能确认」，绝不进删除候选
        if (item.videoConfig) {
          item.videoConfig.healthStatus = 'unverified'
          item.videoConfig.lastVerifiedAt = Date.now()
        }
        continue
      }

      brokenCount++
      const streak = (item.videoConfig?.failStreak ?? 0) + 1
      // 首次失败只标记不删；连续失败达到阈值才进删除候选
      if (streak >= PRUNE_AFTER_CONSECUTIVE_FAILURES) brokenIds.add(item.id)
      brokenItems.push({
        id: item.id,
        title: item.title,
        reason: result.reason || '平台确认该视频已不存在',
      })
      if (item.videoConfig) {
        item.videoConfig.healthStatus = 'broken'
        item.videoConfig.lastVerifiedAt = Date.now()
        item.videoConfig.failStreak = (item.videoConfig.failStreak ?? 0) + 1
      }
    }
  })
  await Promise.all(workers)

  let prunedCount = 0
  let updatedCategories = navigationData.navigationItems

  // 结构化落一条：这一轮探测了多少、多少健康/失败、准备删几条
  videoLog('probe', {
    count: videoItems.length,
    healthy: healthyCount,
    broken: brokenCount,
    unverified: unverifiedCount,
    pruneCandidates: brokenIds.size,
    threshold: PRUNE_AFTER_CONSECUTIVE_FAILURES,
    runId: coverage.runId,
    total: coverage.total,
    scanned: coverage.scanned,
    done: coverage.done,
  })

  if (autoPrune && brokenIds.size > 0) {
    updatedCategories = navigationData.navigationItems.map(cat => {
      const filteredItems = (cat.items || []).filter(item => {
        if (brokenIds.has(item.id)) {
          prunedCount++
          return false
        }
        return true
      })

      const filteredSub = (cat.subCategories || []).map(sub => ({
        ...sub,
        items: (sub.items || []).filter(item => {
          if (brokenIds.has(item.id)) {
            prunedCount++
            return false
          }
          return true
        })
      }))

      return {
        ...cat,
        items: filteredItems,
        subCategories: filteredSub
      }
    })
  }

  const updatedNavData: NavigationData = {
    ...navigationData,
    navigationItems: updatedCategories
  }

  const report: SweepReport = {
    timestamp: new Date().toISOString(),
    totalScanned: videoItems.length,
    healthyCount,
    brokenCount,
    unverifiedCount,
    prunedCount,
    brokenItems,
    replacementRecords,
    updatedData: updatedNavData,
    coverage,
    nextCursor,
  }

  recordSweepRun({
    ok: true,
    healthy: healthyCount,
    dead: brokenCount,
    unverified: unverifiedCount,
    pruned: prunedCount,
  })

  return { report, updatedData: updatedNavData, nextCursor, coverage }
}
