/**
 * 搜索（全站核心高频路径）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { MAX_SEARCH_QUERY_LENGTH } from "@navhub/core";
import { slugify } from "@navhub/store";
import { recordSearchChannels, recordSearchSuggestionsDegraded, recordSearchWriteFailure } from "../metrics.ts";
import { refreshUserProfile } from "../profile-service.ts";
import { badRequest, clampFacets, FACET_MAX_JSON_LENGTH, identityTrusted, requestIdentityOf } from "./shared.ts";

import { z } from "zod";
import type { AppContext } from "../context.ts";

/**
 * 搜索响应的缓存键必须包含的字段（写进 `Vary`，见 server.ts 的 CachePolicy.vary）。
 *
 * 为什么搜索特别需要：`/api/search` 是全站唯一「响应内容按身份变化、却允许被缓存 20 秒」的
 * 公开 GET —— 命中个性化时（`personalize` 来自 user_profiles 的类目/标签/收藏/访问）
 * 甲与乙的排序不同。身份可以只走 Header（web 端经 hub 代理就是 `X-Navhub-Anon-Id` + 签名头，
 * 扩展与脚本可带 `Authorization`），Header 不改变 URL ⇒ 不声明 Vary 时，同一浏览器上
 * 「登录前 / 登录后」或「甲 / 乙」搜同一个词会直接复用彼此的个性化结果，服务端毫无察觉。
 * query 里的 `userId/anonId` 会改变 URL，天然分键，不必列进来。
 */
const SEARCH_VARY = ["x-navhub-anon-id", "x-navhub-user-id", "authorization", "cookie"];

/**
 * 搜索命中站点对象的公开形态：剥掉巡检内部字段 `health.error` /
 * `health.redirectTo`。
 *
 * 与 web 侧 data-loader.ts 的公开载荷白名单同口径（2026-12-12 深测登记）：
 * error 是 BOT_BLOCKED 等判定长文、redirectTo 是巡检跟随到的最终地址，
 * 都是巡检内部事实；搜索 UI 消费方只读 ok/httpStatus/latencyMs/
 * lastCheckedAt（及 site-health 的 consecutiveFailures），无人读这两串。
 * 此前命中站点原样透传，等于把内部诊断串下发给每个访客，还白占载荷。
 * 只剥这两键、其余字段原样保留，避免误伤展示层对站点对象的其它消费；
 * 详情/对比等其它端点的站点形态不在本函数范围内，不受影响。
 */
function publicSearchSite<T extends { health?: object }>(site: T | null): T | null {
  const health = site?.health as Record<string, unknown> | undefined;
  if (!site || !health || (!("error" in health) && !("redirectTo" in health))) return site;
  const { error: _error, redirectTo: _redirectTo, ...publicHealth } = health;
  return { ...site, health: publicHealth };
}

// 注册搜索路由：GET /api/search（公开，限流 + 缓存）
export const searchRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* -------------------------------- 搜索 -------------------------------- */

  const searchBody = z.object({
    q: z.string().max(MAX_SEARCH_QUERY_LENGTH).default(""),
    categoryId: z.string().max(64).optional(),
    // 标签页 / og 图直接传 tag=<slug>：SearchQuery 只有单数 tag，
    // 缺这一项时 zod 静默剥掉，标签页会退化成「全站前 100 条」。
    tag: z.string().max(40).optional(),
    tags: z
      .union([z.array(z.string().max(40)).max(20), z.string().max(400)])
      .optional()
      .transform((v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 20) : v)),
    status: z.enum(["active", "pending", "broken", "archived"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    // offset 两层上限（A-09 + #631 合并口径）：zod 硬上限 10000 只给浏览
    // 模式（空 q + categoryId/tag/tags，大分类深翻页不是相关性检索）；
    // 关键词检索与无作用域空 q 守 5000（见下方 superRefine）——2026-12-12
    // 手机端复测 AI 工具聚合 1284 站在旧 1000 上限下 264 站翻页不可达，
    // browse 是 SQL LIMIT/OFFSET 下推、关键词通道 recall 有 500 封顶，
    // 深翻页成本有界。前端常量 SEARCH_MAX_OFFSET=5000（搜索页）与
    // CATEGORY_PAGE_SEARCH_MAX_OFFSET=10000（分类浏览）须与此同步。
    offset: z.coerce.number().int().min(0).max(10000).optional(),
    mode: z.enum(["hybrid", "keyword", "semantic"]).optional(),
    // 对象形态（POST body / qs）与整段 JSON 字符串（GET query；Fastify 默认
    // query parser 不解析 facets[pricing] 的方括号嵌套）都收，预算由 clampFacets 统一。
    facets: z
      .union([
        z.record(z.string(), z.union([z.array(z.string()), z.string()])),
        z.string().max(FACET_MAX_JSON_LENGTH),
      ])
      .optional(),
    userId: z.string().max(64).optional(),
    anonId: z.string().max(64).optional(),
    /**
     * 不自动纠正（nocorrect=1）：前端「不是这个？搜原来的」回退用。
     * 关闭后零结果只走 didYouMean 建议，不自动重跑纠正后的查询；
     * 参数本身进 query 串，天然与纠正后的请求分缓存键，不污染缓存。
     *
     * 显式解析：只有 "1" / "true"（POST body 里也可传布尔 true）才 disable；
     * 其余值一律视为不 disable——z.coerce.boolean() 会把 "0"/"false"
     * 也算成 true（Boolean("0") === true），nocorrect=0 反而关了纠正。
     */
    nocorrect: z
      .union([z.boolean(), z.string()])
      .optional()
      .transform((v) => v === true || v === "1" || v === "true"),
    /**
     * 内部补查不记账（record=0，D1#7 推荐口径）：/search 页补取 broken
     * 分区是同一次用户搜索的内部补查，不应再记 search/zero_result/历史
     * （此前双记翻倍热词、active 零结果但 broken 有命中仍记零结果）。
     * 显式 opt-out 只抑制记账，不改变结果；与 HEAD 探活同口径。
     */
    record: z
      .union([z.boolean(), z.string()])
      .optional()
      .transform((v) => !(v === false || v === "0" || v === "false")),
    personalize: z.object({
      topCategories: z.array(z.string()).max(50).optional(),
      topTags: z.array(z.string()).max(100).optional(),
      visitedSiteIds: z.array(z.string()).max(200).optional(),
      // 与 core 的 PersonalizationSignals 同形：schema 少一个字段，zod 会把它静默剥掉，
      // 画像侧「收藏站点参与重排」（T17）就永远进不了排序器。
      favoriteSiteIds: z.array(z.string()).max(200).optional(),
    }).optional(),
  }).superRefine((v, ctx) => {
    // A-09 + #631：offset>5000 只给浏览模式（空 q 且带 categoryId/tag/tags，
    // 上限 10000）；关键词检索与无作用域空 q offset>5000 拒绝。
    const offset = v.offset ?? 0;
    if (offset <= 5000) return;
    const browse = !v.q.trim() && Boolean(v.categoryId || v.tag || (v.tags && v.tags.length > 0));
    if (!browse) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["offset"], message: "关键词检索 offset 上限 5000" });
    }
  });

  /**
   * 搜索框热词（W4-0622-1 收尾③）：/search 空态的「大家都在搜」chips 数据源。
   *
   * 与零结果页 `popular` 同口径（见 runSearch 零结果分支）：`suggestableTopQueries`
   * （180 天、过取 30，自带 ≥2 身份 / ≥2 行 / 形状闸）再排除零结果词，取前 8。
   * 只读、无身份、无写入：本次请求不记事件，`before: snapshotAt` 也不需要——
   * 本端点不写事件，不存在「自己灌榜」回路。读失败降级为空数组 + 降级计数，
   * 不 5xx（chips 是附加信息，缺了比整页报错好；与 runSearch 建议读侧同哲学）。
   */
  // 进程内短 TTL 缓存 + 并发去重（60s）：/api/search/hotwords 与零结果建议每次都扫 180 天 events，
  // 生产环境缓存快照避免高频请求反复全表聚合引发 SQLite 磁盘 I/O 抖动；测试与同步写模式绕过。
  const SUGGEST_CACHE_TTL_MS = 60_000;
  type SuggestTop = Awaited<ReturnType<typeof ctx.repo.suggestableTopQueries>>;
  type SuggestZero = Awaited<ReturnType<typeof ctx.repo.zeroResultQueries>>;
  let suggestCache: { at: number; top: SuggestTop; zero: SuggestZero } | null = null;
  let suggestInflight: Promise<{ topRead: PromiseSettledResult<SuggestTop>; zeroRead: PromiseSettledResult<SuggestZero> }> | null = null;

  async function readSuggestLists(before?: number): Promise<{
    topRead: PromiseSettledResult<SuggestTop>;
    zeroRead: PromiseSettledResult<SuggestZero>;
  }> {
    const bypass = process.env.NODE_ENV === "test" || process.env.NAVHUB_SYNC_SEARCH_WRITES === "1";
    if (!bypass) {
      const now = Date.now();
      if (
        suggestCache &&
        now - suggestCache.at < SUGGEST_CACHE_TTL_MS &&
        (before === undefined || suggestCache.at < before)
      ) {
        return {
          topRead: { status: "fulfilled", value: suggestCache.top },
          zeroRead: { status: "fulfilled", value: suggestCache.zero },
        };
      }
      if (suggestInflight) {
        return suggestInflight;
      }
    }
    const reqAt = Date.now();
    const run = Promise.allSettled([
      ctx.repo.suggestableTopQueries(180, 30, before !== undefined ? { before } : {}),
      ctx.repo.zeroResultQueries(180, 30),
    ]).then(([topRead, zeroRead]) => {
      if (!bypass && topRead.status === "fulfilled" && zeroRead.status === "fulfilled") {
        suggestCache = { at: reqAt, top: topRead.value, zero: zeroRead.value };
      }
      return { topRead, zeroRead };
    });
    if (bypass) return run;
    suggestInflight = run.finally(() => {
      suggestInflight = null;
    });
    return suggestInflight;
  }

  app.get("/api/search/hotwords", { config: { rateLimit: { max: 120, timeWindow: "1 minute" }, cache: { maxAge: 60, etag: true } } }, async () => {
    const { topRead, zeroRead } = await readSuggestLists();
    const degraded = topRead.status === "rejected" || zeroRead.status === "rejected";
    if (degraded) {
      recordSearchSuggestionsDegraded();
    }
    const top = topRead.status === "fulfilled" ? topRead.value : [];
    const zero = zeroRead.status === "fulfilled" ? zeroRead.value : [];
    const zeroSet = new Set(zero.map((z) => z.query));
    const hotwords = top.filter((t) => !zeroSet.has(t.query)).slice(0, 8).map((t) => t.query);
    return { hotwords, ...(degraded ? { suggestionsDegraded: true } : {}) };
  });

  // 刻意不加 sharedMaxAge：响应按身份个性化排序，且每次请求有
  // recordEvent / 搜索历史写入副作用——进共享缓存既串人又吞记账。
  app.get("/api/search", { config: { rateLimit: { max: 600, timeWindow: "1 minute" }, cache: { maxAge: 20, etag: true, vary: SEARCH_VARY } } }, async (req, reply) => {
    const parsed = searchBody.safeParse(req.query ?? {});
    if (!parsed.success) return badRequest(reply, "参数无效", parsed.error.issues);
    const facetFilter = clampFacets(parsed.data.facets);
    if (facetFilter.error) return badRequest(reply, "参数无效", facetFilter.error);
    return runSearch(parsed.data, facetFilter.facets, req);
  });

  app.post("/api/search", { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const parsed = searchBody.safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(reply, "参数无效", parsed.error.issues);
    const facetFilter = clampFacets(parsed.data.facets);
    if (facetFilter.error) return badRequest(reply, "参数无效", facetFilter.error);
    return runSearch(parsed.data, facetFilter.facets, req);
  });

  // 执行一次搜索：全文检索 + 过滤 + 排序，榜单读取请求开头快照（本次写入不进榜）
  async function runSearch(
    input: z.infer<typeof searchBody>,
    facets?: Record<string, string[]>,
    req?: FastifyRequest,
  ) {
    /**
     * 榜单读取快照：本次请求**开头**的时刻。
     *
     * 下面先 `recordEvent("search")` 再读热榜（`:183` 与 `:202` 的顺序），所以按原样读
     * 就会把「这一次输入」算进「大家都在搜」——面板 200ms 防抖意味着同一串字在一分钟内
     * 能把自己灌成榜首。用请求开头的时刻做**不含上界**，本次写入（created_at ≥ 快照）
     * 一律不进本次榜单；同毫秒的并发写入也会被排除，这是有意的偏向：宁可漏一条也不喂自己。
     */
    const snapshotAt = Date.now();

    /**
     * 请求的有效身份：**一个** identity 同时服务个性化、搜索历史与事件归属。
     *
     * 取法：requestIdentityOf（与 preValidation 验签同一条 identityOf 链路：
     * 用户级令牌 owner 优先，其次 Header→Query→Body）。不能再用
     * `input.userId ?? input.anonId`：那只看 Body/Query，带签名 Header 或持票的
     * 调用方会被 Body 里的自称顶掉——同一次请求「按 A 的画像重排、把行为记进
     * B 的可删除列」，而只带 Header 的调用方则完全拿不到个性化。
     * 没有 req 的内部调用才退回入参。
     *
     * 闸门：与事件归属同一条 identityTrusted。鉴权模式下的匿名自称既不读画像
     * （否则可借排序结果反推他人偏好）、也不写历史；开放模式 / 有效签名 / 持票
     * 调用不受影响。
     */
    const requestRawIdentity = req ? requestIdentityOf(req as never) : null;
    const rawIdentity = requestRawIdentity ?? input.userId ?? input.anonId ?? null;
    const identityUsable = !req || identityTrusted(ctx, req as never);
    const identity = rawIdentity && identityUsable ? await ctx.repo.resolveIdentity(rawIdentity) : null;
    let personalizationEnabled = true;
    let searchHistoryEnabled = true;
    let telemetryEnabled = true;
    if (identity) {
      const userSettings = await ctx.repo.getUserSettings(identity);
      personalizationEnabled = userSettings.personalizationEnabled;
      searchHistoryEnabled = userSettings.searchHistoryEnabled !== false;
      telemetryEnabled = userSettings.telemetryEnabled !== false;
      if (personalizationEnabled) void refreshUserProfile(ctx, identity);
    }

    /**
     * 事件归属身份：search / zero_result 两行要写进 events.identity。
     *
     * 为什么必须写：注销与导出都按这一列圈定范围（user-data.ts:148/248/285）。
     * 此前这两条从不带身份 —— 实测本机库 141 行 search、4 行 zero_result 全部
     * identity=NULL，于是用户「删除全部个人数据」删不掉自己的搜索行为，导出里
     * 也看不见它（承诺比实现大），零结果榜也无法按人排重。
     *
     * 与上面的 identity 同源（取法 + 可信闸门都已合并），这里只多一道遥测闸门：
     * 关掉遥测的用户不留身份 —— 与 /api/events 同一口径（telemetry.ts:78-86）。
     * 没有 req 的内部调用不写归属（没有可归属的 HTTP 请求）。
     */
    const attributedIdentity = req && identity && telemetryEnabled ? identity : null;

    /**
     * HEAD 只探测元信息，不是一次用户搜索。
     *
     * Fastify 的 exposeHeadRoutes 默认开启（server.ts:127），HEAD 因而复用本处理器；
     * 于是「探一下长度/etag」的请求会：写一行 events.search、可能写一行 zero_result，
     * 并往**个人搜索历史**（search_history：可导出、可删除、UI 里也展示）塞一条用户
     * 根本没搜过的词。热榜与零结果榜按行数计次（topQueries / zeroResultQueries），
     * 预取与探活灌进来的行会直接改变用户看到的「大家在搜什么」。
     * 归属、个性化、响应本身照旧算——只关掉「记账」这一段。
     */
    const isProbe = req?.method === "HEAD" || input.record === false;

    let personalize = input.personalize;
    if (!personalize && identity && personalizationEnabled) {
      const profile = await ctx.repo.getUserProfile(identity);
      if (profile && (profile.topCategories.length > 0 || profile.topTags.length > 0 || profile.visitedSiteIds.length > 0 || profile.favoriteSiteIds.length > 0)) {
        // favoriteSiteIds 此前只采集不消费——preferences 页「收藏站点参与重排」
        // 的承诺由此兑现（T17），打分档位见 fusion.personalCandidates。
        personalize = {
          topCategories: profile.topCategories,
          topTags: profile.topTags,
          visitedSiteIds: profile.visitedSiteIds,
          favoriteSiteIds: profile.favoriteSiteIds,
        };
      }
    }

    const { status, nocorrect, record: _record, ...searchInput } = input;
    const result = await ctx.search.search({
      ...searchInput,
      statuses: status ? [status] : undefined,
      facets,
      personalize,
      ...(nocorrect ? { disableCorrection: true } : {}),
    });
    const timings = result.channelTimings;
    if (timings) {
      try { recordSearchChannels(timings, result.planner === "early-exit" ? "early-exit" : "full"); } catch { recordSearchWriteFailure("channels"); }
    }
    const q = input.q.trim();
    const shouldLoadRelations = Boolean(q && (q.length >= 2 || (q.length === 1 && /[\u4e00-\u9fff]/.test(q))));
    const siteIds = [...new Set(result.hits.map((h) => h.siteId))];
    // 站点详情回填与关系补救互不依赖：并发执行省去一次串行数据库往返
    const [siteMap, relationHits] = await Promise.all([
      ctx.repo.getSitesByIds(siteIds),
      shouldLoadRelations ? ctx.repo.findRelationsByQuery(q, 3).catch(() => []) : Promise.resolve([]),
    ]);
    const hits = result.hits.map((h) => ({
      ...h,
      site: publicSearchSite(siteMap.get(h.siteId) ?? null),
    }));

    const isFirstPage = (input.offset ?? 0) === 0;
    let suggestions: string[] = [];
    let popular: string[] = [];
    let relatedTags: Array<{ name: string; slug: string; count: number }> = [];
    /** 建议读侧失败：hits 已经算出，不能因为「附加信息」读不出来而整单 5xx */
    let suggestionsDegraded = false;
    if (q) {
      // Phase A：生产模式读路径事件写库默认异步非阻塞（避免 SQLite 写锁串行化拉长 GET /api/search TTFB）；
      // 测试模式保持同步可观测，确保 search-write-failure-metrics.test.ts 等单测确定性断言。
      const syncSearchWrites = process.env.NODE_ENV === "test" || process.env.NAVHUB_SYNC_SEARCH_WRITES === "1";
      const bgWrites: Array<Promise<unknown>> = [];
      if (isFirstPage && !isProbe) {
        const p = ctx.repo
          .recordEvent("search", { query: q, identity: attributedIdentity ?? undefined })
          .catch(() => recordSearchWriteFailure("event_search"));
        if (syncSearchWrites) bgWrites.push(p);
        else void p;
      }
      // 聚合前序高频命中的标签，为用户提供跨主题快速筛选与相关标签探索
      if (hits.length > 0) {
        const tagCountMap = new Map<string, number>();
        for (const h of hits.slice(0, 20)) {
          if (!h.site?.tags) continue;
          for (const t of h.site.tags) {
            const norm = t.trim();
            if (!norm) continue;
            tagCountMap.set(norm, (tagCountMap.get(norm) ?? 0) + 1);
          }
        }
        relatedTags = Array.from(tagCountMap.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          // slug 用真实 slugify（D1#12）：name.toLowerCase 不是 slug，
          // 含空格/大写历史标签时与真实 slug 不等、当前标签芯片滤不掉。
          // count 为本页前 20 条内出现次数（前端文案已标注「本页」）。
          .map(([name, count]) => ({ name, slug: slugify(name), count }));
      }
      if (result.hits.length > 0 && isFirstPage && !isProbe) {
        // A-08：只有语义近邻、没有任何关键词通道（exact/fts/pinyin）命中的查询，
        // 对热词口径等同零结果——「zzzz不存在的站」正是靠语义近邻躲过 zero_result
        // 记录、混进热词榜的。语义近邻是未满足的需求信号，记 zero_result 让
        // 热词排除与分类治理都看得见它。
        const keywordChannels = new Set(["exact", "fts", "pinyin"]);
        const hasKeywordHit = result.hits.some((h) =>
          Object.keys(h.contributions ?? {}).some((c) => keywordChannels.has(c)),
        );
        if (!hasKeywordHit) {
          await ctx.repo
            .recordEvent("zero_result", { query: q, identity: attributedIdentity ?? undefined })
            .catch(() => recordSearchWriteFailure("event_zero_result"));
        }
      }
      if (result.hits.length === 0 && isFirstPage) {
        // 只关掉「写零结果行」这一段；建议/热门仍照算，
        // 否则 HEAD 与 GET 的 payload 不同 → 同一 URL 的 ETag 会不一致（RFC 9110 §9.3.2 要求 HEAD 的头与 GET 相同）。
        if (!isProbe) {
          const p = ctx.repo
            .recordEvent("zero_result", { query: q, identity: attributedIdentity ?? undefined })
            .catch(() => recordSearchWriteFailure("event_zero_result"));
          if (syncSearchWrites) bgWrites.push(p);
          else void p;
        }
        // 建议是附加信息：任一读失败都不该连坐已经算出的 hits（此前 Promise.all
        // 会把一次「无结果」变成 500）。两读各自降级为空，并用独立 counter 留痕——
        // 与写入失败分开，否则「没写进去」和「没读出来」在运维面上同形。
        const { topRead, zeroRead } = await readSuggestLists(snapshotAt);
        suggestionsDegraded = topRead.status === "rejected" || zeroRead.status === "rejected";
        if (suggestionsDegraded) recordSearchSuggestionsDegraded();
        const top = topRead.status === "fulfilled" ? topRead.value : [];
        const zero = zeroRead.status === "fulfilled" ? zeroRead.value : [];
        const zeroSet = new Set(zero.map((z) => z.query));
        suggestions = top.filter((t) => !zeroSet.has(t.query) && t.query !== q).slice(0, 5).map((t) => t.query);
        // popular 同样排除本次 q：suggestions 一直排着，两条并列的口径不一致时，
        // 用户会在「大家都在搜」里看到自己刚搜过、并且什么都没搜到的那个词。
        // A-08：popular 还要排除 suggestions 已展示的词——零结果页两区并列时
        // 前 5 词完全相同等于把同一批词说两遍。
        const suggestionSet = new Set(suggestions);
        popular = top.filter((t) => !zeroSet.has(t.query) && t.query !== q && !suggestionSet.has(t.query)).slice(0, 8).map((t) => t.query);
      }
      if (identity && isFirstPage && searchHistoryEnabled && !isProbe) {
        // 历史计数下限口径（D1#12）：hasMore 时本页条数不是命中总数，
        // 记 offset+本页+1 表示「至少这么多」，不再恒 ≤limit 少记。
        const p = ctx.repo
          .recordSearch(identity, q, result.hits.length + (result.hasMore ? 1 : 0))
          .catch(() => recordSearchWriteFailure("history"));
        if (syncSearchWrites) bgWrites.push(p);
        else void p;
      }
      if (bgWrites.length > 0) {
        await Promise.all(bgWrites);
      }
    }
    // 只下发 hits 一份命中数组。此前另带逐字节相同的 items 兼容别名，
    // 响应约半数体积是重复数据（limit=100 时序列化/传输白付一遍）；
    // 2026-12-18 实查 web-overlay/extension/MCP 全部读 hits、无真实
    // 消费者读 items（守卫：test/search-payload-slim.test.ts）。
    return {
      ...result,
      hits,
      ...(result.hits.length === 0 && q && isFirstPage ? { suggestions, popular } : {}),
      ...(suggestionsDegraded ? { suggestionsDegraded: true } : {}),
      ...(relationHits.length > 0 ? { relationHits } : {}),
      ...(relatedTags.length > 0 ? { relatedTags } : {}),
    };
  }

};
