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
import { sendRateLimited } from "../error-envelope.ts";

/** 令牌有效期：验证链接 24h，重置链接 1h（重置窗口越短越安全） */
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;

/** 令牌/账号状态导致的可预期拒绝；事务回滚后仍按原有 400 契约返回。 */
class PasswordResetRejectedError extends Error {}

/** 会话撤销是密码重置成功的必要条件；单独标记以便失败审计与通用 500 区分。 */
class PasswordResetSessionRevocationError extends Error {}

/**
 * 邮箱格式：顶级域至少 2 个字母（`a@b.c` 不是真实邮箱，单字符 TLD 不存在）。
 * 只拦形状，不做 MX/DNS 查询——注册是高频入口，DNS 失败会把正常用户挡在门外。
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;

function isTest(): boolean {
  return process.env.NODE_ENV === "test";
}

/**
 * 登录失败计数（M15）：路由级 20 次/小时只限「请求数」，挡不住对着一个账号
 * 慢速撞密码（每小时 20 次、每天 480 次，弱口令早晚被撞开）。
 *
 * 同一标识连续失败 5 次 → 15 分钟内再试直接 429，不再查密码（也不再烧 scrypt）。
 * 成功登录清零；窗口外首败重新计数。进程内 Map：单进程部署够用，与
 * @fastify/rate-limit 的默认内存桶同一口径；多副本部署下每副本独立计数，
 * 仍比「只有限流」多一道按账号的闸。
 * 注意：失败计数按「归一化后的标识」分桶，`Foo@Example.com` 与 `foo@example.com`
 * 是同一个账号，必须共用一个计数器。
 */
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAX = 5;
const LOGIN_FAIL_MAX_ENTRIES = 10_000;
const loginFailures = new Map<string, { count: number; firstAt: number }>();

function loginFailureKey(identifier: string): string {
  return identifier.trim().toLowerCase();
}

function evictExpiredLoginFailures(now: number): void {
  if (loginFailures.size < LOGIN_FAIL_MAX_ENTRIES) return;
  for (const [k, v] of loginFailures) {
    if (now - v.firstAt > LOGIN_FAIL_WINDOW_MS) loginFailures.delete(k);
  }
  let overflow = loginFailures.size - LOGIN_FAIL_MAX_ENTRIES + 1;
  for (const k of loginFailures.keys()) {
    if (overflow-- <= 0) break;
    loginFailures.delete(k);
  }
}

function isLoginLocked(identifier: string, now: number): boolean {
  const entry = loginFailures.get(loginFailureKey(identifier));
  if (!entry) return false;
  if (now - entry.firstAt > LOGIN_FAIL_WINDOW_MS) {
    loginFailures.delete(loginFailureKey(identifier));
    return false;
  }
  return entry.count >= LOGIN_FAIL_MAX;
}

/**
 * 锁定还剩多少秒（B9）：从 loginFailures 里 firstAt + 15 分钟窗口实算，
 * 不是写死的 900——刚被锁与快解锁时客户端拿到的等待时间不一样。
 */
function loginLockRemainingSeconds(identifier: string, now: number): number {
  const entry = loginFailures.get(loginFailureKey(identifier));
  if (!entry) return 0;
  return Math.max(1, Math.ceil((entry.firstAt + LOGIN_FAIL_WINDOW_MS - now) / 1000));
}

/** 记一次失败；返回累计次数（到阈值时调用方记锁定审计） */
function recordLoginFailure(identifier: string, now: number): number {
  const key = loginFailureKey(identifier);
  const entry = loginFailures.get(key);
  if (!entry || now - entry.firstAt > LOGIN_FAIL_WINDOW_MS) {
    evictExpiredLoginFailures(now);
    loginFailures.set(key, { count: 1, firstAt: now });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

function clearLoginFailures(identifier: string): void {
  loginFailures.delete(loginFailureKey(identifier));
}

/** 路由级限流：测试环境放开，真实环境限制为「小时级若干次」 */
function accountRateLimit(max: number) {
  return { rateLimit: { max: isTest() ? 10_000 : max, timeWindow: "1 hour" } };
}

function buildVerifyUrl(ctx: AppContext, token: string): string {
  return `${ctx.config.publicUrl.replace(/\/$/, "")}/auth/verify-email?token=${encodeURIComponent(token)}`;
}

function buildResetUrl(ctx: AppContext, token: string): string {
  return `${ctx.config.publicUrl.replace(/\/$/, "")}/auth/reset-password?token=${encodeURIComponent(token)}`;
}

/** 发送验证邮件；失败只记审计，不改变注册结果（用户可重新发送） */
async function sendVerificationMail(
  ctx: AppContext,
  mail: AppContext["mail"],
  email: string,
  username: string,
  link: string,
): Promise<void> {
  const text = [
    `${username} 你好：`,
    "",
    "欢迎注册山羊胡。请点击下面的链接完成邮箱验证：",
    link,
    "",
    "链接 24 小时内有效，且只能使用一次。若这不是你本人的操作，请忽略本邮件。",
  ].join("\n");
  const html = `<p>${username} 你好，</p><p>欢迎注册山羊胡。请点击下面的链接完成邮箱验证：</p><p><a href="${link}">${link}</a></p><p>链接 24 小时内有效，且只能使用一次。若这不是你本人的操作，请忽略本邮件。</p>`;
  const result = await mail.sendMail({ to: email, subject: "【山羊胡】请验证你的邮箱", text, html });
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
    "我们收到了重置山羊胡账号密码的请求。请点击下面的链接设置新密码：",
    link,
    "",
    "链接 1 小时内有效，且只能使用一次。若这不是你本人的操作，请忽略本邮件，你的密码不会改变。",
  ].join("\n");
  const html = `<p>你好，</p><p>我们收到了重置山羊胡账号密码的请求。请点击下面的链接设置新密码：</p><p><a href="${link}">${link}</a></p><p>链接 1 小时内有效，且只能使用一次。若这不是你本人的操作，请忽略本邮件。</p>`;
  const result = await mail.sendMail({ to: email, subject: "【山羊胡】重置你的账号密码", text, html });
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
    { config: { scope: "public", ...accountRateLimit(10) } },
    async (req, reply) => {
      const body = z
        .object({
          username: z.string().min(1).max(40),
          email: z.string().min(1).max(200),
          password: z.string().min(1).max(200),
        })
        .safeParse(req.body);
      if (!body.success) {
        reply.code(400);
        return { error: "参数无效", detail: body.error.issues };
      }
      const email = body.data.email.trim().toLowerCase();
      const pwError = validatePassword(body.data.password);
      if (pwError) {
        reply.code(400);
        return { error: pwError };
      }
      if (!EMAIL_RE.test(email)) {
        reply.code(400);
        return { error: "邮箱格式不正确" };
      }

      const result = await ctx.repo.createUserWithPassword({
        username: body.data.username.trim(),
        email,
        password: body.data.password,
      });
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
        reply.code(409);
        if (taken) {
          return { error: "该标识不可用，请更换或直接登录 / 找回密码" };
        }
        return { error: messages[result.reason] ?? "注册失败" };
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
      await sendVerificationMail(ctx, ctx.mail, email, safeName, buildVerifyUrl(ctx, token));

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
    { config: { scope: "public", ...accountRateLimit(5) } },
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
      // 防枚举（P0-1）：三个分支统一返回同一响应，攻击者无法区分
      // 「邮箱未注册」「已注册已验证」「已注册未验证」——审计走独立通道
      // 未配 SMTP 时不谎报“已发送”：邮件只进了日志投递（脱敏），用户收不到。
  // 防枚举：两种文案与用户是否存在无关。
  const UNIFORM = {
    ok: true,
    message: ctx.mail.isConfigured()
      ? "若该邮箱已注册且未验证，验证邮件已发送"
      : "若该邮箱已注册且未验证，验证邮件无法发送：本站未配置邮件发送，请联系管理员",
  };
      if (!user) {
        return UNIFORM;
      }
      if (user.emailVerified) {
        return UNIFORM; // 已验证：静默 no-op（不泄露状态）
      }
      // 已有未消费令牌则跳过（节流：防邮件轰炸 + 防 auth_tokens 积累）
      const hasActive = await ctx.repo.hasActiveAuthToken(user.id, "email_verification");
      if (hasActive) {
        return UNIFORM; // 仍有活跃令牌：不重发（审计可见尝试但响应不变）
      }
      const token = generateToken(32);
      await ctx.repo.createAuthToken({
        userId: user.id,
        purpose: "email_verification",
        tokenHash: hashToken(token),
        expiresAt: Date.now() + VERIFY_TTL_MS,
      });
      // P0-3：username 用户可控 → HTML escape 防邮件内容注入/钓鱼
      const safeName = user.username.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      await sendVerificationMail(ctx, ctx.mail, email, safeName, buildVerifyUrl(ctx, token));
      return UNIFORM;
    },
  );

  /* ---------------- 忘记密码 ---------------- */

  app.post(
    "/api/account/forgot-password",
    { config: { scope: "public", ...accountRateLimit(5) } },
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
        const hasActive = await ctx.repo.hasActiveAuthToken(user.id, "password_reset");
        if (!hasActive) {
          const token = generateToken(32);
          await ctx.repo.createAuthToken({
            userId: user.id,
            purpose: "password_reset",
            tokenHash: hashToken(token),
            expiresAt: Date.now() + RESET_TTL_MS,
          });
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
            return await ctx.repo.revokeAllSessionsForUser(rawUserId);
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
      return { ok: true, message: "密码已重置，请使用新密码登录", sessionsRevoked };
    },
  );

  /* ---------------- 登录（next-auth 凭证流程的后端校验） ---------------- */

  app.post(
    "/api/account/login",
    { config: { scope: "public", ...accountRateLimit(20) } },
    async (req, reply) => {
      const body = z
        .object({
          identifier: z.string().min(1).max(200),
          password: z.string().min(1).max(200),
        })
        .safeParse(req.body);
      if (!body.success) {
        reply.code(400);
        return { error: "参数无效" };
      }
      // 返回 null = 用户不存在或密码错误（不区分，防账号枚举）；
      // next-auth 的 authorize 收到 null 即登录失败。
      // 失败计数先查：已锁定的标识不再查密码（M15），避免锁定期间继续烧 scrypt。
      const identifier = body.data.identifier.trim();
      if (isLoginLocked(identifier, Date.now())) {
        // B9：锁定也是 429，走统一包络；Retry-After 与 quota 里是锁里剩下的真实秒数
        const retryAfterSeconds = loginLockRemainingSeconds(identifier, Date.now());
        return sendRateLimited(reply, {
          message: "登录失败次数过多，请 15 分钟后再试",
          quota: { limit: LOGIN_FAIL_MAX, remaining: 0, retryAfterSeconds, resetAfterSeconds: retryAfterSeconds },
        });
      }
      const user = await ctx.repo.verifyUserPassword(identifier, body.data.password);
      if (!user) {
        // 每次失败都记审计（M15）：只靠 429 计数看不见「谁在被撞」；
        // 审计 target 只放标识本身，不放密码、不区分「账号不存在 / 密码错误」。
        const failures = recordLoginFailure(identifier, Date.now());
        await ctx.repo
          .audit({
            actor: "anonymous",
            actorKind: "anonymous",
            action: failures >= LOGIN_FAIL_MAX ? "account.login_locked" : "account.login_failed",
            target: identifier,
            diff: { failures },
          })
          .catch(() => {
            // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
          });
        reply.code(401);
        return { error: "邮箱/用户名或密码错误" };
      }
      clearLoginFailures(identifier);
      await ctx.repo.audit({
        actor: user.id,
        actorKind: "user",
        action: "account.login",
        target: user.email ?? undefined,
      }).catch(() => {
        // 登录成功审计是尽力而为：审计存储故障不能否定已通过的口令校验。
      });
      return {
        ok: true,
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          role: user.role,
          emailVerified: user.emailVerified,
          passwordVersion: user.passwordVersion,
        },
      };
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
