/**
 * 视频采集 helper（#698 F2-08 抽取）：有上限读响应文本、YouTube
 * videos.list 补 statistics、播放量文本解析。自
 * video-multi-platform-harvester.ts 原样抽出（行数棘轮），语义不变。
 */

/**
 * 有上限地读响应文本（F2-08）：裸 fetch 的 res.text() 无上限，
 * 异常/恶意大页面可把内存打满。流式读到上限即截断返回已读部分
 * （调用方解析失败会走降级），无 reader 时退回 text() 后截断。
 */
export async function readTextCapped(res: Response, maxBytes = 2 * 1024 * 1024): Promise<string> {
  const reader = res.body?.getReader?.()
  if (!reader) {
    const text = await res.text()
    return text.length > maxBytes ? text.slice(0, maxBytes) : text
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      total += value.byteLength
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {
          // 已截断返回已读部分，取消失败不影响结果
        })
        break
      }
    }
  }
  const merged = new Uint8Array(Math.min(total, maxBytes))
  let offset = 0
  for (const chunk of chunks) {
    const slice = chunk.subarray(0, Math.max(0, merged.length - offset))
    merged.set(slice, offset)
    offset += slice.length
    if (offset >= merged.length) break
  }
  return new TextDecoder().decode(merged)
}

// 解析播放量文本：万/M/K 后缀换算成数值，纯数字取首个数字串
export function parseViewsCount(raw?: string): number {
  if (!raw) return 0
  const s = raw.replace(/,/g, '').trim()
  if (s.includes('万')) {
    const num = parseFloat(s)
    return isNaN(num) ? 0 : Math.round(num * 10000)
  }
  if (s.toLowerCase().includes('m')) {
    const num = parseFloat(s)
    return isNaN(num) ? 0 : Math.round(num * 1000000)
  }
  if (s.toLowerCase().includes('k')) {
    const num = parseFloat(s)
    return isNaN(num) ? 0 : Math.round(num * 1000)
  }
  const digits = s.match(/\d+/)
  return digits ? parseInt(digits[0], 10) : 0
}

/**
 * YouTube search.list 不带播放量/时长：再调 videos.list 补
 * statistics+contentDetails（F2-08）。此前 views 写死 0，严标准守卫
 * 全拒——配了 API Key 反而堵死 YouTube 通道且不降级。
 */
export async function fetchYoutubeVideoDetails(
  items: Array<{ id?: { videoId?: string } }>,
  fetchImpl: typeof fetch
): Promise<Map<string, { views: number; durationSec?: number }>> {
  const ids = items.map((it) => it?.id?.videoId).filter(Boolean)
  const detailById = new Map<string, { views: number; durationSec?: number }>()
  if (ids.length > 0) {
    const detailUrl = `https://www.googleapis.com/youtube/v3/videos?part=statistics,contentDetails&id=${ids.join(',')}&key=${process.env.YOUTUBE_API_KEY}`
    const detailRes = await fetchImpl(detailUrl, { signal: AbortSignal.timeout(5000) })
    if (!detailRes.ok) throw new Error(`YouTube videos.list HTTP ${detailRes.status}`)
    const detailJson = await detailRes.json()
    for (const d of Array.isArray(detailJson?.items) ? detailJson.items : []) {
      const iso = String(d?.contentDetails?.duration || '')
      const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso)
      detailById.set(String(d.id), {
        views: Number(d?.statistics?.viewCount) || 0,
        durationSec: m
          ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)
          : undefined,
      })
    }
  }
  return detailById
}
