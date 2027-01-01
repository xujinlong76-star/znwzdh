/**
 * 用户自助账号生命周期（注册 / 邮箱验证 / 找回密码）。
 *
 * 这是「站点能否对外商用」的硬门槛：此前只有管理员口令 + GitHub OAuth，
 * 普通用户无法自助开户、无法找回账号，`password_hash` 列形同虚设。
 * 注册、邮箱验证、找回密码三者强耦合（验证与重置都依赖邮件投递），
 * 因此作为一个完整功能交付。
 *
 * 安全口径：
 *  - 一次性令牌只存 sha256，明文仅出现在邮件里；
 *  - 令牌消费是单条原子 UPDATE，防重放；
 *  - 忘记密码对「邮箱是否存在」返回同一文案，防账号枚举；
 *  - 每个写端点都有路由级限流，防刷邮件（邮件是真实成本）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { generateToken, hashPassword, hashToken, validatePassword } from "@navhub/core";

import type { AppContext } from "../context.ts";
import { resolveAccountIdentifier } from "../account-identifier.ts";
import { badRequest, conflict } from "./shared.ts";
import { sendRateLimited } from "../error-envelope.ts";

/** 令牌有效期：验证链接 24h，重置链接 1h（重置窗口越短越安全） */
export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;

/** 重发冷却：60 秒内不重复发（防邮件轰炸，路由限流 5 次/小时再兜底）；冷却后轮换令牌真重发、旧链接作废 */
const RESEND_COOLDOWN_MS = 60 * 1000;

/** 令牌/账号状态导致的可预期拒绝；事务回滚后仍按原有 400 契约返回。 */
class PasswordResetRejectedError extends Error {}

/** 会话撤销是密码重置成功的必要条件；单独标记以便失败审计与通用 500 区分。 */
class PasswordResetSessionRevocationError extends Error {}

/**
 * 邮箱格式：顶级域至少 2 个字母（`a@b.c` 不是真实邮箱，单字符 TLD 不存在）。
 * 只拦形状，不做 MX/DNS 查询——注册是高频入口，DNS 失败会把正常用户挡在门外。
 *
 * 线性实现（PR #574 CodeQL 第四轮，同型 ReDoS 根治）：旧正则
 * `/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/` 与仓储侧 EMAIL_RE 同型多项式回溯。
 * 本函数单趟扫描 + lastIndexOf 定位末点，O(n)，语义与旧正则等价：
 * 恰好一个 `@`、全串无空白、末点前域名段至少 1 字符、末点后顶级域
 * 至少 2 个 ASCII 字母（`a@b..com` 仍合法，`a@b.c`/`a@b.1c` 仍拒绝）。
 * 长度上限 254 与仓储侧 isValidEmailShape 同口径（本路由 zod 已限 200）。
 */
const EMAIL_WHITESPACE: ReadonlySet<string> = new Set([
  "\t", "\n", "\v", "\f", "\r", " ", "\u00a0", "\u1680",
  "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006",
  "\u2007", "\u2008", "\u2009", "\u200a", "\u2028", "\u2029", "\u202f",
  "\u205f", "\u3000", "\ufeff",
]);

export function isValidRegisterEmail(email: string): boolean {
  if (typeof email !== "string" || email.length < 6 || email.length > 254) return false;
  let atIndex = -1;
  for (let i = 0; i < email.length; i++) {
    const ch = email[i]!;
    if (EMAIL_WHITESPACE.has(ch)) return false;
    if (ch === "@") {
      if (atIndex !== -1) return false;
      atIndex = i;
    }
  }
  if (atIndex <= 0) return false;
  const domainStart = atIndex + 1;
  const dot = email.lastIndexOf(".");
  if (dot <= domainStart) return false;
  const tld = email.slice(dot + 1);
  if (tld.length < 2) return false;
  for (let i = 0; i < tld.length; i++) {
    const code = tld.charCodeAt(i);
    if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122))) return false;
  }
  return true;
}

function isTest(): boolean {
  return process.env.NODE_ENV === "test";
}

/**
 * 路由级限流：测试环境放开，真实环境限制为「小时级若干次」。
 * 分桶键 = IP + 邮箱（fullscan-1211 C2-F3）：trustProxy=false 的反代部署下
 * 全部访客共用 BFF 出口 IP 一个桶，一人打满注册/找回额度即全站锁死；
 * 按邮箱复合分桶后，攻击者只能锁死自己填的邮箱，正常用户互不影响。
 * 无邮箱字段的请求回退纯 IP（与改造前同口径）。
 */
function accountRateLimit(max: number, allowIdentifier = false) {
  return {
    rateLimit: {
      max: isTest() ? 10_000 : max,
      timeWindow: "1 hour",
      keyGenerator: (req: { ip: string; body?: unknown }) => {
        const body = req.body as { email?: unknown; identifier?: unknown } | null | undefined;
        const email = body?.email ?? (allowIdentifier ? body?.identifier : undefined);
        return typeof email === "string" && email.length > 0
          ? `${req.ip}|${email.trim().toLowerCase()}`
          : req.ip;
      },
    },
  };
}

/**
 * IP-only 第二桶（security-audit-a-1213 P2-1）：复合键 IP|email 防共享
 * 出口互相锁死，但轮换邮箱即可绕过单桶上限刷注册/邮件。双桶并行：
 * 复合桶（accountRateLimit）不变，另加进程内 IP 固定窗计数——阈值
 * 放宽（注册 30/小时/IP、resend 与 forgot 各 20/小时/IP），兼顾
 * trustProxy=false 下 BFF 共享出口的正常流量。Fastify rateLimit 单
 * 路由单配置，第二桶用 preHandler 实现；计数在 handler 前完成，
 * 与路由级限流同语义（成败都计数）。
 *
 * NAVHUB_ACCOUNT_IP_RATE_LIMIT_MAX 可整体覆盖三桶上限（共享出口部署
 * 调高、或测试打满小桶）；未设时测试环境放开（与 accountRateLimit
 * 同口径，避免既有套件同 IP 批量注册被误伤）。
 */
const IP_BUCKET_WINDOW_MS = 60 * 60 * 1000;
const IP_BUCKET_MAX_ENTRIES = 10_000;
const ipBuckets = new Map<string, { windowStart: number; count: number }>();

function accountIpLimit(max: number): number {
  const override = Number(process.env.NAVHUB_ACCOUNT_IP_RATE_LIMIT_MAX);
  if (Number.isFinite(override) && override > 0) return Math.floor(override);
  return isTest() ? 10_000 : max;
}

function accountIpRateLimit(bucket: string, max: number) {
  return async (
    req: { ip: string },
    reply: Parameters<typeof sendRateLimited>[0],
  ) => {
    const limit = accountIpLimit(max);
    const now = Date.now();
    const key = bucket + "|" + req.ip;
    let entry = ipBuckets.get(key);
    if (!entry || now - entry.windowStart >= IP_BUCKET_WINDOW_MS) {
      if (ipBuckets.size >= IP_BUCKET_MAX_ENTRIES) {
        for (const [k, v] of ipBuckets) {
          if (now - v.windowStart >= IP_BUCKET_WINDOW_MS) ipBuckets.delete(k);
        }
        let overflow = ipBuckets.size - IP_BUCKET_MAX_ENTRIES + 1;
        for (const k of ipBuckets.keys()) {
          if (overflow-- <= 0) break;
          ipBuckets.delete(k);
        }
      }
      entry = { windowStart: now, count: 0 };
      ipBuckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > limit) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((entry.windowStart + IP_BUCKET_WINDOW_MS - now) / 1000),
      );
      return reply.send(
        sendRateLimited(reply, {
          message: "请求过于频繁，请稍后再试",
          retryAfterSeconds,
          quota: {
            limit,
            used: entry.count,
            remaining: 0,
            resetAfterSeconds: retryAfterSeconds,
            retryAfterSeconds,
            scope: "ip",
          },
        }),
      );
    }
  };
}

// Web 已将同源 URL 收敛成路径；直接调用公开 API 时也只允许站内路径进入邮件。
function normalizeCallbackUrl(raw: string | undefined, publicUrl: string): string | null {
  if (!raw?.startsWith("/") || raw.startsWith("//") || raw.length > 2048) return null;
  try {
    const origin = new URL(publicUrl).origin;
    const url = new URL(raw, origin);
    if (url.origin !== origin || url.pathname.startsWith("//")) return null;
    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

export function buildVerifyUrl(ctx: AppContext, token: string, callbackUrl?: string, email?: string): string {
  const params = new URLSearchParams({ token });
  const target = normalizeCallbackUrl(callbackUrl, ctx.config.publicUrl);
  if (target) params.set("callbackUrl", target);
  if (email) params.set("email", email);
  return `${ctx.config.publicUrl.replace(/\/$/, "")}/auth/verify-email?${params}`;
}

function buildResetUrl(ctx: AppContext, token: string): string {
  return `${ctx.config.publicUrl.replace(/\/$/, "")}/auth/reset-password?token=${encodeURIComponent(token)}`;
}

/** 发送验证邮件；失败只记审计，不改变注册结果（用户可重新发送） */
export async function sendVerificationMail(
  ctx: AppContext,
  mail: AppContext["mail"],
  email: string,
  username: string,
  link: string,
): Promise<void> {
  const text = [
    `${username} 你好：`,
    "",
    "欢迎注册58q8。请点击下面的链接完成邮箱验证：",
    link,
    "",
    "链接 24 小时内有效，且只能使用一次。若这不是你本人的操作，请忽略本邮件。",
  ].join("\n");
  const html = `<p>${username} 你好，</p><p>欢迎注册58q8。请点击下面的链接完成邮箱验证：</p><p><a href="${link}">${link}</a></p><p>链接 24 小时内有效，且只能使用一次。若这不是你本人的操作，请忽略本邮件。</p>`;
  const result = await mail.sendMail({ to: email, subject: "【58q8】请验证你的邮箱", text, html });
  if (!result.ok) {
    await ctx.repo.audit({
      actor: "system",
      actorKind: "system",
      action: "account.verify_mail_failed",
      target: email,
      diff: { error: result.error ?? "unknown" },
    });
  }
}

/** 发送密码重置邮件 */
async function sendResetMail(
  ctx: AppContext,
  mail: AppContext["mail"],
  email: string,
  link: string,
): Promise<void> {
  const text = [
    "你好：",
    "",
    "我们收到了重置58q8账号密码的请求。请点击下面的链接设置新密码：",
    link,
    "",
    "链接 1 小时内有效，且只能使用一次。若这不是你本人的操作，请忽略本邮件，你的密码不会改变。",
  ].join("\n");
  const html = `<p>你好，</p><p>我们收到了重置58q8账号密码的请求。请点击下面的链接设置新密码：</p><p><a href="${link}">${link}</a></p><p>链接 1 小时内有效，且只能使用一次。若这不是你本人的操作，请忽略本邮件。</p>`;
  const result = await mail.sendMail({ to: email, subject: "【58q8】重置你的账号密码", text, html });
  if (!result.ok) {
    await ctx.repo.audit({
      actor: "system",
      actorKind: "system",
      action: "account.reset_mail_failed",
      target: email,
      diff: { error: result.error ?? "unknown" },
    });
  }
}

export const accountRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* ---------------- 注册 ---------------- */

  app.post(
    "/api/account/register",
    { config: { scope: "public", ...accountRateLimit(10) }, preHandler: accountIpRateLimit("register", 30) },
    async (req, reply) => {
      const body = z
        .object({
          username: z.string().min(1).max(40),
          email: z.string().min(1).max(200),
          password: z.string().min(1).max(200),
          callbackUrl: z.string().optional(),
        })
        .safeParse(req.body);
      if (!body.success) {
        return badRequest(reply, "参数无效", body.error.issues);
      }
      const email = body.data.email.trim().toLowerCase();
      const pwError = validatePassword(body.data.password);
      if (pwError) {
        return badRequest(reply, pwError);
      }
      if (!isValidRegisterEmail(email)) {
        return badRequest(reply, "邮箱格式不正确");
      }

      const result = await ctx.repo.createUserWithPassword(
        body.data.username.trim(),
        email,
        body.data.password,
      );
      if (!result.ok) {
        // 账号枚举防护（P0-2）：409 冲突分支跳过了 scrypt 哈希（~100ms），
        // 与 201 成功分支的响应时间可区分——攻击者用全新 username + 目标邮箱注册，
        // 收到 409 就等于确认了「该邮箱已注册」。哑哈希抹平时序；文案统一防枚举。
        const taken = result.reason === "username_taken" || result.reason === "email_taken";
        if (taken) {
          // 哑 scrypt：与成功路径等价耗时报错时间，关闭时序 oracle
          await hashPassword(body.data.password);
          await ctx.repo.audit({
            actor: "anonymous",
            actorKind: "anonymous",
            action: "account.register_conflict",
            target: email,
            diff: { reason: result.reason },
          }).catch(() => {
            // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
          });
        }
        const messages: Record<string, string> = {
          invalid_username: "用户名不合法",
          invalid_email: "邮箱格式不正确",
          invalid_password: "密码不符合要求",
        };
        if (taken) {
          return conflict(reply, "该标识不可用，请更换或直接登录 / 找回密码");
        }
        return conflict(reply, messages[result.reason] ?? "注册失败");
      }

      // 发验证邮件（失败不阻断注册，用户可走「重新发送」）
      const token = generateToken(32);
      await ctx.repo.createAuthToken({
        userId: result.user.id,
        purpose: "email_verification",
        tokenHash: hashToken(token),
        expiresAt: Date.now() + VERIFY_TTL_MS,
      });
      // P0-3：username 用户可控 → HTML escape 防邮件内容注入/钓鱼（与 resend 路径同口径）
      const safeName = result.user.username.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      await sendVerificationMail(ctx, ctx.mail, email, safeName, buildVerifyUrl(ctx, token, body.data.callbackUrl, email));

      await ctx.repo.audit({
        actor: result.user.id,
        actorKind: "user",
        action: "account.register",
        target: email,
      });

      reply.code(201);
      return {
        ok: true,
        user: { id: result.user.id, username: result.user.username, email: result.user.email },
        message: "注册成功，请查收邮箱完成验证",
      };
    },
  );

  /* ---------------- 邮箱验证 ---------------- */

  app.post(
    "/api/account/verify-email",
    { config: { scope: "public", ...accountRateLimit(20) } },
    async (req, reply) => {
      const body = z
        .object({ token: z.string().min(1).max(512) })
        .safeParse(req.body);
      if (!body.success) {
        reply.code(400);
        return { error: "参数无效" };
      }
      // 令牌哈希无法反查用户，故先按哈希找到候选行，再校验归属
      const row = (
        await ctx.repo.raw(
          "SELECT user_id, purpose, expires_at, consumed_at FROM auth_tokens WHERE token_hash = ? AND purpose = 'email_verification' LIMIT 1",
          [hashToken(body.data.token)],
        )
      )[0];
      if (!row) {
        reply.code(400);
        return { error: "验证链接无效或已失效" };
      }
      const consumed = await ctx.repo.consumeAuthToken({
        userId: String(row.user_id),
        purpose: "email_verification",
        tokenHash: hashToken(body.data.token),
      });
      if (!consumed) {
        reply.code(400);
        return { error: "验证链接无效或已使用" };
      }
      const verified = await ctx.repo.setUserEmailVerified(String(row.user_id));
      if (!verified) {
        reply.code(500);
        return { error: "验证状态更新失败" };
      }
      await ctx.repo.audit({
        actor: String(row.user_id),
        actorKind: "user",
        action: "account.email_verified",
      });
      return { ok: true, message: "邮箱验证成功" };
    },
  );

  /* ---------------- 重新发送验证邮件 ---------------- */

  app.post(
    "/api/account/resend-verification",
    { config: { scope: "public", ...accountRateLimit(5, true) }, preHandler: accountIpRateLimit("resend-verification", 20) },
    async (req, reply) => {
      const body = z
        .object({
          email: z.string().min(1).max(200).optional(),
          identifier: z.string().min(1).max(200).optional(),
          callbackUrl: z.string().optional(),
        })
        .safeParse(req.body);
      const identifier = body.data?.email ?? body.data?.identifier;
      if (!body.success || !identifier) {
        reply.code(400);
        return { error: "参数无效" };
      }
      const account = await resolveAccountIdentifier(ctx.repo, identifier);
      const user = account && await ctx.repo.findUserByEmail(account.email);
      // 防枚举（P0-1）：三个分支统一返回同一响应，攻击者无法区分
      // 「邮箱未注册」「已注册已验证」「已注册未验证」——审计走独立通道
      // 未配 SMTP 时不谎报“已发送”：邮件只进了日志投递（脱敏），用户收不到。
      const UNIFORM = {
        ok: true,
        message: ctx.mail.isConfigured()
          ? "若该邮箱已注册且未验证，验证邮件已发送"
          : "若该邮箱已注册且未验证，验证邮件无法发送：本站未配置邮件发送，请联系管理员",
      };
      if (!account || !user || (account.userId && user.id !== account.userId)) {
        return UNIFORM;
      }
      if (user.emailVerified) {
        return UNIFORM; // 已验证：静默 no-op（不泄露状态）
      }
      // 冷却检查+令牌轮换原子化（rotateAuthToken 同事务）：并发双发只有一个
      // rotated 并发邮件，另一个冷却期内静默返回同一文案（防枚举不变）。
      const token = generateToken(32);
      const { rotated } = await ctx.repo.rotateAuthToken({
        userId: user.id,
        purpose: "email_verification",
        tokenHash: hashToken(token),
        expiresAt: Date.now() + VERIFY_TTL_MS,
        cooldownMs: RESEND_COOLDOWN_MS,
      });
      if (!rotated) {
        return UNIFORM; // 冷却期内：不重发、旧链接仍有效
      }
      // P0-3：username 用户可控 → HTML escape 防邮件内容注入/钓鱼
      const safeName = user.username.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      // 预填只带请求者自己给出的邮箱；用户名解析结果仅作投递地址。SMTP 延迟和
      // 异常不反映到公开响应中，避免通过投递耗时/失败状态判断账号存在性。
      const link = buildVerifyUrl(ctx, token, body.data.callbackUrl, identifier.includes("@") ? account.email : undefined);
      void sendVerificationMail(ctx, ctx.mail, account.email, safeName, link).catch(() => {
        req.log.warn("重发验证邮件失败");
      });
      return UNIFORM;
    },
  );

  /* ---------------- 忘记密码 ---------------- */

  app.post(
    "/api/account/forgot-password",
    { config: { scope: "public", ...accountRateLimit(5) }, preHandler: accountIpRateLimit("forgot-password", 20) },
    async (req, reply) => {
      const body = z
        .object({ email: z.string().min(1).max(200) })
        .safeParse(req.body);
      if (!body.success) {
        reply.code(400);
        return { error: "参数无效" };
      }
      const email = body.data.email.trim().toLowerCase();
      const user = await ctx.repo.findUserByEmail(email);
      // 防枚举：无论是否存在都返回同一成功文案
      if (user) {
        // 同重发验证：冷却+轮换原子化，防并发双发两封重置邮件
        const token = generateToken(32);
        const { rotated } = await ctx.repo.rotateAuthToken({
          userId: user.id,
          purpose: "password_reset",
          tokenHash: hashToken(token),
          expiresAt: Date.now() + RESET_TTL_MS,
          cooldownMs: RESEND_COOLDOWN_MS,
        });
        if (rotated) {
          await sendResetMail(ctx, ctx.mail, email, buildResetUrl(ctx, token));
          await ctx.repo.audit({
            actor: user.id,
            actorKind: "user",
            action: "account.password_reset_requested",
            target: email,
          });
        }
      }
      // 未配 SMTP 时不谎报“已发送”：重置链接已生成并记入日志投递（脱敏），但未投递到用户邮箱。
  return {
    ok: true,
    message: ctx.mail.isConfigured()
      ? "若该邮箱已注册，重置链接已发送"
      : "若该邮箱已注册，重置链接已生成，但本站未配置邮件发送，无法投递，请联系管理员",
  };
    },
  );

  /* ---------------- 重置密码 ---------------- */

  app.post(
    "/api/account/reset-password",
    { config: { scope: "public", ...accountRateLimit(20) } },
    async (req, reply) => {
      const body = z
        .object({
          token: z.string().min(1).max(512),
          password: z.string().min(1).max(200),
        })
        .safeParse(req.body);
      if (!body.success) {
        reply.code(400);
        return { error: "参数无效" };
      }
      const pwError = validatePassword(body.data.password);
      if (pwError) {
        reply.code(400);
        return { error: pwError };
      }
      const tokenHash = hashToken(body.data.token);
      const row = (
        await ctx.repo.raw(
          "SELECT user_id FROM auth_tokens WHERE token_hash = ? AND purpose = 'password_reset' LIMIT 1",
          [tokenHash],
        )
      )[0];
      if (!row) {
        reply.code(400);
        return { error: "重置链接无效或已失效" };
      }
      const rawUserId = String(row.user_id);
      let sessionsRevoked: number;
      let betterAuthSessionsRevoked = 0;
      try {
        /**
         * token 消费、密码更新、会话撤销必须同生共死。
         *
         * 任一步失败都会让 Repository.withTransaction 回滚整条链：尤其是撤销失败时，
         * 不能留下「密码已改但旧会话仍有效」的半成品，也不能白白烧掉一次性令牌。
         * SQLite 与 PG 的仓储实现都提供真实事务，无需补偿式恢复旧密码。
         */
        sessionsRevoked = await ctx.repo.withTransaction(async () => {
          const consumed = await ctx.repo.consumeAuthToken({
            userId: rawUserId,
            purpose: "password_reset",
            tokenHash,
          });
          if (!consumed) {
            throw new PasswordResetRejectedError("重置链接无效或已使用");
          }
          const updated = await ctx.repo.updateUserPassword(rawUserId, body.data.password);
          if (!updated) {
            throw new PasswordResetRejectedError("密码不符合要求");
          }
          try {
            // users.id 可能是裸 UUID，也可能是 legacy OAuth 行；仓储会查询
            // identity_aliases 并覆盖 credentials:<uuid> 与 github:<providerId> 等全部身份。
            const legacyRevoked = await ctx.repo.revokeAllSessionsForUser(rawUserId);
            // R54：重置同时删 better-auth `session` 表行——否则重置只吊销了
            // legacy `sessions` 行，better-auth 会话 cookie 仍有效，旧会话
            // 换不掉口令等于没换（R02 的另一半）。与令牌消费/改密同一事务。
            betterAuthSessionsRevoked = await ctx.repo.runCount(
              "DELETE FROM session WHERE user_id = ?",
              [rawUserId],
            );
            return legacyRevoked;
          } catch (err) {
            throw new PasswordResetSessionRevocationError(
              err instanceof Error ? err.message : String(err),
            );
          }
        });
      } catch (err) {
        if (err instanceof PasswordResetRejectedError) {
          reply.code(400);
          return { error: err.message };
        }
        // 审计必须放在事务回滚之后，且不能盖住 fail-closed 的 500 响应。
        await ctx.repo.audit({
          actor: rawUserId,
          actorKind: "user",
          action: err instanceof PasswordResetSessionRevocationError
            ? "account.password_reset_sessions_revoke_failed"
            : "account.password_reset_failed",
        }).catch(() => {
          // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
        });
        reply.code(500);
        return { error: "密码重置失败，请稍后重试" };
      }
      await ctx.repo.audit({
        actor: rawUserId,
        actorKind: "user",
        action: "account.password_reset",
      }).catch(() => {
        // 主事务已提交：审计失败不能把已生效的重置误报成 500，否则重试只会得到 400。
      });
      return { ok: true, message: "密码已重置，请使用新密码登录", sessionsRevoked, betterAuthSessionsRevoked };
    },
  );

  /* ---------------- 查询当前账号的验证状态 ---------------- */

  app.get("/api/account/email-status", { config: { scope: "public", ...accountRateLimit(60) } }, async (req, reply) => {
    const email = typeof req.query === "object" && req.query && "email" in req.query
      ? String((req.query as { email?: string }).email ?? "").trim().toLowerCase()
      : "";
    if (!email) {
      reply.code(400);
      return { error: "缺少 email" };
    }
    // 账号枚举防护（2026-11-06 深扫 S-6）：
    // 旧实现返回 verified / registered 两个布尔，是精确的账号存在性 + 验证状态
    // oracle（60 次/小时仍可批量枚举，且 verified 便于定向钓鱼/撞库）。
    // 这是 public 路由，任何人都能查任意邮箱。改为恒定响应：不查库、不泄露任何状态。
    // 「我的邮箱验证状态」应走登录会话内的 /api/me/* 私有接口，不在这个匿名端点。
    return { ok: true };
  });
};
