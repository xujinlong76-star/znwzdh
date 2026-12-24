/**
 * 全网热榜 + 每日简报只读接口：
 *  - GET /api/hotlist        全源热榜缓存（标题+链接+热度+来源+时间）
 *  - GET /api/brief/today    今日简报（公共版落库缓存；在追提醒按身份现算）
 *
 * 口径：
 *  - 前端只读缓存：抓取由 hotlist_refresh 任务低频完成，源站挂了不拖垮
 *    页面——失败源继续下发上次成功条目并标 stale，时间如实透传；
 *  - 未覆盖的源（快手）也下发（带原因），让「为什么没有快手」在
 *    页面上有据可查，而不是悄悄缺席；
 *  - 简报按天生成一次并落库，不是每次访问现算；?date= 可回看往期，
 *    往期不存在就如实 404，不拿今天的冒充。
 */
import type { FastifyPluginAsync } from "fastify";
import type { AppContext } from "../context.ts";
import { HOTLIST_SOURCES } from "../hotlist/sources.ts";
import {
  briefDateKey,
  getOrGenerateTodayBrief,
  watchSectionForUser,
  type BriefPayload,
} from "../brief/brief.ts";
import { badRequest, identityTrusted, notFound, requestIdentityOf, resolveCanonicalIdentity } from "./shared.ts";

/** 同一天的并发首访只生成一次（落库后都走缓存） */
const inflight = new Map<string, Promise<unknown>>();

/**
 * 48h 过期派生态（线137 brief §1A）：过期只看 fetchedAt 年龄不看 status
 * ——刷新任务整体停滞时源状态仍是 ok，旧榜单照样冒充今日热榜。
 * ≥48h 或未来戳 >10min（时钟异常）派生 expired 并清空 items 下发，
 * 保留 fetchedAt/homeUrl 供前端明示与官方入口；fetchedAt 空/无效维持
 * empty 不编造。前端 relative-time 同口径纯年龄复判（双层纵深）。
 */
const HOTLIST_EXPIRED_MS = 48 * 60 * 60_000;
const HOTLIST_FUTURE_SKEW_MS = 10 * 60_000;

function isHotlistExpired(fetchedAt: number | null, now: number): boolean {
  if (fetchedAt == null || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return false;
  return now - fetchedAt >= HOTLIST_EXPIRED_MS || fetchedAt - now > HOTLIST_FUTURE_SKEW_MS;
}

/** YYYY-MM-DD 且为真实日历日期（2026-02-30 这类不存在的日期不算合法）。 */
function isRealDateKey(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

// 注册热榜路由：GET /api/hotlist、/api/brief/history 与 /api/brief/today（公开）
export const hotlistRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  app.get(
    "/api/hotlist",
    { config: { scope: "public", cache: { maxAge: 300, etag: true } } },
    async () => {
      const [states, entries] = await Promise.all([
        ctx.repo.listHotlistSources(),
        ctx.repo.listAllHotlistEntries(),
      ]);
      // 空缓存首访自愈（58q8 ①）：一源条目都没有（新部署/缓存被清）时，
      // 后台入队一轮 hotlist_refresh 立即补抓，而不是干等每小时的排期；
      // 本次响应仍如实下发 empty 状态（不拿空榜冒充数据），下一次请求
      // 就能读到刷新结果。enqueueJobIfAbsent 按 kind 去重，并发首访只入一条。
      if (entries.length === 0) {
        void ctx.repo.enqueueJobIfAbsent("hotlist_refresh", { trigger: "hotlist-empty-cache" }).catch(() => {
          // 入队失败不阻断读路径：排期任务仍会按小时补抓，页面如实展示 empty。
        });
      }
      const stateById = new Map(states.map((s) => [s.source, s]));
      const itemsBySource = new Map<string, typeof entries>();
      for (const entry of entries) {
        const list = itemsBySource.get(entry.source) ?? [];
        list.push(entry);
        itemsBySource.set(entry.source, list);
      }
      const now = Date.now();
      const sources = HOTLIST_SOURCES.filter((def) => def.covered).map((def) => {
        const state = stateById.get(def.id);
        const items = itemsBySource.get(def.id) ?? [];
        const fetchedAt = items[0]?.fetchedAt ?? state?.lastOkAt ?? null;
        const expired = isHotlistExpired(fetchedAt, now);
        return {
          id: def.id,
          name: def.name,
          homeUrl: def.homeUrl,
          // ok = 最近一次抓取成功；stale = 最近一次失败、下发的是上次缓存；
          // empty = 还没抓到过；expired = 缓存 ≥48h/未来戳，条目已下架
          status: expired
            ? ("expired" as const)
            : items.length === 0
              ? ("empty" as const)
              : state?.status === "failed"
                ? ("stale" as const)
                : ("ok" as const),
          fetchedAt,
          items: expired
            ? []
            : items.map((item) => ({
                rank: item.rank,
                title: item.title,
                url: item.url,
                hotValue: item.hotValue,
                hotLabel: item.hotLabel,
              })),
        };
      });
      // generatedAt 只计未过期源的 lastOkAt（全过期 null，不拿旧时间冒充
      // 最近成功）；oldestFetchedAt 为全部源最旧抓取时刻（字段只增）。
      const freshLastOkAts = sources
        .filter((s) => s.status !== "expired")
        .map((s) => stateById.get(s.id)?.lastOkAt ?? 0)
        .filter((n) => n > 0);
      const fetchedAts = sources
        .map((s) => s.fetchedAt)
        .filter((n): n is number => n != null && Number.isFinite(n) && n > 0);
      return {
        ok: true,
        generatedAt: freshLastOkAts.length > 0 ? Math.max(...freshLastOkAts) : null,
        oldestFetchedAt: fetchedAts.length > 0 ? Math.min(...fetchedAts) : null,
        sources,
        uncovered: HOTLIST_SOURCES.filter((def) => !def.covered).map((def) => ({
          id: def.id,
          name: def.name,
          homeUrl: def.homeUrl,
          reason: def.uncoveredReason ?? "",
        })),
      };
    },
  );

  /**
   * 历史简报时间线（契约 SPEC-brief-history-contract-2026-12-02）。
   * 只读 daily_briefs 快照，不查 hotlist_entries、不重组 payload（历史=当天快照）。
   */
  app.get(
    "/api/brief/history",
    { config: { scope: "public" } },
    async (req, reply) => {
      const query = (req.query ?? {}) as Record<string, string>;
      const rawLimit = Number(query.limit);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(60, Math.floor(rawLimit))) : 14;
      const beforeDate = typeof query.beforeDate === "string" && query.beforeDate
        ? query.beforeDate
        : undefined;
      if (beforeDate && !isRealDateKey(beforeDate)) {
        return badRequest(reply, "beforeDate 格式无效（应为 YYYY-MM-DD）");
      }
      const rows = await ctx.repo.listDailyBriefs({ limit: limit + 1, beforeDate });
      const hasMore = rows.length > limit;
      const days = rows.slice(0, limit).map((row) => {
        let payload: Record<string, unknown> = {};
        try { payload = JSON.parse(row.payload) as Record<string, unknown>; } catch { /* 脏 payload 按空摘要 */ }
        return {
          date: row.date,
          generatedAt: row.generatedAt,
          opening: row.opening,
          openingMode: row.openingMode,
          newSites: payload.newSites ?? [],
          newSitesScope: payload.newSitesScope ?? "recent",
          hotPicks: payload.hotPicks ?? [],
        };
      });
      return { ok: true, days, hasMore };
    },
  );

  app.get(
    "/api/brief/today",
    { config: { scope: "public" } },
    async (req, reply) => {
      const now = new Date();
      const query = (req.query ?? {}) as Record<string, string>;
      // date 参数给了就必须合法：非法日期如实 400，
      // 不静默回退今日简报让调用方以为拿到了那天的简报（L12）。
      if (typeof query.date === "string" && query.date && !isRealDateKey(query.date)) {
        return badRequest(reply, "date 格式无效（应为 YYYY-MM-DD）");
      }
      const requestedDate = typeof query.date === "string" && query.date ? query.date : null;
      const today = briefDateKey(now.getTime());

      let brief: { date: string; generatedAt: number; opening: string; openingMode: "ai" | "template"; payload: BriefPayload };
      if (requestedDate && requestedDate !== today) {
        const stored = await ctx.repo.getDailyBrief(requestedDate);
        if (!stored) return notFound(reply, `这一天还没有简报：${requestedDate}`);
        // 往期 payload 损坏（半写/手工改库/迁移残留）时裸 JSON.parse 会让该日
        // 永久 500；与历史时间线同口径降级为空摘要。往期是当天快照，
        // 不照搬今日分支的重组自愈——重组等于伪造历史。
        let payload: BriefPayload;
        try {
          payload = JSON.parse(stored.payload) as BriefPayload;
          if (!payload || !Array.isArray(payload.hotPicks) || !Array.isArray(payload.newSites)) {
            throw new Error("payload 形状损坏");
          }
        } catch {
          console.warn("[brief] 往期简报 payload 损坏，按空摘要返回", { date: requestedDate });
          payload = { date: stored.date, hotPicks: [], newSitesScope: "recent", newSites: [] };
        }
        brief = {
          date: stored.date,
          generatedAt: stored.generatedAt,
          opening: stored.opening,
          openingMode: stored.openingMode,
          payload,
        };
      } else {
        const key = `brief:${today}`;
        let pending = inflight.get(key) as Promise<typeof brief> | undefined;
        if (!pending) {
          pending = getOrGenerateTodayBrief(ctx, { now });
          inflight.set(key, pending);
          void pending.finally(() => inflight.delete(key)).catch(() => {
            // 失败已在主链路处理：这里只防第二个未处理 rejection。
          });
        }
        brief = await pending;
      }

      // 在追提醒是唯一的用户维度内容：有可信身份才现算，无身份给通用版（watch=null）。
      // 往期简报不附今日 watch：快照是那天的、提醒是今天现算的，混装会让
      // 按日期回看的消费者把今日提醒记到往期头上。
      let watch = null;
      if (brief.date === today && identityTrusted(ctx, req as never)) {
        const rawIdentity = requestIdentityOf(req as never);
        if (rawIdentity) {
          const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
          watch = await watchSectionForUser(ctx, identity, now).catch(() => {
            // 可选读取：读不到按缺省值处理，调用方已处理空值。
            return null;
          });
        }
      }

      return {
        ok: true,
        date: brief.date,
        isToday: brief.date === today,
        generatedAt: brief.generatedAt,
        opening: brief.opening,
        openingMode: brief.openingMode,
        hotPicks: brief.payload.hotPicks,
        newSitesScope: brief.payload.newSitesScope,
        newSites: brief.payload.newSites,
        watch,
      };
    },
  );
};
