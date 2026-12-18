/**
 * 终端用户身份同步（OAuth upsert）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import type { AppContext } from "../context.ts";
import { scopeSatisfies } from "../auth.ts";
import { identityAllowed, isSafeAvatarUrl, resolveCanonicalIdentity } from "./shared.ts";
import { verifyIdentityHeaders } from "../identity-signature.ts";
import { sendError } from "../error-envelope.ts";

// 注册身份路由：POST /api/users/sync（OAuth 登录后同步用户身份）
export const identityRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* --------------------- 终端用户身份同步 --------------------- */

  /**
   * OAuth 登录后由 Web 前端调用：把 GitHub 身份 upsert 进 users 表，
   * 返回 canonical userId（后续收藏夹 / 画像都用它，保证多端一致）。
   */
  app.post("/api/users/sync", async (req, reply) => {
    // 身份伪造面：开放模式保持历史行为；开启鉴权后必须带有效 token，
    // 否则任意调用方可冒用任意 provider:providerId 写入 users 表。
    if (!identityAllowed(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    // 核心键（provider/providerId）决定 users.id、avatar 是 XSS 安全边界
    //（伪协议 javascript:/data: 与协议相对 //evil 必须 400，见 auth.test 的 users/sync 头像用例），
    // 这两类走严格校验；展示字段 username/email 做幂等降级——本端点是 OAuth upsert，核心键
    // 才是事实，超长/非标准展示字段不该让整个身份同步 400（P1：此前 username>64 / email 非
    // 标准都会 400，前端 BFF 透传脏字段后每个带 SessionSync 的页面都刷红错，现已在 BFF 清洗）。
    const raw = (req.body ?? {}) as Record<string, unknown>;
    const strict = z
      .object({
        provider: z.string().min(1).default("github"),
        providerId: z.string().min(1),
        avatar: z
          .string()
          .max(500)
          .refine((v) => v.trim() === "" || isSafeAvatarUrl(v), "头像地址只支持 http(s):// 或站内相对路径 /...")
          .nullable()
          .optional(),
      })
      .safeParse(raw);
    if (!strict.success) {
      return sendError(reply, 400, undefined, "参数无效", strict.error.issues);
    }
    let username = typeof raw.username === "string" ? raw.username.trim() : "";
    if (!username) username = strict.data.providerId; // 缺省回退到 providerId，保证非空
    username = username.slice(0, 64); // 超长截断而非拒绝
    let email = typeof raw.email === "string" && raw.email.trim() !== "" ? raw.email.trim() : null;
    if (email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) email = null; // 非法邮箱不入库
    const targetId = strict.data.provider + ":" + strict.data.providerId;
    const canonicalTarget = await resolveCanonicalIdentity(ctx, targetId);

    /**
     * 身份绑定：token 即身份。
     *
     * 修复前：任何有效 token 都能指定任意 provider:providerId 写 users 表，且
     * 签名校验只对匿名请求执行——「持票」被当成了「可代表任意终端用户」。
     * 现在按三档收口：
     *   1. 令牌带 owner（个人令牌）：target 必须解析到同一个 canonical 身份；
     *   2. 无 owner 的实例令牌：鉴权模式下要求 write/admin，配了签名密钥还要验签；
     *   3. 匿名（开放模式 / 公共站签名访客）：配了密钥就必须验签（原有行为）。
     * 开放模式的匿名流程零变化。
     */
    const auth = req.auth;
    const isAnonymous = auth?.kind === "anonymous";
    let syncIdentity = canonicalTarget;
    if (auth?.ownerIdentity) {
      const canonicalOwner = await resolveCanonicalIdentity(ctx, auth.ownerIdentity);
      if (canonicalTarget !== canonicalOwner) {
        await ctx.repo.audit({
          ip: req.ip,
          actor: req.auth.actor,
          actorKind: req.auth.kind,
          action: "identity.sync_forbidden",
          target: canonicalTarget,
          diff: { reason: "owner_mismatch", tokenId: auth.tokenId ?? null },
        });
        return sendError(reply, 403, undefined, "令牌只能同步自己的身份");
      }
      syncIdentity = canonicalOwner;
    } else if (!isAnonymous) {
      if (ctx.config.authRequired && !scopeSatisfies(auth?.scopes ?? [], "write")) {
        await ctx.repo.audit({
          ip: req.ip,
          actor: req.auth.actor,
          actorKind: req.auth.kind,
          action: "identity.sync_forbidden",
          target: canonicalTarget,
          diff: { reason: "scope_too_low", tokenId: auth?.tokenId ?? null },
        });
        return sendError(reply, 403, undefined, "实例令牌同步用户身份需要 write 权限");
      }
    }
    // 没有 owner 绑定的调用方（匿名 / 实例令牌）配了签名密钥就必须证明目标身份
    if (!auth?.ownerIdentity && ctx.config.identitySecret) {
      // BFF 同时传入用户头与目标字段。preValidation 已核验该请求的用户头；
      // 仅当它与业务目标完全一致时复用该结论，否则仍必须对业务目标验签。
      // 不重复消耗同一请求的单次签名，也不改变不同请求之间的重放保护。
      const signedUser = req.headers["x-navhub-user-id"] ?? req.headers["x-user-id"];
      const verifiedForTarget =
        signedUser === targetId && Boolean(req.identitySignature?.mode) &&
        req.identitySignature?.purpose !== "anon";
      if (!verifiedForTarget) {
        const verdict = verifyIdentityHeaders({
          secret: ctx.config.identitySecret,
          identity: targetId,
          headers: req.headers as Record<string, unknown>,
          strict: ctx.config.identitySignatureStrict,
        });
        if (!verdict.ok) {
          return sendError(reply, 401, undefined, "身份签名缺失或无效");
        }
      }
    }
    const avatarRaw = strict.data.avatar;
    const user = await ctx.repo.upsertOauthUser({
      id: syncIdentity,
      username,
      email,
      avatar: avatarRaw && avatarRaw.trim() !== "" ? avatarRaw.trim() : null,
      source: strict.data.provider === "credentials" ? "local" : "github",
    });
    return user;
  });

};
