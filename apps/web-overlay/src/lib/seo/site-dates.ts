/**
 * 站点条目日期的纯函数层（#901 双红修复，战略轮次79配方）。
 *
 * 此前同一套「秒/毫秒归一 + 未来守卫」在 json-ld.ts（WebPage
 * datePublished/dateModified）与 site-detail-view.tsx（可见「更新时间」行）
 * 各写一份：详情页那份把巨型文件顶过行数棘轮（1775→1795），json-ld
 * 那份用 `nowMs = Date.now()` 默认值，预渲染 /site/[id] 时被 Next
 * Cache Components 判 unstable value，ISR 抽查 next build 直接红。
 *
 * 本模块收敛为唯一口径：所有函数只吃注入的 nowMs，绝不内嵌
 * Date.now()——服务端调用方经 lib/seo/metadata.loadNowMs（'use cache'
 * 1 小时一档，与 loadCurrentYear 同口径）取时钟再注入；单测传固定
 * 时刻。nowMs 非法时日期一律省略（宁缺勿错），不回退读真实时钟。
 *
 * 与 sitemap-entries.toDate 同口径：兼容秒/毫秒、非法（NaN/负数/0）
 * 与未来（> now + 24h）一律返回 null——绝不拿生成时刻冒充内容更新
 * （Google byline 日期规范：不得写未来日期，日期必须描述页面本身）。
 */

/** 未来容忍窗：中枢与渲染机时钟偏差 24h 内仍认作真实时间戳 */
export const SITE_DATE_FUTURE_TOLERANCE_MS = 24 * 3600 * 1000

/** 中枢时间戳（秒或毫秒）→ 毫秒；非法（非数/NaN/≤0）返回 null */
export function siteTimestampMs(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return value > 1e12 ? value : value * 1000
}

/** 时间戳 → ISO 8601（UTC）；非法/未来（> nowMs + 24h）/nowMs 非法返回 null */
export function siteIsoDate(
  value: number | null | undefined,
  nowMs: number,
): string | null {
  const ms = siteTimestampMs(value)
  if (ms === null || !Number.isFinite(nowMs)) return null
  if (ms > nowMs + SITE_DATE_FUTURE_TOLERANCE_MS) return null
  return new Date(ms).toISOString()
}

/**
 * 可见层「更新时间」的毫秒值：与 WebPage JSON-LD dateModified 同源同守卫
 * （Google 要求可见日期与结构化日期一致）。updatedAt 非法/未来、或早于
 * createdAt 的脏行一律返回 null，调用方整行不渲染，不写自相矛盾的日期。
 * createdAt 同样先归一秒/毫秒再比较（旧详情页内联版拿毫秒比原始
 * createdAt，秒级 createdAt 时守卫形同虚设）。
 */
export function visibleSiteUpdatedMs(
  updatedAt: number | null | undefined,
  createdAt: number | null | undefined,
  nowMs: number,
): number | null {
  const updatedMs = siteTimestampMs(updatedAt)
  if (updatedMs === null || !Number.isFinite(nowMs)) return null
  if (updatedMs > nowMs + SITE_DATE_FUTURE_TOLERANCE_MS) return null
  const createdMs = siteTimestampMs(createdAt)
  if (createdMs !== null && updatedMs < createdMs) return null
  return updatedMs
}

/**
 * 档案里的日期：缺失/非法时间戳返回 null，由调用方决定整行不渲染。
 *
 * 入参是契约时间戳（秒或毫秒，与 json-ld 的 createdAt 同口径），必须先经
 * siteTimestampMs 归一——此前原始直传，秒级 createdAt/lastCheckedAt 被当
 * 毫秒渲染成 1970 年日期，而更新时间走 visibleSiteUpdatedMs 归一后正常，
 * 同页三行日期口径分叉。传 nowMs 时再加未来守卫（> nowMs + 24h 省略），
 * 与 JSON-LD datePublished 的省略口径一致；不传则只归一不判未来
 * （已归一的毫秒值重复归一不变，updatedDay 可照旧直传）。
 */
export function formatArchiveDay(
  ts: number | null | undefined,
  nowMs?: number,
): string | null {
  const ms = siteTimestampMs(ts)
  if (ms === null) return null
  if (nowMs !== undefined && (!Number.isFinite(nowMs) || ms > nowMs + SITE_DATE_FUTURE_TOLERANCE_MS)) {
    return null
  }
  // 超出 Date 可表示范围（>8.64e15）时 toLocaleDateString 不抛错、返回
  // 'Invalid Date' 字符串——整行省略口径下必须先判无效再格式化。
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return null
  try {
    return date.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
  } catch {
    return null
  }
}
