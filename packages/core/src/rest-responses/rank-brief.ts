import { z } from "zod";
import { SitePayload } from "./site.ts";

/* ------------------------------------------------------------------ *
 * 推荐榜单
 * ------------------------------------------------------------------ */

/**
 * GET /api/rank/trending。
 * trend 是「为什么排在这儿」的可解释分量，前端 tooltip 直接读，
 * 所以三个字段都是契约的一部分而不是可选装饰。
 */
export const RankTrendingResponse = z.looseObject({
  hits: z.array(
    z.object({
      site: SitePayload,
      trend: z.object({
        visits: z.number(),
        trendScore: z.number(),
        lastVisitedAt: z.number().nullable(),
      }),
    }),
  ),
  /**
   * 上次热度重算时刻（epoch 毫秒）：读 `recompute_rank` 事件流的
   * MAX(created_at)。无事件行时为 null，不编造时间。
   */
  recomputedAt: z.number().nullable(),
});

/** GET /api/rank/new：只带站点，没有热度分量 */
export const RankNewResponse = z.looseObject({
  hits: z.array(z.object({ site: SitePayload })),
});

/* ------------------------------------------------------------------ *
 * 全网热榜 + 每日简报（热榜管道缓存只读；简报按天落库）
 * ------------------------------------------------------------------ */

const HotlistItemPayload = z.looseObject({
  rank: z.number().int(),
  title: z.string(),
  url: z.string(),
  hotValue: z.number().nullable(),
  hotLabel: z.string().nullable(),
});

/**
 * GET /api/hotlist：全源热榜缓存。
 * status 如实区分 ok / stale（最近一次失败、下发上次缓存）/ empty（还没抓到过）/
 * expired（缓存 ≥48h 或未来戳，条目已下架只留 fetchedAt/homeUrl），
 * fetchedAt 是该源缓存的真实抓取时间；generatedAt 只计未过期源（全过期 null），
 * oldestFetchedAt 为全部源最旧抓取时刻；uncovered 是逐源核查后登记的未覆盖源与原因。
 */
export const HotlistResponse = z.looseObject({
  ok: z.literal(true),
  generatedAt: z.number().nullable(),
  oldestFetchedAt: z.number().nullable().optional(),
  sources: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      homeUrl: z.string(),
      status: z.enum(["ok", "stale", "empty", "expired"]),
      fetchedAt: z.number().nullable(),
      items: z.array(HotlistItemPayload),
    }),
  ),
  uncovered: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      homeUrl: z.string(),
      reason: z.string(),
    }),
  ),
});

const BriefHotPickPayload = HotlistItemPayload.extend({
  source: z.string(),
  sourceName: z.string(),
  fetchedAt: z.number(),
});

const BriefNewSitePayload = z.looseObject({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  description: z.string().nullable(),
  createdAt: z.number(),
  addedOn: z.string(),
});

const BriefWatchItemPayload = z.looseObject({
  key: z.string(),
  title: z.string(),
  platformTitle: z.string(),
  playUrl: z.string(),
  episode: z.number().int(),
  priority: z.enum(["high", "normal"]),
});

/**
 * GET /api/brief/today：今日简报。
 * watch 是唯一的用户维度段：无可信身份时为 null（通用版），有身份时
 * 按其追剧清单现算 due（到更新日）/ check（节奏未标注、只提示去看看）
 * / premieringToday（U-377：预约态的剧预计今天开播，平台待确认）。
 */
export const BriefTodayResponse = z.looseObject({
  ok: z.literal(true),
  date: z.string(),
  isToday: z.boolean(),
  generatedAt: z.number(),
  opening: z.string(),
  openingMode: z.enum(["ai", "template"]),
  hotPicks: z.array(BriefHotPickPayload),
  newSitesScope: z.enum(["today", "recent"]),
  newSites: z.array(BriefNewSitePayload),
  watch: z
    .looseObject({
      due: z.array(BriefWatchItemPayload),
      check: z.array(BriefWatchItemPayload),
      premieringToday: z.array(BriefWatchItemPayload),
    })
    .nullable(),
});

/**
 * GET /api/brief/history：历史简报时间线（契约 SPEC-brief-history-contract-2026-12-02.md §1）。
 * days 是 daily_briefs 的当天快照，不做时区换算、不重算 payload；
 * hasMore 由「取 limit+1 条」判定，不额外 COUNT。
 */
export const BriefHistoryResponse = z.looseObject({
  ok: z.literal(true),
  days: z.array(z.looseObject({
    date: z.string(),
    generatedAt: z.number(),
    opening: z.string(),
    openingMode: z.enum(["ai", "template"]),
    newSites: z.array(BriefNewSitePayload),
    newSitesScope: z.enum(["today", "recent"]),
    hotPicks: z.array(BriefHotPickPayload),
  })),
  hasMore: z.boolean(),
});

/**
 * GET /api/drama/calendar：短剧开播日历（快照只读）。
 * status 如实区分 ok / stale（最近一次失败、下发上次成功快照）/ empty（还没抓到过）；
 * days 只含未来 14 天，monthPending 只含“仅精确到月”的条目，expired 是
 * 预计日期已过、档期未兑现的条目（不静默删除）；全部日期都是平台方“预计”，
 * 以官方为准——前端必须在顶部写明这一点。scheduleConflicts 是待播 vs
 * 退榜冲突仲裁（明确未来档期为准），delayed 是退榜后档期已超期（滞后 1~2
 * 个月）的剧、不进“刚开播”；recentlyDropped 只留远期 2 个月内的去重结果。
 */
export const DramaCalendarResponse = z.looseObject({
  ok: z.literal(true),
  status: z.enum(["ok", "stale", "empty"]),
  fetchedAt: z.number().nullable(),
  sourceDateModified: z.string().nullable(),
  sourceName: z.string(),
  sourceUrl: z.string(),
  lastError: z.string().nullable(),
  days: z.array(
    z.looseObject({
      date: z.string(),
      label: z.string(),
      items: z.array(
        z.looseObject({
          title: z.string(),
          premiereDate: z.string(),
          reservations: z.number().nullable(),
          rawLabel: z.string(),
        }),
      ),
    }),
  ),
  monthPending: z.array(
    z.looseObject({
      month: z.number().int(),
      label: z.string(),
      overdue: z.boolean(),
      // 档期状态：overdue 时为 delayed（滞后 1~2 个月的当年超期），其余 upcoming。
      status: z.enum(["upcoming", "delayed"]),
      items: z.array(
        z.looseObject({
          title: z.string(),
          reservations: z.number().nullable(),
          rawLabel: z.string(),
        }),
      ),
    }),
  ),
  expired: z.array(
    z.looseObject({
      title: z.string(),
      premiereDate: z.string(),
      reservations: z.number().nullable(),
      rawLabel: z.string(),
    }),
  ),
  recentlyDropped: z.array(
    z.looseObject({
      title: z.string(),
      lastLabel: z.string().nullable(),
      lastDate: z.string().nullable(),
      at: z.number(),
    }),
  ),
  // 待播 vs 退榜冲突仲裁：同一 IP 两边写法不同时，以明确未来档期为准。
  scheduleConflicts: z.array(
    z.looseObject({
      title: z.string(),
      resolution: z.string(),
    }),
  ),
  // 退榜后档期已超期（滞后 1~2 个月）的剧：不进“刚开播”，转延期。
  delayed: z.array(
    z.looseObject({
      title: z.string(),
      // 预计年月（YYYY-MM，滑动窗口规则推断出的年份）。
      expectedMonth: z.string(),
      lastLabel: z.string().nullable(),
    }),
  ),
  recentChanges: z.array(
    z.looseObject({
      title: z.string(),
      from: z.string().nullable(),
      to: z.string().nullable(),
      at: z.number(),
    }),
  ),
});

/**
 * GET /api/drama/rankings：短剧真榜单（快照只读）。
 * 三榜（热播 / 热搜 / 收藏）各前 30 部；status 如实区分 ok / stale
 * （最近一次失败、下发上一日快照）/ empty（还没抓到过）；数字缺失留 null，
 * 绝不编热度；榜单与数字全部来自搜短剧公开榜单页。
 */
export const DramaRankingsResponse = z.looseObject({
  ok: z.literal(true),
  status: z.enum(["ok", "stale", "empty"]),
  fetchedAt: z.number().nullable(),
  lists: z.array(
    z.looseObject({
      kind: z.enum(["rebo", "reso", "shoucang"]),
      label: z.string(),
      sourceUrl: z.string(),
      sourceName: z.string(),
      fetchedAt: z.number().nullable(),
      sourceDateModified: z.string().nullable(),
      status: z.enum(["ok", "stale", "empty"]),
      lastError: z.string().nullable(),
      droppedTitles: z.number().int(),
      entries: z.array(
        z.looseObject({
          rank: z.number().int(),
          title: z.string(),
          key: z.string(),
          detailUrl: z.string(),
          metric: z.number().nullable(),
          metricLabel: z.string().nullable(),
          rating: z.number().nullable(),
          favorites: z.number().nullable(),
          shares: z.number().nullable(),
          likes: z.number().nullable(),
          totalEpisodes: z.number().int().nullable(),
          genre: z.string().nullable(),
          actors: z.array(z.string()),
        }),
      ),
    }),
  ),
});

/**
 * GET /api/me/drama-check-states：当前登录用户的短剧新集检查状态。
 * 只读 drama_check_states（服务端每天为关注者查到的最新集数）；
 * 匿名身份返空数组；无记录返空数组。
 */
export const DramaCheckStatesResponse = z.looseObject({
  ok: z.literal(true),
  states: z.array(
    z.looseObject({
      dramaKey: z.string(),
      latestEpisode: z.number().int().nullable(),
      lastCheckedAt: z.number(),
      lastError: z.string().nullable(),
    }),
  ),
});
