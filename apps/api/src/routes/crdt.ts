/**
 * CRDT 零冲突操作日志漫游
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { identityTrusted, requestIdentityOf, resolveCanonicalIdentity } from "./shared.ts";
import {
  clampCrdtOperation,
  compactOperationLogs,
  CRDT_OP_PAYLOAD_MAX_BYTES,
  crdtPayloadBytes,
  mergeOperationLogs,
  reduceOperationsToState,
  type CRDTOperation,
} from "@navhub/core";

import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";


// 存量日志解析：payload 存在但坏 JSON / operations 非数组 = 损坏，返回 null。
// 绝不能当空日志容错——POST 随后合流覆盖落库，存量排版无声丢失且报成功；
// GET 当空下发也会诱导客户端以空日志为基线重推。损坏一律 fail-closed 报错，
// 原始行原样保留待人工恢复；用户显式 DELETE 是自助重置路径（审计记 null）。
function parseStoredCrdtOps(payload: string): CRDTOperation[] | null {
  try {
    const parsed = JSON.parse(payload) as { operations?: unknown };
    return Array.isArray(parsed.operations) ? (parsed.operations as CRDTOperation[]) : null;
  } catch {
    return null;
  }
}

const CRDT_LOG_CORRUPT_MSG =
  "云端排版日志已损坏，本次未读写以免覆盖存量数据；请联系支持恢复，或删除云端日志后重新同步";

// 注册 CRDT 路由：同步拉取 / 推送 / 删除（public，身份签名校验）
export const crdtRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* --------------------- CRDT 零冲突操作日志漫游网络 --------------------- */

  /**
   * 拉取当前身份的 CRDT 操作日志与最新折叠状态
   */
  app.get("/api/crdt/sync", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!rawIdentity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    // 合并后旧 id 仍会从旧标签页发来：不解析就会读到一个空日志
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
    const crdtRecord = await ctx.repo.getUserVault("crdt:" + identity);
    let serverOps: CRDTOperation[] = [];
    if (crdtRecord?.payload) {
      const stored = parseStoredCrdtOps(crdtRecord.payload);
      if (stored === null) {
        return sendError(reply, 500, "crdt_log_corrupt", CRDT_LOG_CORRUPT_MSG);
      }
      // 读出时同钳：存量未来时间戳 op 若原样下发，会在客户端折叠中
      // 同样毒化 LWW；钳制后下发，下一次 POST 合流时写回定版。
      serverOps = stored.map((op) => clampCrdtOperation(op).op);
    }
    const state = reduceOperationsToState(serverOps);
    return { ok: true, operations: serverOps, state };
  });

  /**
   * 提交本地原子操作日志，与云端合流、压缩并返回最新全局状态（带 CAS 乐观锁重试防并发覆盖）
   */
  app.post(
    "/api/crdt/sync",
    {
      config: {
        scope: "public",
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 60, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!rawIdentity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    // 写入落 canonical：否则会在 `crdt:<旧id>` 另起一行孤儿日志
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
    const body = z.object({
      operations: z.array(z.object({
        id: z.string().min(1).max(100),
        type: z.enum([
          "SET_CATEGORY_PIN",
          "REORDER_CATEGORIES",
          "PIN_SITE_IN_CATEGORY",
          "UNPIN_SITE_IN_CATEGORY",
          "UPSERT_CUSTOM_CATEGORY",
          "DELETE_CUSTOM_CATEGORY",
          "UPSERT_CUSTOM_SITE",
          "DELETE_CUSTOM_SITE",
          "UPSERT_VIDEO_PROGRESS",
          "DELETE_VIDEO_PROGRESS",
        ]),
        entityId: z.string().min(1).max(200),
        payload: z.unknown(),
        timestamp: z.number().finite(),
        clientId: z.string().min(1).max(100),
      })).max(200),
    }).safeParse(req.body ?? {});

    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }

    // 单 op payload 体积上限（16KB）：payload 形态各异无法用 zod 逐字段限长，
    // 以 JSON 序列化字节数（落库形态）统一量。超限整批 413 并申报超限 op id
    // 与字节数——客户端据此拆批重推限内 op、显式报错超限 op，不静默丢。
    const oversizedOps = body.data.operations
      .map((op) => ({ id: op.id, bytes: crdtPayloadBytes(op.payload) }))
      .filter((o) => o.bytes > CRDT_OP_PAYLOAD_MAX_BYTES);
    if (oversizedOps.length > 0) {
      reply.code(413);
      return {
        ok: false,
        error: "单条操作 payload 超过体积上限",
        code: "op_payload_too_large",
        limitBytes: CRDT_OP_PAYLOAD_MAX_BYTES,
        oversizedOps,
      };
    }

    // 时间戳钳制（与同步三域 op.at 同窗口 [now−30d, now+5min]）：未来
    // 时间戳原样落库会在 LWW 折叠中永久压制同实体真实 op。入库前钳制
    // 并计数申报，客户端据此校时；钳制后的 op 随合并日志回传定版。
    const clampNow = Date.now();
    let clampedOps = 0;
    const incomingOps = (body.data.operations as CRDTOperation[]).map((op) => {
      const r = clampCrdtOperation(op, clampNow);
      if (r.clamped) clampedOps++;
      return r.op;
    });

    const crdtKey = "crdt:" + identity;
    let finalOps: CRDTOperation[] = [];
    let reduced: ReturnType<typeof reduceOperationsToState> = {
      pinnedCategoryIds: [],
      categoryOrder: [],
      pinnedSiteIdsByCategory: {},
      // 自定义分类是数组（带 items 的树），不是 map——写成 {} 会让 typecheck 直接失败
      customCategories: [],
      videoProgress: {},
    };

    // CAS 乐观锁：每轮重读最新日志再合流。重试耗尽绝不无条件覆盖——
    // 旧兜底写会把并发写者在最后一次读与兜底写之间合入的 op 覆盖丢失。
    // 耗尽时回 409 带最新 operations/state，客户端合并后重推（CRDT 标准解法，
    // 与 MCP state-sync 的冲突口径一致）。重试 5 次压低 409 频率。
    const maxRetries = 5;
    let savedOk = false;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const existing = await ctx.repo.getUserVault(crdtKey);
      let serverOps: CRDTOperation[] = [];
      if (existing?.payload) {
        const stored = parseStoredCrdtOps(existing.payload);
        if (stored === null) {
          return sendError(reply, 500, "crdt_log_corrupt", CRDT_LOG_CORRUPT_MSG);
        }
        // 存量日志里的历史未来时间戳一并钳制自愈：否则旧毒化 op
        // 在每次折叠中继续压制真实 op。钳制是 (ts, now) 的纯函数，
        // 本轮写回后定版，不会逐轮漂移（窗口内值原样保留）。
        serverOps = stored.map((op) => clampCrdtOperation(op, clampNow).op);
      }

      const merged = mergeOperationLogs(serverOps, incomingOps);
      finalOps = merged.length > 100 ? compactOperationLogs(merged) : merged;
      reduced = reduceOperationsToState(finalOps);

      const payloadStr = JSON.stringify({
        version: 1,
        operations: finalOps,
        state: reduced,
        updatedAt: Date.now(),
      });

      const expectedVersion = existing?.version ?? 0;
      const saveRes = await ctx.repo.saveUserVaultIfUnchanged(crdtKey, payloadStr, expectedVersion);
      if (saveRes.ok) {
        savedOk = true;
        break;
      }
    }

    if (!savedOk) {
      // 重试耗尽：重读最新日志原样回给客户端合并重放，本次 op 未落库。
      const latest = await ctx.repo.getUserVault(crdtKey);
      let latestOps: CRDTOperation[] = [];
      if (latest?.payload) {
        const stored = parseStoredCrdtOps(latest.payload);
        if (stored === null) {
          return sendError(reply, 500, "crdt_log_corrupt", CRDT_LOG_CORRUPT_MSG);
        }
        latestOps = stored.map((op) => clampCrdtOperation(op, clampNow).op);
      }
      reply.code(409);
      return {
        ok: false,
        error: "并发写入冲突：云端日志已被其它端推进，本次操作未落库，请合并最新日志后重推",
        code: "crdt_cas_conflict",
        operations: latestOps,
        state: reduceOperationsToState(latestOps),
        version: latest?.version ?? 0,
        clampedOps,
      };
    }

    return {
      ok: true,
      operations: finalOps,
      state: reduced,
      mergedCount: incomingOps.length,
      totalCount: finalOps.length,
      clampedOps,
    };
  });

  /**
   * 清除 CRDT 漫游日志
   */
  app.delete("/api/crdt/sync", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!rawIdentity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
    const crdtKey = "crdt:" + identity;
    // 删除前先读现状：审计记录要能区分「删掉了 N 条操作」与「本来就没有日志」。
    const existing = await ctx.repo.getUserVault(crdtKey);
    let deletedOperations: number | null = 0;
    if (existing?.payload) {
      try {
        const parsed = JSON.parse(existing.payload) as { operations?: unknown };
        deletedOperations = Array.isArray(parsed.operations) ? parsed.operations.length : null;
      } catch {
        deletedOperations = null;
      }
    }
    await ctx.repo.deleteUserVault(crdtKey);
    // 与金库删除同口径：不可逆动作必须出现在「我的操作记录」里。
    await ctx.repo.audit({
      ip: req.ip,
      actor: identity,
      actorKind: "user",
      action: "crdt.delete",
      target: "crdt",
      diff: { hadLog: Boolean(existing), operations: deletedOperations },
    });
    return { ok: true };
  });

};
