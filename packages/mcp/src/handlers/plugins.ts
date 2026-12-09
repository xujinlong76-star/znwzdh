/**
 * 插件市场域工具：list_plugins / search_plugins（读）/ install_plugin（写）。
 *
 * 与 REST 路由（apps/api/src/routes/plugins.ts）共用同一仓储（ctx.repo），
 * 保证 Agent 与网页端看到的清单、安装结果完全一致：网址包安装后同样
 * 以增量去重方式写库，并补建检索向量索引（模型不可用时静默跳过，
 * 只影响语义检索，不影响安装结果）。
 */
import { summarizePluginManifest, validateAndCleanPluginManifest, validatePluginManifestWithCatalog } from "@navhub/core";

import {
  InstallPluginInput,
  ListPluginsInput,
  SearchPluginsInput,
  StarPluginInput,
  UpdatePluginInput,
  requireInstanceScope,
  requireScope,
  type ToolContext,
} from "../tools.ts";
import { fail, ok, type Handler, type HandlerDeps } from "./shared.ts";

export const pluginHandlers = {
// 列已上架插件：支持按类型、关键词、精选与排序筛选，附清单摘要与安装提示。
  async list_plugins(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = ListPluginsInput.parse(args ?? {});

    const res = await ctx.repo.listPlugins({
      status: "published",
      kind: input.kind,
      q: input.query,
      featured: input.featured,
      sort: input.sort,
      limit: input.limit,
      offset: input.offset,
    });

    return ok({
      count: res.items.length,
      total: res.total,
      plugins: res.items.map((p) => ({
        slug: p.slug,
        kind: p.kind,
        name: p.name,
        description: p.description,
        version: p.version,
        author: p.author,
        tags: p.tags,
        installCount: p.installCount,
        starCount: p.starCount,
        ratingAvg: p.ratingAvg,
        reviewCount: p.reviewCount,
        featured: p.featured,
        publishedAt: p.publishedAt,
        summary: summarizePluginManifest(p.manifest),
        installHint: '安装：install_plugin { "slug": "' + p.slug + '" }',
      })),
    });
  },

// 语义搜索插件：插件索引不可用时返回空结果并标降级。
  async search_plugins(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = SearchPluginsInput.parse(args ?? {});

    const res = await deps.ctx.pluginOps?.searchPluginsSemantic(input.query, input.limit);
    if (!res) {
      return ok({ count: 0, total: 0, mode: "unavailable", degraded: true, plugins: [] });
    }

    return ok({
      count: res.items.length,
      total: res.total,
      mode: res.mode,
      degraded: res.degraded,
      plugins: res.items.map((p) => ({
        slug: p.slug,
        kind: p.kind,
        name: p.name,
        description: p.description,
        version: p.version,
        author: p.author,
        tags: p.tags,
        installCount: p.installCount,
        starCount: p.starCount,
        ratingAvg: p.ratingAvg,
        reviewCount: p.reviewCount,
        featured: p.featured,
        publishedAt: p.publishedAt,
        score: p.score ?? null,
        summary: p.summary,
        installHint: '安装：install_plugin { "slug": "' + p.slug + '" }',
      })),
    });
  },

// 安装插件：仅已上架可装；幂等去重，安装后为新建站点补向量索引。
  async install_plugin(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    // P0-4：安装插件会在全站目录里建站点，属实例级写，个人令牌不得执行
    requireInstanceScope(tc, "write");
    const input = InstallPluginInput.parse(args ?? {});
    // 身份绑定：个人令牌恒用令牌归属人；实例级/管理员令牌可用显式 identity，缺省用 token 名
    const identity = tc.ownerIdentity ?? input.identity ?? "mcp:" + tc.actor;

    try {
      return await deps.withIdempotency(input.idempotencyKey, async () => {
        const plugin = await ctx.repo.getPluginBySlug(input.slug);
        if (!plugin) throw new Error("插件不存在: " + input.slug);
        if (plugin.status !== "published") {
          throw new Error("插件当前处于 " + plugin.status + " 状态，未上架插件不可安装");
        }

        const result = await ctx.repo.installPlugin(input.slug, identity, {
          actor: tc.actor,
          actorKind: "token",
        });

        return {
          slug: plugin.slug,
          name: plugin.name,
          kind: plugin.kind,
          version: plugin.version,
          identity,
          ...result,
        };
      }, {
        // 与 REST 路由同口径：新建站点补向量索引（批量查询，消除 N+1）。必须等
        // 幂等事务 COMMIT 后再做，避免 embedding/vector 副作用落在事务里。
        afterCommit: async (response) => {
          if (response.applied.createdSiteIds.length === 0) return;
          const siteMap = await ctx.repo.getSitesByIds(response.applied.createdSiteIds);
          const sites = Array.from(siteMap.values())
            .filter((s): s is NonNullable<typeof s> => !!s)
            .map((s) => ({ id: s.id, title: s.title, description: s.description ?? null, url: s.url }));
          await ctx.pluginOps?.indexSitesBatch(sites);
        },
      });
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  },

// 收藏或取消收藏插件，返回最新收藏状态与数量。
  async star_plugin(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "write");
    const input = StarPluginInput.parse(args ?? {});
    // P0-4：收藏是用户域数据，个人令牌必须记在令牌归属人身上，不能落到 token 名
    const identity = tc.ownerIdentity ?? ("mcp:" + tc.actor);
    try {
      const result = input.starred
        ? await ctx.repo.starPlugin(input.slug, identity)
        : await ctx.repo.unstarPlugin(input.slug, identity);
      return ok({ slug: input.slug, starred: result.starred, starCount: result.starCount });
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  },

// 更新插件版本：先校验清单，仅作者或管理员可操作；未上架时提交后清掉旧索引。
  async update_plugin(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "write");
    const input = UpdatePluginInput.parse(args ?? {});
    const validated = validatePluginManifestWithCatalog(input.manifest);
    if (!validated.ok) {
      return fail("插件清单校验失败: " + validated.errors.join("; "));
    }

    try {
      const plugin = await ctx.repo.getPluginBySlug(input.slug);
      if (!plugin) return fail(`插件不存在: ${input.slug}`);
      const isAdmin = tc.has("admin");
      const actorIdentity = tc.ownerIdentity ?? ("mcp:" + tc.actor);
      const isOwner = Boolean(plugin.ownerIdentity && (plugin.ownerIdentity === actorIdentity || plugin.ownerIdentity === tc.actor));
      if (!isAdmin && !isOwner) {
        return fail("越权拦截：只有插件作者或管理员可以更新插件版本");
      }

      return await deps.withIdempotency(input.idempotencyKey, async () => {
        const actor = { actor: "mcp:" + tc.actor, actorKind: "token" };
        // 规则统一收敛在 store：pending/rejected 允许同版本修正；已上架必须严格递增。
        const updated = await ctx.repo.submitPluginVersion(
          input.slug,
          validated.manifest,
          input.changelog ?? null,
          actor,
        );
        return {
          success: true,
          slug: updated.slug,
          version: updated.pendingVersion ?? updated.version,
          status: updated.status,
          hasPendingVersion: Boolean(updated.pendingVersion),
          summary: summarizePluginManifest(updated.pendingManifest ?? updated.manifest),
          reviewHint: "已进入待审队列；通过后版本历史会记录本次变更",
        };
      }, {
// 提交后：未上架的插件才清掉插件索引。
        afterCommit: async (response) => {
          if (response.status === "published") return;
          const current = await ctx.repo.getPluginBySlug(input.slug);
          if (current?.status === "published") return;
          await ctx.pluginOps?.removePluginIndex(input.slug);
        },
      });
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  },
} satisfies Record<string, Handler>;
