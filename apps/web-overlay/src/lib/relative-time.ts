/**
 * 热榜新鲜度相对时间（/brief 全网热榜卡片顶标注）。
 *
 * 档位与站内 ageLabel（lib/modular/weather.ts:183-193）逐档一致：
 * `<1 分钟→刚刚 / 1–59 分钟→X 分钟前 / 1–23 小时→X 小时前 / ≥24 小时→M月D日`。
 * 两处有意的差别（本轮任务定死）：
 *  - ≥24 小时一档写 `M月D日`（不带空格），ageLabel 是 `M 月 D 日`；
 *  - 日期档取 Asia/Shanghai 月/日：本站用户与简报日期都按上海口径，
 *    显式指定时区后与服务器运行时 TZ 无关（服务器跑 UTC 时也不会
 *    把凌晨的抓取显示成前一天、或把时钟显示成未来）。
 *
 * 纯函数，不读库、不发请求；`fetchedAt` 是本站成功抓取时刻（非平台
 * 更新时间），文案一律是「本站 X 分钟前更新」，不写成平台更新时间。
 */

/** stale 升级阈值：漏掉 ≥ 2 个刷新周期（每小时一轮）即视为旧缓存告警。边界 2 小时整按升级算（`>=`）。 */
export const STALE_ESCALATION_MS = 2 * 60 * 60_000

/**
 * 旧缓存过期阈值（2026-12-18 人工测试 P2）：与简报精选「源缓存超过
 * 48 小时整源不进精选」（apps/api hotlist-brief A11）同一口径。超过
 * 后全网热榜也不再整列展示旧条目——知乎抓取失败 828 小时仍挂 30 条
 * 旧榜单，用户会误读成今日热榜；只如实报失败与上次成功时间。
 */
export const HOTLIST_CACHE_EXPIRED_MS = 48 * 60 * 60_000

/**
 * stale 折叠阈值（199 派单包 B 单 = 126 D）：漏掉 ≥ 6 个刷新周期
 * （每小时一轮）的旧缓存默认折叠、可展开，不再整列占据版面冒充
 * 今日榜单；≥48h 走过期隐藏（HOTLIST_CACHE_EXPIRED_MS），不折叠。
 * 边界 6 小时整按折叠算（`>=`，与升级/过期阈值同一口径）。
 */
export const STALE_FOLD_MS = 6 * 60 * 60_000

/** stale 源缓存是否已过期到不应再展示条目（ok/empty/无时间不算）。 */
export function isHotlistCacheExpired(
  status: HotlistSourceStatus,
  fetchedAt: number | null | undefined,
  now: number = Date.now(),
): boolean {
  if (status !== 'stale') return false
  if (fetchedAt == null || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return false
  return now - fetchedAt >= HOTLIST_CACHE_EXPIRED_MS
}

/**
 * 上海时区部件：所有绝对时钟/日期展示的唯一口径。服务器常跑 UTC，
 * 用运行时本地时区会把 16:26 的抓取显示成 08:26、把凌晨生成的简报
 * 显示成前一晚 21:09（看起来像未来）。显式 Asia/Shanghai 后，
 * 任何部署时区下文案一致。
 */
function shanghaiParts(ts: number): Record<string, string> | null {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)
  const out: Record<string, string> = {}
  // 写侧 __proto__ 安全赋值（G4/G5 守卫）：普通赋值对 __proto__ 只触发
  // 原型 setter、不建 own 属性；defineProperty 恒建 own 属性。
  for (const part of parts) {
    Object.defineProperty(out, part.type, {
      value: part.value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

/** 毫秒戳 → 上海时间 HH:mm（展示「更新于 / 生成于」） */
export function formatShanghaiClock(ts: number | null | undefined): string | null {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return null
  const p = shanghaiParts(ts)
  return p ? `${p.hour}:${p.minute}` : null
}

/**
 * 绝对时间戳（上海时间，`YYYY-MM-DD HH:mm`），与 brief 页的 formatClock
 * 同口径。只用于「上次成功抓取：X 前（绝对时间）」这类需要同时给
 * 相对时间与绝对时间的行；相对时间仍以 formatFreshness 为准。
 */
export function formatFullTimestamp(ts: number | null | undefined): string | null {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return null
  const p = shanghaiParts(ts)
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` : null
}

/**
 * 把抓取时间格式化为相对新鲜度文案：刚刚、N 分钟前、N 小时前，超过一天显示月日。
 * @param fetchedAt 抓取时刻（毫秒时间戳）；空值或无效值返回 null
 * @param now 当前时刻，默认 Date.now()
 * @returns 新鲜度文案；无有效抓取时间返回 null
 */
export function formatFreshness(
  fetchedAt: number | null | undefined,
  now: number = Date.now(),
): string | null {
  if (fetchedAt == null || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return null
  const diff = Math.max(0, now - fetchedAt)
  const min = Math.floor(diff / 60_000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  const p = shanghaiParts(fetchedAt)
  if (!p) return null
  return `${Number(p.month)}月${Number(p.day)}日`
}

export type HotlistSourceStatus = 'ok' | 'stale' | 'empty'

/**
 * /brief 全网热榜卡片副行文案（SSR 首帧与客户端小岛共用同一函数）。
 * 先判 status 再用时间：路由在 items 为空但 lastOkAt 非空时仍返回非空
 * fetchedAt、status 为 'empty'（routes/hotlist.ts:55-56 的边缘组合），
 * 此时一律不显示时间。无 fetchedAt 时不编造时间（不回退 Date.now()，
 * 不拿 last_attempt_at 冒充成功抓取时刻）。stale + 无 fetchedAt 时不说
 * 「暂无数据」（stale 态按路由定义 items.length > 0，下方有缓存条目），
 * 改说「时间未知的缓存」（研究报告 hotlist-freshness-2026-11-15-1422.md §4.2）。
 */
export function formatHotlistSubline(
  status: HotlistSourceStatus,
  fetchedAt: number | null | undefined,
  now: number = Date.now(),
): string {
  const fresh = formatFreshness(fetchedAt, now)
  if (status === 'empty') return '暂无数据（等待本站首次抓取）'
  if (status === 'stale') {
    if (fresh === null) return '本站抓取暂时失败，下面是时间未知的缓存'
    const ageMs = Math.max(0, now - (fetchedAt ?? 0))
    if (ageMs >= HOTLIST_CACHE_EXPIRED_MS) {
      const hours = Math.floor(ageMs / 3600_000)
      const span = hours >= 72 ? `${Math.floor(hours / 24)} 天` : `${hours} 小时`
      return `本站抓取已失败 ${span}，旧缓存已过期不再展示`
    }
    if (ageMs >= STALE_ESCALATION_MS) {
      const hours = Math.floor(ageMs / 3600_000)
      return `本站抓取已失败 ${hours} 小时，下面是旧缓存`
    }
    return `本站抓取暂时失败，下面是 ${fresh} 的缓存`
  }
  if (fresh === null) return '暂无数据（等待本站首次抓取）'
  return `本站 ${fresh}更新`
}

/**
 * 分源 stale 档位（199 B 单，204 G2 四档定版）：
 *  - fresh：ok 态，副行「本站 X 更新」，无徽标不折叠；
 *  - stale-recent：stale 且 <2h，副行暂时失败，无徽标不折叠；
 *  - stale-escalated：stale 2–6h，副行升级 + 状态徽标，不折叠；
 *  - stale-folded：stale 6–48h，默认折叠可展开 + 折叠徽标；
 *  - expired：stale ≥48h，条目隐藏（isHotlistCacheExpired 分支）；
 *  - stale-unknown：stale 但 fetchedAt 无效，年龄不可证——不折叠、
 *    不冒充档位，副行已明说「时间未知的缓存」；
 *  - empty：暂无数据诚实空态 + 徽标。
 */
export type HotlistStaleTier =
  | 'fresh'
  | 'stale-recent'
  | 'stale-escalated'
  | 'stale-folded'
  | 'expired'
  | 'stale-unknown'
  | 'empty'

export function hotlistStaleTier(
  status: HotlistSourceStatus,
  fetchedAt: number | null | undefined,
  now: number = Date.now(),
): HotlistStaleTier {
  if (status === 'empty') return 'empty'
  if (status === 'ok') return 'fresh'
  if (fetchedAt == null || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return 'stale-unknown'
  const ageMs = Math.max(0, now - fetchedAt)
  if (ageMs >= HOTLIST_CACHE_EXPIRED_MS) return 'expired'
  if (ageMs >= STALE_FOLD_MS) return 'stale-folded'
  if (ageMs >= STALE_ESCALATION_MS) return 'stale-escalated'
  return 'stale-recent'
}

/** ≥6h 且 <48h 的 stale 源默认折叠（过期隐藏与未知年龄不折叠）。 */
export function shouldFoldHotlistSource(
  status: HotlistSourceStatus,
  fetchedAt: number | null | undefined,
  now: number = Date.now(),
): boolean {
  return hotlistStaleTier(status, fetchedAt, now) === 'stale-folded'
}

/**
 * 分源状态徽标（与源名同行）：只给需要用户注意的档位打标——
 * fresh/stale-recent/stale-unknown 由副行如实说明、不加徽标噪音；
 * 升级/折叠/过期/暂无数据给徽标，文案与副行档位一致不打架。
 */
export function hotlistSourceBadge(
  status: HotlistSourceStatus,
  fetchedAt: number | null | undefined,
  now: number = Date.now(),
): { label: string; tier: HotlistStaleTier } | null {
  const tier = hotlistStaleTier(status, fetchedAt, now)
  switch (tier) {
    case 'stale-escalated':
      return { label: '数据已过期', tier }
    case 'stale-folded':
      return { label: '旧缓存已折叠', tier }
    case 'expired':
      return { label: '旧缓存已过期', tier }
    case 'empty':
      return { label: '暂无数据', tier }
    default:
      return null
  }
}
