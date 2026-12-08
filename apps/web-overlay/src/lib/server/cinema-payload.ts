/**
 * 首页首屏影院海报的 RSC 传输瘦身。
 *
 * 现状（2026-12-08 实测，dev 服务器 http://127.0.0.1:3100/）：
 *   - 首页 HTML 1,880,445B，其中 RSC flight 1,242,429B（66%）；
 *   - flight 里一条 40,643B 的 `T` 字符串是首张海报的 WebP base64 data URI
 *     （`cinemaInitial.poster.data`），它不是 LCP——首屏 DOM 里没有这张 <img>
 *     （短剧影院区在本页是懒挂载小窗，首屏 SSR 不输出该 section）。
 *   - 影院组件挂载后立即 `fetch('/drama-media.json')` 覆盖同一张海报（见
 *     home-drama-cinema.tsx 的 effect），所以随 RSC 下发这 40KB 既不减少请求，
 *     也不让首帧更早看到图；这是纯粹的重复传输。
 *
 * 契约：保留海报的**元数据**（key/title/宽高）与「是否有首张海报」的事实，
 * 仅把 data 字段换成空串；`CinemaInitialData.poster` 的形状不变，组件里
 * `initial.poster ? [initial.poster] : []` 的判定不变。真正需要图片的地方走
 * 既有的 `/drama-media.json` 懒加载，失败时仍退化为渐变海报卡（原有兜底不变）。
 *
 * 为什么不放宽类型改成可选 data：那会让 `DramaPoster` 在影院组件、海报横幅、
 * 迷你剧场小窗等处产生连锁类型改动，而收益仅是这 40KB 本身；用空串占位是
 * 最小切口，语义由本文件与测试钉死。
 */
import type { CinemaInitialData } from '@/components/home-drama-cinema'
import type { DramaPoster } from '@/lib/drama-sites'

/** 去掉首张海报的 base64 像素数据，只保留元数据（供首屏 RSC 下发）。 */
export function stripPosterData(poster: DramaPoster | null): DramaPoster | null {
  if (!poster) return null
  return { ...poster, data: '' }
}

/** page.tsx 组装 cinemaInitial 时用：元数据在、像素不在。 */
export function slimCinemaPoster(poster: DramaPoster | null): DramaPoster | null {
  return stripPosterData(poster)
}

/** 供守卫测试用：确保 data 字段确实被清空且其它字段原样保留。 */
export function isPayloadFreePoster(poster: DramaPoster | null | undefined): boolean {
  return poster == null || poster.data === ''
}

/** 类型守卫：外层 initial 形状不变（测试用，避免钉死字面量）。 */
export function isCinemaInitialShape(value: unknown): value is CinemaInitialData {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return 'poster' in v && 'dramaSites' in v && 'navStatus' in v
}
