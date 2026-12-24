/**
 * 站点域工具：检索 / 读取 / 增删改 / 批量导入 / 导出 / 健康巡检 / 刷新排队。
 *
 * 写操作一律「权限校验 -> （必要时）幂等去重 -> 审计落库」，与 REST 侧语义一致。
 */
import { enrichUrl, guardedFetch } from "@navhub/ai";
import { enrichLlmOf } from "@navhub/core";
import {
  auditPageHealth,
  clampFacetFilter,
  classifyProbeError,
  classifyProbeStatus,
  CONSECUTIVE_FAILURES_THRESHOLD,
  isHardBrokenEvidence,
  resolveCategoryTitleSuggestion,
  UNCATEGORIZED_CATEGORY_ID,
  type Site,
} from "@navhub/core";
import {
  BatchImportInput,
  CreateSiteInput,
  DeleteSiteInput,
  ExportSitesInput,
  GetSiteInput,
  HealthCheckInput,
  MAX_BATCH_ITEMS,
  RefreshSiteInput,
  SearchSitesInput,
  SetStatusInput,
  UpdateSiteInput,
  requireScope,
  type ToolContext,
} from "../tools.ts";
import { fail, ok, type Handler, type HandlerDeps } from "./shared.ts";

/**
 * MCP 巡检升 broken 的双门（170 收口，与进程内 health-check.task 同口径）：
 * 本次失败须是硬证据（isHardBrokenEvidence：失效语义码 / 异常 dead 档 /
 * audit SOFT_404·SUSPICIOUS_PARKED 置信 ≥0.9），且持久连续失败计数
 * 本次 +1 后达阈值（core CONSECUTIVE_FAILURES_THRESHOLD，环境变量
 * NAVHUB_HEALTH_FAIL_THRESHOLD 可覆盖，与 api jobs 的 HEALTH_FAIL_THRESHOLD
 * 同名同义）。bot-blocked/超时/其余 4xx/低置信停放永不标死，只计数
 * （bot-blocked 连计数都清零，见 store updateSiteHealth）。
 * 此前两处 updateSiteHealth 不传 markBroken，store 默认 ok=false 即
 * broken，单次 403/超时即标死，违反 149 铁律①②。
 * 读不到计数时保守不标（与 shouldBreak 同口径），等下一轮。
 */
async function willBreak(ctx: HandlerDeps["ctx"], siteId: string, hardEvidence: boolean): Promise<boolean> {
  if (!hardEvidence) return false;
  const threshold = Math.max(1, Number(process.env.NAVHUB_HEALTH_FAIL_THRESHOLD ?? CONSECUTIVE_FAILURES_THRESHOLD));
  try {
    const previous = await ctx.repo.getConsecutiveFailures(siteId);
    return previous + 1 >= threshold;
  } catch {
    return false;
  }
}

export const siteHandlers = {
// 搜索站点：校验 read 权限与 facets 预算，直连检索引擎（不写行为事件、不进搜索历史）。
  async search_sites(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = SearchSitesInput.parse(args ?? {});
    // 机器面同样要过预算：schema 的 .max() 挡住超量数组，这里再把字符串形态与
    // 空取值归一化（与 REST 的 clampFacets 是同一份实现），否则 MCP 会绕过
    // /api/search 的 20 键 / 200 值预算，直接把任意大的条件送进 IN 查询。
    const facetFilter = clampFacetFilter(input.facets);
    if (facetFilter.error) return fail("参数无效：" + facetFilter.error);
    // facets 在 schema 里是对外承诺过的过滤维度（MCP inputSchema / OpenAPI 都从那份契约生成），
    // 漏传等于"文档说能筛、实际静默不过滤"，Agent 会拿到超集还以为是结果。
    // 直连检索引擎、不走 /api/search：机器面不写 search/zero_result 行为事件、
    // 不进搜索历史、也不做个性化加权（Agent 的一次查询不等于人的兴趣信号）。
    // 跨端口径是刻意的，改动前先确认「零结果榜」和「搜索历史」不会因此漏掉或虚增。
    const result = await ctx.search.search({ q: input.query, limit: input.limit, categoryId: input.categoryId, tag: input.tag, facets: facetFilter.facets });
    const byId = await ctx.repo.getSitesByIds(result.hits.map((h) => h.siteId));
    const results = result.hits.map((h) => {
      const site = byId.get(h.siteId);
      return {
        title: site?.title, url: site?.url, description: site?.description,
        icon: site?.iconKey, tags: site?.tags ?? [],
        matchScore: Number(h.score.toFixed(6)),
        /** 解释「为什么是它」：每路召回的名次 */
        matchedBy: Object.fromEntries(Object.entries(h.contributions).map(([k, v]) => [k, v?.rank])),
      };
    });
    return ok({
      query: input.query, count: results.length,
      channelsUsed: result.channelsUsed, semanticAvailable: result.semanticAvailable,
      tookMs: result.tookMs, results,
    });
  },

// 按 id 或 URL 读单个站点；找不到返回失败。
  async get_site(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = GetSiteInput.parse(args ?? {});
    const site = await ctx.repo.getSite(input.idOrUrl);
    if (!site) return fail("未找到站点：" + input.idOrUrl);
    return ok(site);
  },

// 创建站点：校验 write 权限与可挂类目，URL 已存在返回已存在；幂等键去重，写后补向量索引。
  async create_site(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx, withIdempotency, indexSite } = deps;
    requireScope(tc, "write");
    const input = CreateSiteInput.parse(args ?? {});
    // 显式给的类目必须能挂站点（存在且不是「一级根」）：REST 侧同一条规矩，
    // 否则 Agent 会把整棵树挂平。错误文案直接列出该根下的叶子，省一轮试错。
    let attachableCategoryId: string | null = null;
    if (input.categoryId) {
      const attach = await ctx.repo.checkSiteCategoryAttachment(input.categoryId);
      if (!attach.ok) return fail(attach.error);
      attachableCategoryId = attach.categoryId;
    }
    let duplicate: Site | null = null;
    let title = input.title ?? input.url;
    let description = input.description ?? null;
    let categoryId = attachableCategoryId;
    let tags = input.tags ?? [];
    let provenance: string | null = null;
    let gapTitle: string | null = null;
    let ambiguousCategoryIds: string[] = [];

    return withIdempotency(input.idempotencyKey, async () => {
      // prepare 里的查重只是快速路径；事务内必须再查，覆盖并发创建与 prepare 期间的竞态。
      const dup = await ctx.repo.findSiteByUrl(input.url);
      // 已存在不算错误：Agent 无法预知库里有什么，报错会让它进入无效重试
      if (dup) return { created: false, reason: "already_exists", site: dup };

      if (!categoryId) {
        // 兜底走固定 id 的「未分类」，不是 cats[0]（那等于随机塞进第一个领域类目）
        categoryId = await ctx.repo.ensureUncategorized();
      }

      const site = await ctx.repo.createSite({ url: input.url, title, description, categoryId, tags, facets: input.facets, source: "mcp" });
      // Agent 建议的类目名不再自动进树：记账成提案，由编辑在后台判定（见 category_gap）
      const categoryGap = gapTitle
        ? await ctx.repo.recordCategoryGap({ title: gapTitle, siteId: site.id, siteUrl: site.url, source: "MCP create_site", ambiguousCategoryIds })
        : null;
      await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "site.create", target: site.id, diff: { provenance, categoryGap: categoryGap?.proposalId ?? null } });
      return { created: true, site, provenance, categoryGap };
    }, {
// 准备阶段（事务外）：查重，启发式开时调 LLM 富化补标题、描述、标签与类目建议。
      prepare: async () => {
        duplicate = await ctx.repo.findSiteByUrl(input.url);
        if (duplicate || !input.enrich) return;
        const cats = await ctx.repo.listCategories();
        // 与 HTTP 入口共用同一解析链：系统配置 > 环境变量 > 内置默认（未配置时降级本地）
        const resolved = await ctx.resolveLlm?.();
        // 与 REST 入口共用 callLlm 治理层（备用池 / 配额 / 用量 / 缓存 / 熔断）；
        // 不注入 llmCall 时 enrichUrl 直连 chatCompletion，绕过这些治理。
        const llmCall = resolved && ctx.enrichLlmCall ? ctx.enrichLlmCall(resolved, null) : undefined;
        const e = await enrichUrl(input.url, {
          llm: resolved ? enrichLlmOf(resolved) as never : undefined,
          guard: ctx.config.fetch,
          knownCategories: cats.map((c) => c.title),
          ...(llmCall ? { llmCall: llmCall as never } : {}),
        });
        provenance = e.provenance;
        title = input.title ?? e.title;
        description = input.description ?? e.description;
        tags = input.tags ?? e.tags;
        if (!categoryId && e.suggestedCategory) {
          const r = resolveCategoryTitleSuggestion(
            e.suggestedCategory,
            cats.map((c) => ({ id: c.id, title: c.title, altLabels: c.altLabels })),
          );
          if (r.status === "unique") categoryId = r.categoryId;
          else {
            gapTitle = e.suggestedCategory;
            if (r.status === "ambiguous") ambiguousCategoryIds = r.categoryIds;
          }
        }
      },
// 提交后：新建站点才补向量索引。
      afterCommit: async (result) => {
        if (result.created && "site" in result) {
          await indexSite(result.site.id, result.site.title, result.site.description ?? null, result.site.url);
        }
      },
    });
  },

// 更新站点字段：改类目只能挂叶子；写后补索引并审计。
  async update_site(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx, indexSite } = deps;
    requireScope(tc, "write");
    const input = UpdateSiteInput.parse(args ?? {});
    const before = await ctx.repo.getSite(input.id);
    if (!before) return fail("未找到站点：" + input.id);
    // 改类目同样只能挂叶子；slug 入参要用解析后的真实 id 落库
    let categoryId = input.categoryId;
    if (categoryId !== undefined) {
      const attach = await ctx.repo.checkSiteCategoryAttachment(categoryId);
      if (!attach.ok) return fail(attach.error);
      if (attach.categoryId) categoryId = attach.categoryId;
    }
    const site = await ctx.repo.updateSite(input.id, {
      title: input.title,
      description: input.description as never,
      categoryId,
      tags: input.tags,
      facets: input.facets,
      featured: input.featured,
    });
    if (site) await indexSite(site.id, site.title, site.description ?? null, site.url);
    await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "site.update", target: input.id, diff: { patch: input } });
    return ok({ updated: true, site });
  },

// 改站点状态并审计；站点不存在返回失败。
  async set_status(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "write");
    const input = SetStatusInput.parse(args ?? {});
    const site = await ctx.repo.updateSite(input.id, { status: input.status });
    if (!site) return fail("未找到站点：" + input.id);
    await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "site.setStatus", target: input.id, diff: { status: input.status } });
    return ok({ updated: true, id: input.id, status: input.status });
  },

// 批量导入：先去重与规划，dryRun 默认只预览；落库走幂等，写后批量补索引。
  async batch_import(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx, withIdempotency, indexSite } = deps;
    requireScope(tc, "write");
    const input = BatchImportInput.parse(args ?? {});
    if (input.sites.length > MAX_BATCH_ITEMS) {
      return fail("单次导入不能超过 " + MAX_BATCH_ITEMS + " 条，收到 " + input.sites.length);
    }

    // 先按 URL 去重再规划：findSiteByUrl 只看"这批开始之前"的库状态，
    // 同一份 payload 里重复的 url 会被判成两条 create，落库时真的多出两行站点。
    const unique: typeof input.sites = [];
    const duplicateUrls: string[] = [];
    for (const s of input.sites) {
      if (unique.some((u) => u.url === s.url)) { duplicateUrls.push(s.url); continue; }
      unique.push(s);
    }

    // 可挂集合 = 有父级的类目（叶子）+ 固定 id 的「未分类」，id 和 slug 都能查。
    // 批导入没有 400 可退（一次上千条，报错等于整批白跑），所以逐条传错一律降级到本批兜底类目，
    // 但显式的 defaultCategoryId 只有一个值，传错就报错让调用方改。
    const leafById = new Map<string, string>();
    for (const c of await ctx.repo.listCategories()) {
      if (!c.parentId && c.id !== UNCATEGORIZED_CATEGORY_ID) continue;
      leafById.set(c.id, c.id);
      if (c.slug) leafById.set(c.slug, c.id);
    }
    const defaultAttach = await ctx.repo.checkSiteCategoryAttachment(input.defaultCategoryId);
    if (!defaultAttach.ok) return fail(defaultAttach.error);
    // 「未分类」即便库里还没这行也算可挂：落库分支会 ensure 它，dryRun 不写库
    leafById.set(UNCATEGORIZED_CATEGORY_ID, UNCATEGORIZED_CATEGORY_ID);

    const plan: Array<{ url: string; action: string; title?: string | undefined; reason?: string }> = [];
    let degraded = 0;
    for (const s of unique) {
      const dup = await ctx.repo.findSiteByUrl(s.url);
      if (dup) { plan.push({ url: s.url, action: "skip", title: dup.title, reason: "已存在" }); continue; }
      if (s.categoryId && !leafById.has(s.categoryId)) {
        degraded++;
        plan.push({ url: s.url, action: "create", title: s.title, reason: `类目「${s.categoryId}」不能挂站点（不存在或是一级根），将落到本批兜底类目` });
        continue;
      }
      plan.push({ url: s.url, action: "create", title: s.title });
    }

    // dryRun 默认 true：先让调用方看到影响面再决定是否落库
    if (input.dryRun) {
      return ok({ dryRun: true, total: input.sites.length, wouldCreate: plan.filter((p) => p.action === "create").length, categoryDegraded: degraded, duplicateUrls, plan });
    }

    return withIdempotency(input.idempotencyKey, async () => {
      const fallback = defaultAttach.categoryId ?? (await ctx.repo.ensureUncategorized());
      const created: string[] = [];
      for (let i = 0; i < unique.length; i++) {
        if (plan[i]!.action !== "create") continue;
        const s = unique[i]!;
        const site = await ctx.repo.createSite({
          url: s.url, title: s.title ?? s.url, description: s.description ?? null,
          categoryId: (s.categoryId ? leafById.get(s.categoryId) : undefined) ?? fallback,
          tags: s.tags ?? [], source: "mcp-batch",
        });
        created.push(site.id);
      }
      await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "site.batchImport", diff: { created: created.length, duplicateUrls: duplicateUrls.length, categoryDegraded: degraded } });
      return { dryRun: false, created: created.length, ids: created, duplicateUrls, categoryDegraded: degraded };
    }, {
// 提交后：按新建站点 id 批量补向量索引。
      afterCommit: async (result) => {
        if (result.ids.length === 0) return;
        const siteMap = await ctx.repo.getSitesByIds(result.ids);
        for (const site of siteMap.values()) {
          await indexSite(site.id, site.title, site.description ?? null, site.url);
        }
      },
    });
  },

// 批量巡检站点：逐站抓取并更新健康状态，伪健康按失败记，末尾审计汇总。
  async health_check(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "write");
    const input = HealthCheckInput.parse(args ?? {});
    // onlyUnchecked 必须"先筛后截"：limit 约束的是本次巡检几条，不是候选池几条。
    // 原实现先 listSites({ limit }) 再 filter，等于只在最前面 limit 条里找未巡检的——
    // 未巡检的站点排在后面时，这一轮扫到 0 条却报告 checked:0（看起来"都巡检过了"）。
    // 放大窗口只是把排序靠后的候选捞回来，上限取仓储层的硬钳制值 1000。
    const scanLimit = input.onlyUnchecked ? Math.min(input.limit * 10, 1000) : input.limit;
    const all = await ctx.repo.listSites({ limit: scanLimit });
    const target = input.onlyUnchecked
      ? all.filter((s) => !s.health?.lastCheckedAt).slice(0, input.limit)
      : all;

    const results: Array<{ url: string; ok: boolean; status: number | null; latencyMs: number; error?: string | undefined }> = [];
    for (const site of target) {
      const t0 = Date.now();
      try {
        const res = await guardedFetch(site.url, { ...ctx.config.fetch });
        const latency = Date.now() - t0;
        let ok = res.status >= 200 && res.status < 400;
        let reason: string | null = null;
        // 硬条件判定要带内容审计结论：只有高置信（≥0.9）软404/停放
        // 才算硬证据，低置信只记疑似计数（与 health-check.task 同口径）。
        let auditStatus: string | undefined;
        let auditConfidence: number | undefined;
        if (ok && res.body) {
          const audit = auditPageHealth(site.url, res.body, undefined, undefined, { truncated: res.truncated });
          auditStatus = audit.status;
          auditConfidence = audit.confidence;
          if (audit.status === "SUSPICIOUS_PARKED" || audit.status === "SOFT_404") {
            ok = false;
            reason = "伪健康识别: " + audit.reason;
          }
        }
        results.push({ url: site.url, ok, status: res.status, latencyMs: latency, error: reason ?? undefined });
        // 170 收口：markBroken 必须显式传双门结论——不传时 store 默认
        // ok=false 即 broken，单次 403/超时就标死。健康恢复回 active
        // 同样与巡检任务同口径（此前 broken 站经 MCP 永不恢复）。
        const hardEvidence =
          !ok &&
          isHardBrokenEvidence({
            httpStatus: res.status,
            outcomeKind: classifyProbeStatus(res.status)?.kind,
            auditStatus,
            auditConfidence,
          });
        const markBroken = ok ? undefined : await willBreak(ctx, site.id, hardEvidence);
        // 走 Repository 抽象（而非直接写 SQLite）：health_checks 表 + sites 冗余列，
        // 两种方言都由仓储层消化——此前 PG 模式直接 fail，属于"能力分裂"。
        await ctx.repo.updateSiteHealth(site.id, {
          httpStatus: res.status, ok, latencyMs: latency,
          redirectTo: res.redirects.at(-1) ?? null, error: reason,
          currentStatus: ok && site.status === "broken" ? "active" : site.status,
          markBroken,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const latency = Date.now() - t0;
        results.push({ url: site.url, ok: false, status: null, latencyMs: latency, error: message });
        // 无响应异常同样过硬条件门：DNS 不解析/拒连/证书无效是 dead
        // 档硬证据（仍须连续达阈值）；超时/断连是 unverified，只计数。
        const outcome = classifyProbeError(err, { elapsedMs: latency, timeoutMs: ctx.config.fetch.timeoutMs });
        const markBroken = await willBreak(ctx, site.id, isHardBrokenEvidence({ outcomeKind: outcome.kind }));
        await ctx.repo.updateSiteHealth(site.id, {
          httpStatus: null, ok: false, latencyMs: latency,
          redirectTo: null, error: message, currentStatus: site.status,
          markBroken,
        });
      }
    }

    const broken = results.filter((r) => !r.ok);
    await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "site.healthCheck", diff: { checked: results.length, broken: broken.length } });
    return ok({ checked: results.length, scanned: all.length, healthy: results.length - broken.length, broken, results });
  },

// 软删站点进回收站；不存在不算错（幂等），并审计。
  async delete_site(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx, withIdempotency } = deps;
    requireScope(tc, "write");
    const input = DeleteSiteInput.parse(args ?? {});
    return withIdempotency(input.idempotencyKey, async () => {
      const site = await ctx.repo.getSite(input.idOrUrl);
      // 幂等：站点不存在不算错误——Agent 重试或并发删除是常态，报错会引发无效重试
      if (!site) return { deleted: false, reason: "not_found", idOrUrl: input.idOrUrl };
      await ctx.repo.deleteSite(site.id);
      await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "site.delete", target: site.id, diff: { soft: true, url: site.url } });
      // 软删除（进回收站），恢复走 REST：POST /api/trash/:id/restore
      return { deleted: true, id: site.id, url: site.url, mode: "soft", note: "已移入回收站，可通过 /api/trash/:id/restore 恢复" };
    });
  },

// 导出站点：CSV 先做公式注入转义，JSON 原样返回；两种格式都审计。
  async export_sites(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = ExportSitesInput.parse(args ?? {});
    const sites = await ctx.repo.listSites({
      categoryId: input.categoryId,
      status: input.status as never,
      limit: input.limit,
    });
    if (input.format === "csv") {
      // CSV 里公式注入是真实风险（=、+、-、@ 开头会被 Excel 当公式执行）：
      // 给这些值加前导单引号转义。
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? "" : String(v);
        return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
      };
      const header = "id,url,title,description,categoryId,tags,status,featured";
      const lines = sites.map((s) =>
        [s.id, s.url, s.title, s.description ?? "", s.categoryId, (s.tags ?? []).join("|"), s.status, s.featured ? 1 : 0]
          .map((v) => '"' + esc(v).replace(/"/g, '""') + '"').join(","));
      await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "site.export", diff: { format: "csv", count: sites.length } });
      return ok({ format: "csv", count: sites.length, csv: [header, ...lines].join("\n") });
    }
    await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "site.export", diff: { format: "json", count: sites.length } });
    return ok({ format: "json", count: sites.length, sites });
  },

// 刷新站点元数据：入队 refetch_metadata 任务并审计；刷新是异步的。
  async refresh_site(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "write");
    const input = RefreshSiteInput.parse(args ?? {});
    const site = await ctx.repo.getSite(input.idOrUrl);
    if (!site) return fail("未找到站点：" + input.idOrUrl);
    const jobId = await ctx.repo.enqueueJob("refetch_metadata", { siteId: site.id, llm: input.llm });
    await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "job.enqueue", target: jobId, diff: { kind: "refetch_metadata", siteId: site.id } });
    return ok({ queued: true, jobId, siteId: site.id, url: site.url, note: "Runner 会在 30 秒内执行；刷新是异步的，不会立即返回新元数据。" });
  },
} satisfies Record<string, Handler>;
