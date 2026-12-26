/**
 * sitemap 整份生成截止预算 + last-good 兜底（2026-12-24 公网超时修复第一步）。
 *
 * 病灶：旧口径单请求超时 30s、站点页失败再重试一次，单页最坏
 * 30 + 0.25 + 30 = 60.25s，整份生成无总时限；冷缓存/硬失效后首个请求
 * （常是爬虫）同步承担整份重建，MetadataRoute 整份缓冲、零字节，
 * 公网实测 60s 超时 000——比快失败 500 对爬虫更差。
 *
 * 新口径：
 * 1. 整份 deadline 18s（15–20s 区间内）：六路取数共用同一个截止时刻，
 *    每次请求的超时被「剩余预算 - 预留」封顶，串行分页/分批也吃同一预算，
 *    总时长不再随路数/页数叠加。
 * 2. 冷路径不重试：一次尝试的最坏时长已接近 deadline，再重试必然破预算；
 *    瞬时抖动靠 last-good 兜底 + 下一轮缓存再验证吸收，不靠当场重打。
 * 3. last-good：进程内保留上一份成功生成的清单（按 origin），生成超时或
 *    抛错时先回旧清单 200，底层生成继续在后台跑、成功后刷新缓存与快照。
 *    这是第一步的进程内兜底（容器重启即失）；持久化快照（文件/DB 单行）
 *    与独立 cache tag、部署预热是后续步，见根因报告方案 1/3。
 */

/** 整份 sitemap 生成的截止预算：爬虫面必须在 20s 内有结论（200 旧快照或快失败）。 */
export const SITEMAP_DEADLINE_MS = 18_000

/** 取数预算尾部预留：条目组装/序列化与响应写出的时间，不许取数吃满 deadline。 */
export const SITEMAP_REQUEST_RESERVE_MS = 500

/**
 * last-good 宽限（S1，2026-12-26）：已有新鲜快照时，生成等待上限从
 * 19s 收紧到 1.5s，超时先回旧清单 200，生成在后台继续并回填快照；
 * 爬虫不再为整份重建同步等满。无快照/快照超龄不宽限，行为与现状一致。
 */
export const SITEMAP_LAST_GOOD_GRACE_MS = 1_500

/** 快照新鲜窗口：1h 内算新鲜可宽限；超龄等新鲜生成（失败仍回旧快照）。 */
export const SITEMAP_LAST_GOOD_FRESH_MS = 3_600_000

/**
 * 本次请求等生成的时限：无快照（null）或超龄 → deadline+1s（19s，
 * 现状不变）；新鲜快照（age <= 1h）→ 1.5s 宽限。
 */
export function sitemapGraceMs(ageMs: number | null): number {
  if (ageMs === null || ageMs > SITEMAP_LAST_GOOD_FRESH_MS) {
    return SITEMAP_DEADLINE_MS + 1_000
  }
  return SITEMAP_LAST_GOOD_GRACE_MS
}

/**
 * 本次请求可用的超时：剩余预算减预留，耗尽返回 0。
 * 返回 0 时调用方必须放弃发请求（hubGet 传 0 是「关闭超时」，绝不能把 0 透传）。
 */
export function sitemapRequestTimeoutMs(deadlineAt: number, now: number): number {
  return Math.max(0, deadlineAt - now - SITEMAP_REQUEST_RESERVE_MS)
}

export type SitemapDeadlineOutcome<T> =
  | { status: 'ok'; value: T }
  | { status: 'timeout' }

/**
 * 整份生成的硬闸：deadline 内未结算判超时（底层生成不取消，继续在后台
 * 填充 'use cache'，下一次请求即自愈）；生成抛错原样透传，由调用方
 * 决定是否回 last-good。超时后底层 promise 若再抛错不会变成
 * unhandled rejection——race 已挂上处理函数。
 */
export async function raceSitemapDeadline<T>(
  generation: Promise<T>,
  deadlineMs: number,
): Promise<SitemapDeadlineOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      generation.then((value): SitemapDeadlineOutcome<T> => ({ status: 'ok', value })),
      new Promise<SitemapDeadlineOutcome<T>>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'timeout' }), deadlineMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * 进程内 last-good 快照（按 origin 分开，防多域名串清单）。
 * 空清单不入存：构建期静态占位/异常空结果绝不覆盖已有好快照。
 */
export function createLastGoodStore<T extends readonly unknown[]>() {
  const snapshots = new Map<string, { entries: T; savedAt: number }>()
  return {
    get(origin: string): T | null {
      return snapshots.get(origin)?.entries ?? null
    },
    /** 带年龄取快照（宽限判定用）；无快照返回 null。 */
    getWithAge(origin: string, now: number = Date.now()): { entries: T; ageMs: number } | null {
      const snapshot = snapshots.get(origin)
      if (!snapshot) return null
      return { entries: snapshot.entries, ageMs: now - snapshot.savedAt }
    },
    set(origin: string, entries: T, now: number = Date.now()): void {
      if (entries.length === 0) return
      snapshots.set(origin, { entries, savedAt: now })
    },
  }
}
