/**
 * 目录域工具：类目 / 标签 / 统计 / 热度榜。均为只读。
 */
import { CONTROLLED_FACETS } from "@navhub/core";
import {
  GetTrendingInput,
  GetHotlistInput,
  GetTodayBriefInput,
  ListCategoriesInput,
  ListCollectionsInput,
  GetCollectionInput,
  ListTagsInput,
  ListFacetsInput,
  requireScope,
  type ToolContext,
} from "../tools.ts";
import { ok, fail, type Handler, type HandlerDeps } from "./shared.ts";

/** Asia/Shanghai 日期键（无夏令时）：与 brief.ts:28-38 同口径，MCP 不依赖 apps/api 实现 */
const shanghaiDateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
// 按 Asia/Shanghai 时区把时间戳格式化为 YYYY-MM-DD 日期键。
function briefDateKeyOf(ts: number): string {
  return shanghaiDateFmt.format(new Date(ts));
}

export const catalogHandlers = {
// 列受控分面定义与各分面取值统计。
  async list_facets(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = ListFacetsInput.parse(args ?? {});
    const summary = await ctx.repo.listFacetsSummary({
      categoryId: input.categoryId,
      tag: input.tag,
    });
    return ok({
      definitions: CONTROLLED_FACETS,
      facets: summary,
    });
  },

// 列类目；要计数时一条 GROUP BY 出各类的未删站点数。
  async list_categories(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = ListCategoriesInput.parse(args ?? {});
    const cats = await ctx.repo.listCategories();
    if (!input.includeCounts) return ok(cats);
    // 一条 GROUP BY 出计数。原先是 listSites()（默认 limit=100）再在 JS 里数：
    // 库超过 100 条时每个类目的 siteCount 都被截断（报告出来的数是假的），
    // 而且为"数个数"把整行连标签/分面关联子查询一起拉回来。口径与 listSites
    // 保持一致：软删站点不计。
    const countRows = await ctx.repo.raw(
      "SELECT category_id AS cid, COUNT(*) AS n FROM sites WHERE deleted_at IS NULL GROUP BY category_id",
    );
    const counts = new Map<string, number>();
    for (const r of countRows) counts.set(String(r.cid), Number(r.n));
    return ok(cats.map((c) => ({ ...c, siteCount: counts.get(c.id) ?? 0 })));
  },

// 返回仓储统计与宿主能力清单。
  async get_stats(deps: HandlerDeps, _args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    return ok({ ...(await ctx.repo.stats()), capabilities: ctx.capabilities });
  },

// 返回热度榜：按趋势分排序，附 7 日访问量与趋势分。
  async get_trending(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = GetTrendingInput.parse(args ?? {});
    const sites = await ctx.repo.hotSites(input.limit);
    return ok({
      count: sites.length,
      // 带热度分量，Agent 可以解释「为什么排这儿」
      results: sites.map((s, i) => ({
        rank: i + 1,
        title: s.title,
        url: s.url,
        description: s.description,
        tags: s.tags,
        visits7d: s.visitCount ?? 0,
        trendScore: s.trendScore ?? 0,
      })),
    });
  },

// 列标签及使用计数，按 minCount 过滤、按 limit 截断。
  async list_tags(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = ListTagsInput.parse(args ?? {});
    const all = await ctx.repo.listTagsWithCounts(input.minCount);
    return ok({ count: Math.min(all.length, input.limit), tags: all.slice(0, input.limit) });
  },

  /**
   * 精选专题（合集）。管理端能 CRUD，但此前没有任何 Agent 侧的读入口 ——
   * 「有哪些专题推荐」只能靠人去看网页。默认只返回启用中的专题。
   */
  async list_collections(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = ListCollectionsInput.parse(args ?? {});
    const collections = await ctx.repo.listCollections(!input.all);
    return ok({ count: collections.length, collections });
  },

  /**
   * 读取单个专题详情（含条目与推荐理由）。
   */
  async get_collection(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = GetCollectionInput.parse(args ?? {});
    const collection = await ctx.repo.getCollectionBySlug(input.slug);
    if (!collection) {
      return fail("专题不存在: " + input.slug);
    }
    const sites = await ctx.repo.listCollectionSites(input.slug);
    return ok({ collection, count: sites.length, sites });
  },

  /**
   * 全网热榜流（对齐 GET /api/hotlist）：纯读仓储，不发任何网络请求。
   * 空结果 / 抓取失败按 REST 口径降级标注，不编造条目。
   */
  async get_hotlist(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = GetHotlistInput.parse(args ?? {});
    const [states, entries] = await Promise.all([
      ctx.repo.listHotlistSources(),
      ctx.repo.listAllHotlistEntries(),
    ]);
    const stateBySource = new Map(states.map((s) => [s.source, s]));
    const bySource = new Map<string, typeof entries>();
    for (const e of entries) {
      const list = bySource.get(e.source) ?? [];
      list.push(e);
      bySource.set(e.source, list);
    }
    const sources = states.filter((st) => !input.source || st.source === input.source).map((st) => {
      const items = (bySource.get(st.source) ?? []).slice(0, input.limit);
      return {
        id: st.source,
        status: st.status === "failed" ? "stale" : items.length === 0 ? "empty" : "ok",
        fetchedAt: items[0]?.fetchedAt ?? st.lastOkAt ?? null,
        items: items.map((it) => ({ rank: it.rank, title: it.title, url: it.url, hotValue: it.hotValue, hotLabel: it.hotLabel })),
      };
    });
    const degraded = sources.length === 0 || sources.every((s) => s.status !== "ok");
    return ok({ ok: true, count: sources.length, sources, degraded });
  },

  /**
   * 当日/指定日简报：纯只读。当天尚未生成时回退到最近一份并如实标注 isToday=false，
   * 不调用 getOrGenerateTodayBrief（那会写库，违反只读工具纪律）。
   */
  async get_today_brief(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = GetTodayBriefInput.parse(args ?? {});
    const today = briefDateKeyOf(Date.now());
    const date = input.date ?? today;
    let brief = await ctx.repo.getDailyBrief(date);
    let degraded = false;
    if (!brief && !input.date) {
      brief = await ctx.repo.getLatestDailyBrief();
      degraded = Boolean(brief); // 有最近一份但不是今天：如实标注降级
    }
    if (!brief) return fail("这一天还没有简报：" + date);
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(brief.payload) as Record<string, unknown>; } catch { /* 脏 payload 按空处理 */ }
    return ok({
      ok: true,
      date: brief.date,
      isToday: brief.date === today,
      degraded,
      generatedAt: brief.generatedAt,
      opening: brief.opening,
      openingMode: brief.openingMode,
      hotPicks: payload.hotPicks ?? [],
      newSitesScope: payload.newSitesScope ?? null,
      newSites: payload.newSites ?? [],
    });
  },
} satisfies Record<string, Handler>;
