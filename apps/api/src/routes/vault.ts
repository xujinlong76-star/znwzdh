/**
 * E2EE 零知识云端金库同步
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {identityTrusted, resolveCanonicalIdentity, requestIdentityOf, userDomainWriteAllowed } from "./shared.ts";

import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";

/** 导入信封上限：与现有 vault PUT 同为 512KB（序列化后 envelope JSON 的字节数），不放宽。 */
const IMPORT_VAULT_MAX_BYTES = 512 * 1024;

// 注册保险库路由：保险库同步拉取 / 推送（登录用户，端到端加密）
export const vaultRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* ------------------- E2EE 零知识云端金库同步 ------------------- */

  /**
   * 读云端密文金库。服务端零知识存储，永不触碰明文。
   */
  app.get("/api/vault/sync", { config: { scope: "public", rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!rawIdentity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    // 身份合并后的旧 id 必须解析到 canonical：否则金库看起来「丢了」
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
    const vault = await ctx.repo.getUserVault(identity);
    return { ok: true, vault };
  });

  /**
   * 推送密文金库到云端中枢。
   *
   * 可选前置条件：body.version 或 `If-Match: "<version>"`（也接受裸数字 / W/ 前缀）。
   * 带上时只有云端仍是这一版才写入，否则回 409 并把最新版本交回客户端。
   * 不带时保持旧行为（无条件覆盖），兼容已有扩展与旧客户端。
   *
   * 路由级限流 30 次/分钟（M24）：此前 PUT 没有任何限流——金库 payload
   * 最大 512KB，一个客户端可以无限制地刷写（写放大 + 审计/版本膨胀）。
   * 30/min 对正常多端同步绰绰有余（客户端只在内容变化时推送）。
   */
  app.put("/api/vault/sync", { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：自建令牌 v1 只发 read，写自己的数据需 write scope
    if (!userDomainWriteAllowed(req as never)) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!rawIdentity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    // 写入同样落 canonical：旧 id 推上来的密文不能另起一行
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
    const body = z.object({
      payload: z.string().min(1).max(512 * 1024),
      version: z.number().int().min(0).optional(),
    }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }

    const ifMatch = req.headers["if-match"];
    let headerVersion = NaN;
    if (typeof ifMatch === "string") {
      const match = ifMatch.trim().match(/^(?:W\/)?"?(\d+)"?$/);
      if (match) {
        headerVersion = Number(match[1]);
      }
    }
    const expected = body.data.version ?? (Number.isFinite(headerVersion) ? headerVersion : undefined);

    if (expected === undefined) {
      const result = await ctx.repo.saveUserVault(identity, body.data.payload);
      return { ok: true, ...result };
    }

    const result = await ctx.repo.saveUserVaultIfUnchanged(identity, body.data.payload, expected);
    if (!result.ok) {
      if (result.current) reply.header("etag", `"${result.current.version}"`);
      /**
       * current === null 有两种完全不同的成因，不能合并成同一句话：
       *  - 云端金库被另一台设备清除（或已在别处注销）→ 本地版本号指向一份**已经不存在的**备份；
       *  - 云端仍有金库但版本号被推进 → 真正的「多端并发写冲突」。
       * 旧实现统一回「已被其它设备更新」，前者会被引向「先拉取最新」——而云端根本没有
       * 可拉取的内容，用户会在空循环里反复失败（WCAG 3.3.1 错误识别 / 3.3.3 纠正建议）。
       */
      if (!result.current) {
        return {
          ...sendError(reply, 409, "VAULT_CLEARED", "云端金库已被清除：本机版本号对应的云端备份已不存在"),
          current: null,
          hint: "如确认以本机配置重建云端金库，请以 version=0（表示期望云端为空）重新推送；重建后的第一版是 v1",
        };
      }
      return {
        ...sendError(reply, 409, "VERSION_CONFLICT", "版本冲突：云端金库已被其它设备更新"),
        current: result.current,
        hint: "请先从云端拉取并合并最新内容，再以返回的版本号重新推送",
      };
    }
    reply.header("etag", `"${result.version}"`);
    return { ok: true, version: result.version, updatedAt: result.updatedAt };
  });

  /**
   * 推送导入 E2EE 加密信封到云端（commit 6 Step 4）。
   *
   * 与 PUT /api/vault/sync 分表：DIY 配置已占用 user_vault_sync 的单行槽位，
   * 导入信封（EncryptedVaultEnvelope v2 全量 JSON）存 user_import_vault_sync，
   * 绝不互相覆盖（R6）。
   *
   * 请求体：{ envelope: EncryptedVaultEnvelope v2, expectedRevision?: number }。
   * 响应含新 revision；版本冲突先写冲突快照（服务端现行信封原样存一份，
   * 供客户端合并/恢复）再回 409，绝不只回空 409。
   * AAD 域隔离沿用信封内自带的 navhub:e2ee:v{version}:{purpose}，服务端不自造 AAD。
   * 上限与现有 vault PUT 同为 512KB（序列化后 envelope JSON 的字节数），不放宽。
   * 路由级限流 30 次/分钟，与 vault PUT 同口径。
   * scope 显式声明 public（route-policy 门禁：新写路由不许漏写进隐式基线；
   * 真正的闸在处理器内 identityTrusted + userDomainWriteAllowed，与
   * PUT /api/vault/sync 同级，只写调用者自己的导入信封）。
   */
  app.post("/api/vault/import-sync", { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：自建令牌 v1 只发 read，写自己的数据需 write scope
    if (!userDomainWriteAllowed(req as never)) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!rawIdentity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    // 写入同样落 canonical：旧 id 推上来的密文不能另起一行
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
    const wrappedDekSchema = z.object({
      saltHex: z.string().regex(/^[0-9a-fA-F]+$/),
      ivHex: z.string().regex(/^[0-9a-fA-F]+$/),
      cipherTextBase64: z.string().min(1),
    });
    const body = z.object({
      envelope: z.object({
        version: z.literal(2),
        cipherTextBase64: z.string().min(1),
        ivHex: z.string().regex(/^[0-9a-fA-F]+$/),
        itemCount: z.number().int().min(0),
        updatedAt: z.number().int(),
        dekAlg: z.literal("AES-256-GCM"),
        // KDF 参数以信封自带为准；范围与 commit 4 的 assertVaultKdfParams 一致（1..2_000_000），
        // 服务端不另起一套密码学参数。
        kdf: z.object({
          name: z.literal("PBKDF2"),
          hash: z.literal("SHA-256"),
          iterations: z.number().int().min(1).max(2_000_000),
        }),
        wrappedDek: z.object({
          password: wrappedDekSchema,
          recovery: wrappedDekSchema,
        }),
      }),
      expectedRevision: z.number().int().min(0).optional(),
    }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }

    const envelopeJson = JSON.stringify(body.data.envelope);
    const sizeBytes = Buffer.byteLength(envelopeJson, "utf8");
    if (sizeBytes > IMPORT_VAULT_MAX_BYTES) {
      return {
        ...sendError(reply, 413, "PAYLOAD_TOO_LARGE", "导入信封超过 512KB 上限"),
        limitBytes: IMPORT_VAULT_MAX_BYTES,
        sizeBytes,
        hint: "请分片同步，或先在客户端压缩/拆分后再推送；上限与现有 vault PUT 一致，不放宽",
      };
    }

    const result = await ctx.repo.saveImportVaultEnvelope(
      identity,
      envelopeJson,
      body.data.envelope.version,
      body.data.expectedRevision,
    );
    if (!result.ok) {
      if (!result.current) {
        return {
          ...sendError(reply, 409, "IMPORT_VAULT_CLEARED", "云端导入信封已被清除：本机 revision 对应的云端备份已不存在"),
          current: null,
          hint: "如确认以本机导入结果重建云端信封，请以 expectedRevision=0（表示期望云端为空）重新推送；重建后的第一版是 revision 1",
        };
      }
      // 409 之前先写冲突快照：服务端现行信封原样存一份，客户端凭
      // conflictSnapshotId 恢复、凭 current.envelope 合并。
      const snapshot = await ctx.repo.saveImportVaultConflictSnapshot(
        identity,
        result.current.envelope,
        result.current.revision,
      );
      reply.header("etag", `"${result.current.revision}"`);
      return {
        ...sendError(reply, 409, "IMPORT_VERSION_CONFLICT", "版本冲突：云端导入信封已被其它设备更新"),
        current: {
          revision: result.current.revision,
          envelopeVersion: result.current.envelopeVersion,
          envelope: JSON.parse(result.current.envelope) as unknown,
          updatedAt: result.current.updatedAt,
          deletedAt: result.current.deletedAt,
        },
        conflictSnapshotId: snapshot.id,
        hint: "请先用返回的 current.envelope 与本机合并，再以返回的 revision 重新推送；冲突快照已存服务端",
      };
    }
    reply.header("etag", `"${result.revision}"`);
    return { ok: true, revision: result.revision, updatedAt: result.updatedAt, envelopeVersion: body.data.envelope.version };
  });

  /**
   * 拉取当前导入 E2EE 加密信封（commit 6 Step 4 换设备解密验证用）。
   *
   * 与 POST 同表 user_import_vault_sync、同口径：
   *  - 有信封且未墓碑 → 200，信封全量 JSON + revision + etag；
   *  - 无行或已墓碑 → 404 + code IMPORT_VAULT_CLEARED（与 POST 的
   *    「无行带正 revision」同一机读码；墓碑行附 revision 供客户端识别
   *    「删」是一次更新而不是丢数据）；
   *  - 身份形状与 GET /api/vault/sync 一致（读路径不设路由级限流，
   *    与 vault GET 同口径；写路径的 30/min 只拦写放大）。
   * 服务端只存密文 envelope，不解析、不解密；解密在换设备端用口令/
   * 恢复密钥路径完成。
   */
  app.get("/api/vault/import-sync", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!rawIdentity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    // 拉取同样落 canonical：旧 id 的信封不能在新 id 下看起来「丢了」
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
    const record = await ctx.repo.getImportVaultEnvelope(identity);
    if (!record || record.deletedAt !== null) {
      return {
        ...sendError(
          reply,
          404,
          "IMPORT_VAULT_CLEARED",
          record
            ? "云端导入信封已被清除：本机 revision 对应的云端备份已不存在"
            : "云端没有导入信封：尚未完成一次加密上锁",
        ),
        current: null,
        revision: record ? record.revision : null,
        hint: "请先在本机完成一次加密上锁（Step 4），再到换设备拉取验证",
      };
    }
    reply.header("etag", `"${record.revision}"`);
    return {
      ok: true,
      envelope: JSON.parse(record.envelope) as unknown,
      revision: record.revision,
      envelopeVersion: record.envelopeVersion,
      updatedAt: record.updatedAt,
    };
  });

  /**
   * 清除云端金库。
   */
  app.delete("/api/vault/sync", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    // 个人令牌写守卫（T20）：自建令牌 v1 只发 read，写自己的数据需 write scope
    if (!userDomainWriteAllowed(req as never)) { return sendError(reply, 403, undefined, "当前令牌为只读，无法执行写操作"); }
    if (!rawIdentity) { return sendError(reply, 400, undefined, "缺少 userId 或 anonId"); }
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);
    // 删除前先读现状：审计要能回答「真删到了东西吗」，而不是只记一次调用。
    const existing = await ctx.repo.getUserVault(identity);
    await ctx.repo.deleteUserVault(identity);
    // 金库是硬删且不可撤销，属于 /me/activity 必须能看到的动作；
    // 审计写入失败不影响主操作（仓储 audit() 自带 try/catch）。
    await ctx.repo.audit({
      ip: req.ip,
      actor: identity,
      actorKind: "user",
      action: "vault.delete",
      target: "vault",
      diff: { hadVault: Boolean(existing), version: existing?.version ?? null },
    });
    // 回执只说这次调用做了什么：deleted=false 表示云端本来就没有备份。
    // 客户端若一律说「已删除你的云端备份」，用户会以为自己拥有一份其实从未存在的备份。
    return { ok: true, deleted: Boolean(existing) };
  });

};
