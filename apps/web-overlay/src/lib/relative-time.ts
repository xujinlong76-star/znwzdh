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

/** 未来戳容忍：抓取时刻超前现在 >10min 视为时钟异常，按过期处理。 */
export const HOTLIST_FUTURE_SKEW_MS = 10 * 60_000

/**
 * 源缓存是否已过期到不应再展示条目（线137 brief §1B 纯年龄复判）：
 * 去 stale 门——刷新整体停滞时 status 仍是 ok，年龄 ≥48h 或未来戳
 * >10min 一律过期，与 API 派生态同口径双层纵深。empty/无时间不算
 * （本就无条目可展示，不编造过期）。
 */
export function isHotlistCacheExpired(
  status: HotlistSourceStatus,
  fetchedAt: number | null | undefined,
  now: number = Date.now(),
): boolean {
  if (status === 'empty') return false
  if (fetchedAt == null || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return false
  return now - fetchedAt >= HOTLIST_CACHE_EXPIRED_MS || fetchedAt - now > HOTLIST_FUTURE_SKEW_MS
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

export type HotlistSourceStatus = 'ok' | 'stale' | 'empty' | 'expired'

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
  // 过期文案统一（ok 停滞 / stale 失败 / API expired 派生态同口径）：
  // 纯年龄复判，未来戳 >10min 亦过期，不冒充新鲜。
  if (isHotlistCacheExpired(status, fetchedAt, now)) {
    const ageMs = now - (fetchedAt ?? now)
    if (ageMs < 0) return '抓取时间异常（在未来），旧缓存已过期不再展示'
    const hours = Math.floor(ageMs / 3600_000)
    const span = hours >= 72 ? `${Math.floor(hours / 24)} 天` : `${hours} 小时`
    return status === 'stale'
      ? `本站抓取已失败 ${span}，旧缓存已过期不再展示`
      : `本站刷新已停滞 ${span}，旧缓存已过期不再展示`
  }
  if (status === 'expired') return '旧缓存已过期不再展示'
  if (status === 'stale') {
    if (fresh === null) return '本站抓取暂时失败，下面是时间未知的缓存'
    const ageMs = Math.max(0, now - (fetchedAt ?? 0))
    if (ageMs >= STALE_ESCALATION_MS) {
      const hours = Math.floor(ageMs / 3600_000)
      return `本站抓取已失败 ${hours} 小时，下面是旧缓存`
    }
    return `本站抓取暂时失败，下面是 ${fresh} 的缓存`
  }
  if (fresh === null) return '暂无数据（等待本站首次抓取）'
  // ok 但 2h–48h：刷新已停滞须明说，不只报「X 小时前更新」装新鲜
  const okAgeMs = Math.max(0, now - (fetchedAt ?? now))
  if (okAgeMs >= STALE_ESCALATION_MS) {
    const hours = Math.floor(okAgeMs / 3600_000)
    return `本站刷新已停滞 ${hours} 小时，下面是旧缓存`
  }
  return `本站 ${fresh}更新`
}
