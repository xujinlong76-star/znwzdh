/**
 * 收藏夹（终端用户）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { FavoriteFolderNotOwnedError } from "@navhub/store";
import { validateQuicklinkPair } from "@navhub/core";
import {identityTrusted, markCursorPaginationDeprecated, parseIntParam, resolveCanonicalIdentity, requestIdentityOf, siteVisibleToCaller, userDomainWriteAllowed } from "./shared.ts";
import { sendError } from "../error-envelope.ts";

import type { AppContext } from "../context.ts";

// 注册收藏路由：收藏与文件夹 CRUD、版本水位（限流，身份签名校验）
export const favoriteRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* --------------------- 收藏夹（终端用户） --------------------- */

  /**
   * 身份由调用方传入（登录用户的 canonical userId，或前端 localStorage 里的 anonId）。
   * 说明：这是个人导航站的轻量方案——不引入终端用户鉴权体系；
   * 多用户公开场景应改为 Bearer token（api_tokens 表已具备能力）。
   */
  const favoriteInput = z.object({
    siteId: z.string().min(1),
    folderId: z.string().nullable().optional(),
    note: z.string().max(200).nullable().optional(),
    // 标签（T22）：数组形状在这里校验，元素级清洗/上限在 normalizeFavoriteTags
    tags: z.array(z.string()).max(8).nullable().optional(),
    // Quicklinks 对：成对合法性在下方 validateQuicklinkPair 严格校验（单条写可 400）
    quickPrefix: z.string().max(64).nullable().optional(),
    templateUrl: z.string().max(2048).nullable().optional(),
  });



  /**
   * 收藏列表。
   *
   * 两种模式（同一端点，靠参数区分，保证旧客户端不受影响）：
   *  - **无 `limit`**：全量返回（历史行为）。匿名通道与旧标签页仍走这条，
   *    少一条就是"收藏丢了"，不能默认分页。
   *  - **带 `limit`**：分页 + 检索（`q` 匹配备注/标题/地址）+ 排序（`created`/`title`），
   *    额外返回 `total` / `hasMore`。收藏上万条时列表页靠这条。
   *
   * 身份先解析别名（canonical）：合并后旧 id 仍可能从扩展 / 旧标签页打进来，
   * 不解析就会读到"空收藏"并在旧 id 上写孤儿行。
   */
  /**
   * 收藏变更水位（B3 多端一致性轮询）：
   * 只返回当前 MAX(updated_at)（与增量同步的 version 同一口径），不拉任何行。
   * 供多标签页 / 扩展做低成本变更探测（1/5 成本的 SSE 替代，见升级方案 T18.3）；
   * 写路径都会刷新 updated_at，因此水位不前进 = 云端无变化。
   */
  app.get(
    "/api/favorites/version",
    { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
      const canonical = await resolveCanonicalIdentity(ctx, identity);
      const version = await ctx.repo.getFavoritesVersion(canonical);
      return { identity: canonical, version };
    },
  );

  app.get(
    "/api/favorites",
    { config: { rateLimit: { max: 240, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const identity = requestIdentityOf(req as never);
    if (!identity) return sendError(reply, 400, "BAD_REQUEST", "缺少 userId 或 anonId");
    if (!identityTrusted(ctx, req as never)) return sendError(reply, 401, "UNAUTHORIZED", "需要 Bearer token");
    const canonical = await resolveCanonicalIdentity(ctx, identity);
    const query = (req.query ?? {}) as Record<string, unknown>;
    const folders = await ctx.repo.listFavoriteFolders(canonical);

    // 未带 limit = 全量（旧语义）
    if (query.limit === undefined) {
      const items = await ctx.repo.listFavorites(canonical);
      const favSiteMap = await ctx.repo.getSitesByIds(items.map((f) => f.siteId));
      const sites = items.map((f) => favSiteMap.get(f.siteId) ?? null);
      return {
        items: items.map((f, i) => ({ ...f, site: sites[i] })),
        folders,
      };
    }

    const sortRaw = String(query.sort ?? "created");
    const sort = sortRaw === "title" ? "title" : "created";
    // Keyset 分页（M12）：`?cursor=` 走 WHERE 键谓词，不再 OFFSET；nextCursor
    // 随页返回，无下一页时为 null。offset 与 cursor 二选一，传了 cursor 就
    // 忽略 offset。无效游标由全局错误处理器映射成 400 INVALID_CURSOR。
    // @deprecated 游标分页已废弃（仍可用）：请用 limit/offset 翻页。
    const cursor = typeof query.cursor === "string" && query.cursor ? query.cursor : undefined;
    if (cursor) markCursorPaginationDeprecated(reply);
    const page = await ctx.repo.listFavoritesPage(canonical, {
      q: typeof query.q === "string" ? query.q : undefined,
      folderId: typeof query.folderId === "string" && query.folderId ? query.folderId : null,
      sort,
      limit: parseIntParam(query.limit, 50, 1, 200),
      offset: parseIntParam(query.offset, 0, 0, 1_000_000),
      cursor,
    });
    const pageSiteMap = await ctx.repo.getSitesByIds(page.items.map((f) => f.siteId));
    return {
      items: page.items.map((f) => ({ ...f, site: pageSiteMap.get(f.siteId) ?? null })),
      folders,
      total: page.total,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
      identity: canonical,
    };
  });

  app.post(
    "/api/favorites",
    { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const identity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：read 令牌只读；favorites 档可写收藏域；write/admin 全量
    if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const canonical = await resolveCanonicalIdentity(ctx, identity);
    const body = favoriteInput.safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }
    // Quicklinks 对严格校验：单条写路径不收敛，非法对直接 400 并说明原因
    const pairCheck = validateQuicklinkPair({ quickPrefix: body.data.quickPrefix, templateUrl: body.data.templateUrl });
    if (!pairCheck.ok) { return sendError(reply, 400, undefined, pairCheck.reason); }
    const site = await ctx.repo.getSite(body.data.siteId);
    // 可见性闸（C2-F4）：未发布站点不得被收藏（否则投稿者可提前探知
    // 审核中站点并在收藏列表读回其标题/URL）。
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) { return sendError(reply, 404, undefined, "站点不存在"); }
    const added = await ctx.repo.addFavorite({
      userId: canonical,
      // 落规范 id：入参可能是 URL/旧别名（getSite 支持解析），原样落库会成
      // 列表查不到站点的幽灵行，并与规范 id 收藏重复计数。
      siteId: site.id,
      folderId: body.data.folderId ?? null,
      note: body.data.note ?? null,
      tags: body.data.tags ?? null,
      quickPrefix: pairCheck.quickPrefix,
      templateUrl: pairCheck.templateUrl,
    }).catch((err: unknown) => {
      // 收藏夹不属于当前身份：与 PATCH 同口径回 400，而不是让它静默落库成跨用户挂载
      if (err instanceof FavoriteFolderNotOwnedError) return null;
      throw err;
    });
    if (!added) { return sendError(reply, 400, undefined, "收藏夹不存在"); }
    const { favorite, existed } = added;
    await ctx.repo.recordEvent("favorite", { siteId: site.id, meta: { identity: canonical } }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    reply.code(existed ? 200 : 201);
    // 显式单条写不做 epoch 拒绝（198 契约 6），附带当前代际供新客户端察觉清除。
    return { favorite, existed, clearEpoch: await ctx.repo.getClearEpoch(canonical) };
  });

  app.delete(
    "/api/favorites/:siteId",
    { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const { siteId } = req.params as { siteId: string };
    const identity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：read 令牌只读；favorites 档可写收藏域；write/admin 全量
    if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const canonical = await resolveCanonicalIdentity(ctx, identity);
    const removed = await ctx.repo.removeFavorite(canonical, siteId);
    if (removed) {
      await ctx.repo.recordEvent("unfavorite", { siteId, meta: { identity: canonical } }).catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
    }
    return { ok: true, removed };
  });

  /**
   * 收藏管理的编辑入口：移动到文件夹 / 改备注。
   * 两个字段都可单独出现；folderId 为 null 表示移出文件夹。
   */
  app.patch("/api/favorites/:siteId", async (req, reply) => {
    const { siteId } = req.params as { siteId: string };
    const identity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：read 令牌只读；favorites 档可写收藏域；write/admin 全量
    if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const canonical = await resolveCanonicalIdentity(ctx, identity);
    const body = z.object({
      folderId: z.string().min(1).nullable().optional(),
      note: z.string().max(200).nullable().optional(),
      tags: z.array(z.string()).max(8).nullable().optional(),
      quickPrefix: z.string().max(64).nullable().optional(),
      templateUrl: z.string().max(2048).nullable().optional(),
    }).refine((v) => v.folderId !== undefined || v.note !== undefined || v.tags !== undefined || v.quickPrefix !== undefined || v.templateUrl !== undefined, {
      message: "至少要修改 folderId、note、tags、quickPrefix 或 templateUrl 之一",
    }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }
    // Quicklinks 对：PATCH 是局部结算（未传侧取现值），成对合法性由 store
    // 层 settleQuicklinkPair 收敛；这里只拦「两侧都传了但组合非法」的明确错误。
    if (body.data.quickPrefix !== undefined && body.data.templateUrl !== undefined) {
      const pairCheck = validateQuicklinkPair({ quickPrefix: body.data.quickPrefix, templateUrl: body.data.templateUrl });
      if (!pairCheck.ok) { return sendError(reply, 400, undefined, pairCheck.reason); }
    }

    const result = await ctx.repo.updateFavorite(canonical, siteId, body.data);
    if (!result.ok) {
      if (result.reason === "folder_not_found") { return sendError(reply, 400, undefined, "收藏夹不存在"); }
      return sendError(reply, 404, undefined, "收藏不存在");
    }
    return { ok: true, favorite: result.favorite, clearEpoch: await ctx.repo.getClearEpoch(canonical) };
  });

  /** 清空云端收藏（本地缓存由前端同步清掉） */
  app.delete("/api/favorites", async (req, reply) => {
    const identity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：read 令牌只读；favorites 档可写收藏域；write/admin 全量
    if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const canonical = await resolveCanonicalIdentity(ctx, identity);
    // 清除触发点①（198 契约 2）：同事务 epoch+1 + 软删 + 删文件夹 + 审计，
    // 响应带新 clearEpoch 供本机客户端立即更新已见代际。
    const cleared = await ctx.repo.clearFavorites(canonical, { ip: req.ip, via: "delete_favorites" });
    return { ok: true, removed: cleared.removed, foldersRemoved: cleared.foldersRemoved, clearEpoch: cleared.clearEpoch };
  });

  app.post("/api/favorites/folders", async (req, reply) => {
    const identity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：read 令牌只读；favorites 档可写收藏域；write/admin 全量
    if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const canonical = await resolveCanonicalIdentity(ctx, identity);
    // 与改名口径一致先 trim：旧实现不 trim，纯空格名可建、带空格名落库后
    // 与同名去重口径不一致（2026-12-12 账号旅程深测）
    const body = z.object({ name: z.string().trim().min(1).max(30) }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }
    // 同名去重（T16）：库里没有 (user_id,name) 唯一约束，直接建会产生重名夹；
    // 备份导入按名称复用既有夹，这里与导入语义对齐——同名返回既有夹并标记 existed。
    const normalizedName = body.data.name.trim().toLowerCase();
    const existing = (await ctx.repo.listFavoriteFolders(canonical)).find(
      (f) => f.name.trim().toLowerCase() === normalizedName,
    );
    if (existing) {
      return { ...existing, existed: true };
    }
    const folder = await ctx.repo.createFavoriteFolder(canonical, body.data.name);
    reply.code(201);
    return folder;
  });

  app.delete("/api/favorites/folders/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const identity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：read 令牌只读；favorites 档可写收藏域；write/admin 全量
    if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const canonical = await resolveCanonicalIdentity(ctx, identity);
    await ctx.repo.deleteFavoriteFolder(canonical, id);
    return { ok: true };
  });

  /** 收藏夹改名 / 排序（收藏管理页拖拽重排与重命名共用） */
  app.patch("/api/favorites/folders/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const identity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：read 令牌只读；favorites 档可写收藏域；write/admin 全量
    if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const canonical = await resolveCanonicalIdentity(ctx, identity);
    const body = z.object({
      name: z.string().trim().min(1).max(30).optional(),
      sort: z.number().int().optional(),
    }).refine((v) => v.name !== undefined || v.sort !== undefined, {
      message: "至少要修改 name 或 sort 之一",
    }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }
    const result = await ctx.repo.updateFavoriteFolder(canonical, id, body.data);
    if (!result.ok && result.reason === "name_taken") { return sendError(reply, 409, undefined, "已存在同名收藏夹"); }
    if (!result.ok) { return sendError(reply, 404, undefined, "收藏夹不存在"); }
    return { ok: true, folder: result.folder };
  });

  /* --------------------- 收藏回收站（墓碑即回收站） --------------------- */

  /**
   * 回收站 = favorites.deleted_at 墓碑，不新增表。
   * 恢复 = addFavorite 复活分支（清墓碑并覆盖字段）；彻底删除 = 物理 DELETE 行。
   * scope 显式声明 public：用户域写面，真正的闸是处理器里的 identityTrusted
   * + userDomainWriteAllowed（读令牌 403、未登录 401），与 /api/favorites 同口径。
   * 墓碑 90 天物理清理已启用（D6 门禁经 William 2026-12-06 批准解除）：
   * purgeExpiredDeletedFavorites 由 purge_trash 定时任务自动执行；
   * 本路由不提供手动自动清理入口，90 天内仍可恢复。
   */
  app.get(
    "/api/me/favorites/trash",
    { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
      const canonical = await resolveCanonicalIdentity(ctx, identity);
      const query = (req.query ?? {}) as Record<string, unknown>;
      const limit = parseIntParam(query.limit, 200, 1, 500);
      const offset = parseIntParam(query.offset, 0, 0, 10000);
      const [trashed, total] = await Promise.all([
        ctx.repo.listTrashedFavorites(canonical, limit, offset),
        ctx.repo.countTrashedFavorites(canonical),
      ]);
      const [siteMap, folders] = await Promise.all([
        ctx.repo.getSitesByIds(trashed.map((f) => f.siteId)),
        ctx.repo.listFavoriteFolders(canonical),
      ]);
      const folderNames = new Map(folders.map((f) => [f.id, f.name]));
      return {
        ok: true,
        items: trashed.map((f) => ({
          ...f,
          site: siteMap.get(f.siteId) ?? null,
          folderName: f.folderId ? folderNames.get(f.folderId) ?? null : null,
        })),
        total,
        hasMore: offset + trashed.length < total,
      };
    },
  );

  /** 复活单条墓碑：站点已被硬删时 404 并在文案里说明，不谎报成功 */
  app.post(
    "/api/me/favorites/trash/:siteId/restore",
    { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { siteId } = req.params as { siteId: string };
      const identity = requestIdentityOf(req as never);
      if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
      if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
      const canonical = await resolveCanonicalIdentity(ctx, identity);
      const trashed = await ctx.repo.getTrashedFavorite(canonical, siteId);
      if (!trashed) { return sendError(reply, 404, undefined, "回收站里没有这条收藏"); }
      const site = await ctx.repo.getSite(siteId);
      if (!site) { return sendError(reply, 404, undefined, "原站点已不存在，无法恢复"); }
      const restored = await restoreTrashedFavorite(ctx, canonical, trashed);
      if (!restored) { return sendError(reply, 404, undefined, "原站点已不存在，无法恢复"); }
      await ctx.repo.recordEvent("favorite", { siteId, meta: { identity: canonical } }).catch(() => { /* 审计事件是尽力而为：恢复已成功，事件写失败不改变响应 */ });
      return { ok: true, favorite: restored.favorite, folderLost: restored.folderLost };
    },
  );

  /**
   * 批量恢复：逐条独立生效，返回成功数与失败清单（部分失败不整批回滚——
   * 调用方要知道"哪几条回来了、哪几条为什么没回来"，而不是只拿到一个 500）。
   */
  app.post(
    "/api/me/favorites/trash/restore-batch",
    { config: { scope: "public", rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
      if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
      const canonical = await resolveCanonicalIdentity(ctx, identity);
      const body = z.object({ siteIds: z.array(z.string().min(1)).min(1).max(200) }).safeParse(req.body ?? {});
      if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }
      const restored: string[] = [];
      const failed: Array<{ siteId: string; error: string }> = [];
      for (const siteId of body.data.siteIds) {
        try {
          const trashed = await ctx.repo.getTrashedFavorite(canonical, siteId);
          if (!trashed) {
            failed.push({ siteId, error: "回收站里没有这条收藏" });
            continue;
          }
          const site = await ctx.repo.getSite(siteId);
          if (!site) {
            failed.push({ siteId, error: "原站点已不存在，无法恢复" });
            continue;
          }
          const result = await restoreTrashedFavorite(ctx, canonical, trashed);
          if (!result) {
            failed.push({ siteId, error: "原站点已不存在，无法恢复" });
            continue;
          }
          restored.push(siteId);
          try { await ctx.repo.recordEvent("favorite", { siteId, meta: { identity: canonical } }); } catch { /* 恢复已成功，遥测失败不改变响应 */ }
        } catch {
          failed.push({ siteId, error: "恢复失败，请稍后重试" });
        }
      }
      return { ok: true, restored, failed };
    },
  );

  /** 物理删除单条墓碑（"彻底删除"，无快照可回，调用方必须二次确认） */
  app.delete(
    "/api/me/favorites/trash/:siteId",
    { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { siteId } = req.params as { siteId: string };
      const identity = requestIdentityOf(req as never);
      if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
      if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
      const canonical = await resolveCanonicalIdentity(ctx, identity);
      const purged = await ctx.repo.purgeFavorite(canonical, siteId);
      if (!purged) { return sendError(reply, 404, undefined, "回收站里没有这条收藏"); }
      return { ok: true, purged: true };
    },
  );

  /** 物理清空回收站：必须带 confirm: true（沿用 purge_trash 的确认口径） */
  app.delete(
    "/api/me/favorites/trash",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!userDomainWriteAllowed(req as never, "favorites")) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
      if (!identity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
      const canonical = await resolveCanonicalIdentity(ctx, identity);
      const body = z.object({ confirm: z.literal(true) }).safeParse(req.body ?? {});
      if (!body.success) { return sendError(reply, 400, undefined, "清空回收站需要确认（confirm: true）"); }
      const purged = await ctx.repo.clearTrashedFavorites(canonical);
      return { ok: true, purged };
    },
  );

};

/**
 * 复活一条墓碑：addFavorite 的复活分支（清 deleted_at 并覆盖字段）。
 * 原收藏夹已不存在（被删夹）时降级成 null（未分组），调用方据此在文案里
 * 说明"原收藏夹已不存在，已恢复到未分组"——与批量同步的外夹口径一致。
 */
async function restoreTrashedFavorite(
  ctx: AppContext,
  userId: string,
  trashed: { siteId: string; folderId: string | null; note: string | null; tags: string[] | null; quickPrefix: string | null; templateUrl: string | null },
): Promise<{ favorite: unknown; folderLost: boolean } | null> {
  try {
    const added = await ctx.repo.addFavorite({
      userId,
      siteId: trashed.siteId,
      folderId: trashed.folderId,
      note: trashed.note,
      tags: trashed.tags,
      quickPrefix: trashed.quickPrefix,
      templateUrl: trashed.templateUrl,
    });
    return { favorite: added.favorite, folderLost: false };
  } catch (err) {
    if (!(err instanceof FavoriteFolderNotOwnedError)) throw err;
    const added = await ctx.repo.addFavorite({
      userId,
      siteId: trashed.siteId,
      folderId: null,
      note: trashed.note,
      tags: trashed.tags,
      quickPrefix: trashed.quickPrefix,
      templateUrl: trashed.templateUrl,
    });
    return { favorite: added.favorite, folderLost: true };
  }
}
