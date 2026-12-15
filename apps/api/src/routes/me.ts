/**
 * 用户中心（/api/me）
 *
 * 身份来源：由 Web 侧 BFF 根据 NextAuth 会话派生，并以
 * `x-navhub-user-id` + `x-navhub-identity-signature` 转发到中枢。
 * 这里不接受客户端自报的 userId（BFF 会剥离客户端同名头）。
 *
 * 端点：
 *  - GET    /api/me                      概览（身份、计数、画像/金库/AI 配置存在性、别名、设置）
 *  - GET    /api/me/safety               数据安全状态聚合（导出新鲜度 / 同步水位 / 金库，Phase 1）
 *  - GET    /api/me/settings             获取个人设置
 *  - PATCH  /api/me/settings             更新个人设置（含个性化、搜索引擎、打开方式、卡片密度、0-RTT、快捷键、遥测与历史保留期）
 *  - PATCH  /api/me/profile              更新个人显示资料（昵称 username / 头像 avatar）
 *  - POST   /api/me/diagnostics          执行云端账户数据完整性自检与自动修复
 *  - GET    /api/me/plugins              聚合当前用户的已安装插件、星标插件与已发表插件评价
 *  - POST   /api/me/import               合并式导入备份：收藏夹/收藏去重复用，搜索历史按上限分批并申报截断
 *  - POST   /api/me/prune                按域精细化清理云端个人数据（历史/事件画像/金库/CRDT/AI配置）
 *  - GET    /api/me/export               导出全部个人数据（JSON）
 *  - GET    /api/me/export/bookmarks.html 导出浏览器标准 Netscape 书签（HTML）
 *  - GET    /api/me/activity             我的操作记录
 *  - GET    /api/me/drama-check-states   我的短剧新集检查状态（按 dramaKey 列全部；匿名返 []）
 *  - POST   /api/me/favorites/sync       收藏增量同步
 *  - POST   /api/me/watchlist/sync       追剧清单增量同步（与收藏同一套协议）
 *  - POST   /api/me/merge                匿名数据合并到登录身份（幂等、事务、审计）
 *  - DELETE /api/me                      注销并清空云端个人数据
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { createHash } from "node:crypto";
import { generateToken, hashToken, tokenPrefixOf } from "../auth.ts";

import { httpUrl, MAX_SEARCH_QUERY_LENGTH } from "@navhub/core";
import { EXPORT_DOMAIN_LIMITS, EXPORT_FAVORITES_LIMIT, EXPORT_HISTORY_LIMIT, EXPORT_SCHEMA_VERSION, HISTORY_IMPORT_CAP, InvalidKeysetCursorError, mapSyncErrorCode, type SyncPageRequest, type UserDataImportPayload } from "@navhub/store";
import { probeCrawlUrl, runUserStatelessCrawl, validatePublicCrawlUrl } from "../crawl-engine.ts";

import type { AppContext } from "../context.ts";
import { requestIdentityOf, identityTrusted, markCursorPaginationDeprecated, userDomainWriteAllowed, isSafeAvatarUrl, isPersonalTokenIdentity, resolveTokenExpiry } from "./shared.ts";
import { sendError } from "../error-envelope.ts";
import { verifyIdentityHeaders } from "../identity-signature.ts";
import { invalidateProfileThrottle, refreshUserProfile } from "../profile-service.ts";
import { buildVerifyUrl, sendVerificationMail, VERIFY_TTL_MS } from "./account.ts";
import { recordUserCenterMetric } from "../user-center-metrics.ts";
import { ADMIN_NOTIFICATION_IDENTITY } from "../notifications.ts";

/** 前端生成的匿名 id 形态：anon-<uuid>；限制长度避免异常值写入别名表 */
const ANON_ID_RE = /^anon-[A-Za-z0-9_-]{8,80}$/;

/** 会话活跃心跳写库节流（P0）：同一 sidHash 60 秒内只写一次 SQLite，避免 BFF 多路并发写放大 */
const SESSION_ACTIVITY_THROTTLE_MS = 60_000;
const SESSION_ACTIVITY_MAX_ENTRIES = 10_000;
const sessionActivityWrittenAt = new Map<string, number>();

// 记一次会话活跃写库：同 sid 60 秒内只写一次，表满时淘汰过期
function recordSessionActivityWritten(key: string, now: number): void {
  if (sessionActivityWrittenAt.size >= SESSION_ACTIVITY_MAX_ENTRIES) {
    for (const [k, at] of sessionActivityWrittenAt) {
      if (now - at >= SESSION_ACTIVITY_THROTTLE_MS) sessionActivityWrittenAt.delete(k);
    }
    let overflow = sessionActivityWrittenAt.size - SESSION_ACTIVITY_MAX_ENTRIES + 1;
    for (const k of sessionActivityWrittenAt.keys()) {
      if (overflow-- <= 0) break;
      sessionActivityWrittenAt.delete(k);
    }
  }
  sessionActivityWrittenAt.set(key, now);
}

// 单次导入的搜索历史上限与恢复逻辑同在 store 层（user-data-import.ts 的
// HISTORY_IMPORT_CAP），这里只引用同一常量回传给界面。

const settingsPatchSchema = z
  .object({
    personalizationEnabled: z.boolean().optional(),
    favoriteSignalCutoff: z
      .number()
      .int()
      .min(0)
      .max(4_102_444_800_000) // 2100-01-01，挡住异常大值与未来时间戳
      .optional(),
    defaultSearchEngine: z.enum(["internal", "google", "baidu", "bing", "sogou", "duckduckgo", "github", "perplexity"]).optional(),
    openLinksInNewTab: z.boolean().optional(),
    cardDensity: z.enum(["comfortable", "compact", "minimal"]).optional(),
    speculativeZeroRttEnabled: z.boolean().optional(),
    daypartSceneEnabled: z.boolean().optional(),
    spotlightShortcut: z.enum(["mod+k", "slash", "both"]).optional(),
    searchHistoryEnabled: z.boolean().optional(),
    telemetryEnabled: z.boolean().optional(),
    // 数字直达总开关：按 1~9 打开速览坞站点、Ctrl+Shift+数字打开自定义快拨位（默认开）
    numberDialEnabled: z.boolean().optional(),
    historyRetentionDays: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]).optional(),
    // 账号级主题偏好：null = 显式清除（回退全站默认/系统）
    themePreference: z.enum(["light", "dark", "system"]).nullable().optional(),
    // 账号级首页隐藏模块：键名与前端 FEATURE_KEYS 对齐（此处按同一名单收口）
    hiddenHomeModules: z
      .array(z.enum(["aiFinder", "dramaCinema", "onboarding", "heroDeck", "xiaomaomao"]))
      .max(5)
      .optional(),
    // 账号级温度单位偏好：/weather 页与天气挂件同源（缺省 °C）
    tempUnit: z.enum(["celsius", "fahrenheit"]).optional(),
    // 账号级当前插件主题 slug（跨设备对账用，M2）：null = 显式清除（回系统主题）
    activePluginThemeSlug: z.string().trim().min(1).max(128).nullable().optional(),
    // 账号级天气城市偏好：null = 显式清除（回默认上海）；坐标只用于搜索 id 过期后重搜匹配
    weatherCity: z
      .object({
        id: z.string().min(1).max(64),
        name: z.string().min(1).max(64),
        region: z.string().max(64),
        country: z.string().max(64),
        timezone: z.string().min(1).max(64),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      })
      .nullable()
      .optional(),
  })
  .refine(
    (v) => Object.values(v).some((val) => val !== undefined),
    {
      message: "至少要提供一个待修改的设置项（如 personalizationEnabled 或 favoriteSignalCutoff 等）",
    },
  );

/**
 * 账号安全类路由（security-audit-a-1213 P1-1）：令牌签发/吊销、改密、
 * 注销、踢会话。个人令牌身份调用一律 403（插件级 onRequest 拦截）；
 * PATCH /api/me/profile 的邮箱字段在 handler 内单独拦截。
 */
function isAccountSecurityRoute(method: string, path: string): boolean {
  if (method === "POST" && (path === "/api/me/tokens" || path === "/api/me/password")) return true;
  if (method === "DELETE" && path === "/api/me") return true;
  if (method === "DELETE" && /^\/api\/me\/(tokens|sessions)\/[^/]+$/.test(path)) return true;
  return false;
}

// 注册我的路由：设置、画像、令牌、通知、会话与书签导出（登录用户域）
export const meRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  app.addHook("preHandler", async (req, reply) => {
    const identity = requestIdentityOf(req as never);
    if (identity && await ctx.repo.resolveIdentity(identity) === ADMIN_NOTIFICATION_IDENTITY) {
      return reply.send(sendError(reply, 403, undefined, "管理员收件箱仅可通过管理接口访问"));
    }
  });

  // 用户域写面第二轴：只读个人令牌不得调用 /api/me/* 的任何非读方法；
  // favorites 档额外允许收藏批量同步（/api/me/favorites/sync），其余写面仍需 write。
  // 插件级 onRequest 默认拒绝，新增写路由自动继承；逐 handler 补守卫正是本缺口
  // 曾经出现的原因。放在 onRequest 而非 preHandler：坏 JSON 在 body 解析阶段就会
  // 400，preHandler 来不及拒绝，会把授权失败伪装成参数错误。
  // 会话/BFF/签名身份无 owner，userDomainWriteAllowed 恒放行。
  app.addHook("onRequest", async (req, reply) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
    const path = (req.url ?? "").split("?")[0];
    const domain = path === "/api/me/favorites/sync" ? "favorites" : "write";
    if (userDomainWriteAllowed(req as never, domain)) {
      // 账号安全面第二轴（security-audit-a-1213 P1-1）：write 个人令牌此前
      // 只被只读门禁放行后即可再签发令牌续命、改密、踢全部会话、注销
      // 账号——令牌泄露即账号接管。账号安全类路由只认会话/BFF 签名身份，
      // 个人令牌身份（ownerIdentity 非空）一律 403；改绑邮箱在 profile
      // handler 内按字段拦截（onRequest 读不到 body）。
      if (isPersonalTokenIdentity(req as never) && isAccountSecurityRoute(req.method, path ?? "")) {
        return reply.send(
          sendError(reply, 403, undefined, "账号安全操作需要登录会话，个人令牌不可执行"),
        );
      }
      return;
    }
    const scopes = (req as { auth?: { scopes?: string[] } }).auth?.scopes ?? [];
    const favoritesOnly =
      scopes.includes("favorites") && !scopes.includes("write") && !scopes.includes("admin");
    // 必须 return 这个 Reply：异步钩子里裸 send 只发响应不停链，处理器随后照跑
    // （实测：403 返回的同时设置/数据仍被改写）。
    return reply.send(
      sendError(
        reply,
        403,
        undefined,
        favoritesOnly ? "当前令牌仅可写收藏，无法执行该操作" : "当前令牌为只读，无法执行写操作",
      ),
    );
  });

  // 协商缓存（T18）：maxAge=0 + etag = 「private, no-cache」+ ETag/304。
  // 概览是多表聚合（计数/设置/别名），被 /me、/me/account、/me/settings 复用；
  // 304 让设置页反复切换时省掉整次聚合与传输。private 语义由框架保证（不进共享代理）。
  app.get(
    "/api/me",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" }, cache: { maxAge: 0, etag: true } } },
    async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) {
      return sendError(reply, 401, undefined, "缺少登录身份");
    }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const [overview, settings] = await Promise.all([
      ctx.repo.getUserCenterOverview(canonical),
      ctx.repo.getUserSettings(canonical),
    ]);
    return { ok: true, ...overview, settings };
  });

  /**
   * 数据安全状态聚合（第 15 项，Phase 1）。
   *
   * 一次聚合导出审计 + 同步水位 + 金库/CRDT + 未读同步失败；服务端算好
   * overall 与 checks，客户端只展示。状态每次现算：cache-control no-store，
   * 不许缓存出旧的新鲜度。限流照 /api/me（120/分钟）。
   * 全站冷备只返回 unknown 占位（not-instrumented）且不参与 overall 计算，
   * 见 packages/store/src/repository/safety.ts 的注释。
   */
  app.get(
    "/api/me/safety",
    { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 401, undefined, "缺少登录身份");
      }
      const canonical = await ctx.repo.resolveIdentity(identity);
      reply.header("cache-control", "private, no-store");
      const safety = await ctx.repo.getUserSafetyStatus(canonical);
      return { ok: true, ...safety };
    },
  );

  /**
   * 短剧新集检查状态（U-D3 清单行「已更至第 X 集」+ U-D8「有新集 Z 部」共用）。
   *
   * 只读当前登录用户的 drama_check_states：服务端每天为关注者查到的最新集数、
   * 上次检查时间与最近一次失败原因。匿名身份返 []（匿名用户的检查状态只
   * 在本地算，不走服务端基线）；无记录返 []。个人数据：no-store。
   */
  app.get(
    "/api/me/drama-check-states",
    { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer <redacted> 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 401, undefined, "缺少登录身份");
      }
      if (identity.startsWith("anon-")) {
        reply.header("cache-control", "private, no-store");
        return { ok: true, states: [] };
      }
      const canonical = await ctx.repo.resolveIdentity(identity);
      reply.header("cache-control", "private, no-store");
      const states = await ctx.repo.listDramaCheckStates(canonical);
      return {
        ok: true,
        states: states.map((s) => ({
          dramaKey: s.dramaKey,
          latestEpisode: s.latestEpisode,
          lastCheckedAt: s.lastCheckedAt,
          lastError: s.lastError,
        })),
      };
    },
  );

  /* ------------------------- 设置 ------------------------- */

  app.get("/api/me/settings", async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    return { ok: true, settings: await ctx.repo.getUserSettings(canonical) };
  });

  app.patch("/api/me/settings", { config: { scope: "public" } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const parsed = settingsPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, undefined, "参数无效", parsed.error.issues);
    }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const settings = await ctx.repo.updateUserSettings(canonical, parsed.data);
    await ctx.repo.audit({
      ip: req.ip,
      actor: canonical,
      actorKind: "user",
      action: "user.settings_update",
      target: canonical,
      diff: parsed.data,
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    return { ok: true, settings };
  });

  /* ------------------------- 个人资料与云端自检修复 ------------------------- */

  app.patch("/api/me/profile", { config: { scope: "public" } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    if (identity.startsWith("anon-")) {
      return sendError(reply, 403, undefined, "匿名身份不支持修改云端账户资料");
    }

    const parsed = z
      .object({
        username: z.string().trim().min(1).max(40).regex(/^[^\u0000-\u001f<>]+$/, "昵称包含非法字符").optional(),
        avatar: z.string().max(500).nullable().optional(),
        // 邮箱绑定（T3）：null = 解绑。校验与注册路径同口径（保留域拒绝、
        // 小写归一、大小写不敏感唯一性，仓储层执行）；改绑新邮箱后验证
        // 状态归零并下发验证邮件（fullscan-1211 F1）。
        email: z.email().nullable().optional(),
      })
      .refine((v) => v.username !== undefined || v.avatar !== undefined || v.email !== undefined, {
        message: "至少要修改 username、avatar 或 email 之一",
      })
      .safeParse(req.body ?? {});

    if (!parsed.success) {
      return sendError(reply, 400, undefined, "参数无效", parsed.error.issues);
    }

    // 改绑/解绑邮箱是账号接管面（security-audit-a-1213 P1-1）：个人令牌
    // 身份不可执行，须登录会话；昵称/头像仍可由 write 令牌修改。
    if (parsed.data.email !== undefined && isPersonalTokenIdentity(req as never)) {
      return sendError(reply, 403, undefined, "账号安全操作需要登录会话，个人令牌不可执行");
    }

    const rawAvatar = parsed.data.avatar;
    if (typeof rawAvatar === "string" && rawAvatar.trim() !== "" && !isSafeAvatarUrl(rawAvatar)) {
      return sendError(reply, 400, undefined, "头像地址只支持 http(s):// 或站内相对路径 /...");
    }

    const canonical = await ctx.repo.resolveIdentity(identity);
    const outcome = await ctx.repo.updateUserProfileInfo(canonical, {
      username: parsed.data.username,
      avatar: rawAvatar === "" ? null : rawAvatar,
      email: parsed.data.email,
    });

    if (!outcome.ok) {
      return sendError(
        reply,
        outcome.reason === "username_taken" || outcome.reason === "email_taken" ? 409 : 400,
        undefined,
        outcome.reason === "username_taken"
          ? "该显示昵称已被占用，请更换其它名称"
          : outcome.reason === "email_taken"
            ? "该邮箱已绑定其他账号"
            : "个人资料参数无效",
      );
    }

    await ctx.repo.audit({
      ip: req.ip,
      actor: canonical,
      actorKind: "user",
      action: "user.profile_update",
      target: canonical,
      diff: { username: outcome.user.username, emailChanged: parsed.data.email !== undefined },
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });

    // 改绑了新邮箱（验证状态已在仓储层归零）：下发验证邮件，失败不阻断
    // 资料更新（用户可在账号页重发）。同步进 better-auth 的触发点在邮箱
    // 验证完成后，未验证的新邮箱不会提前进入登录面。
    let verificationSent = false;
    if (parsed.data.email && outcome.user.email && !outcome.user.emailVerified) {
      const token = generateToken();
      await ctx.repo.createAuthToken({
        userId: outcome.user.id,
        purpose: "email_verification",
        tokenHash: hashToken(token),
        expiresAt: Date.now() + VERIFY_TTL_MS,
      });
      const safeName = outcome.user.username.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      await sendVerificationMail(ctx, ctx.mail, outcome.user.email, safeName, buildVerifyUrl(ctx, token));
      verificationSent = true;
    }

    return {
      ok: true,
      verificationSent,
      user: {
        id: outcome.user.id,
        username: outcome.user.username,
        email: outcome.user.email ?? null,
        avatar: outcome.user.avatar ?? null,
        source: outcome.user.source ?? "local",
      },
    };
  });

  // 登录态改密（fullscan-1211 C2-F9）：走本仓 changeUserPassword（验当前
  // 密码 + 版本递增 + 投影同步同事务），不走 better-auth 原生
  // change-password（只改 account.password 会被后续投影同步回退旧密码，
  // 原生端点已停用）。版本递增使全部旧会话失效，前端改密成功后用新密码
  // 重新登录刷新当前会话。
  app.post(
    "/api/me/password",
    { config: { scope: "public", rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer <redacted> 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      if (identity.startsWith("anon-")) {
        return sendError(reply, 403, undefined, "匿名身份不支持修改密码");
      }
      const parsed = z
        .object({
          currentPassword: z.string().min(1).max(256),
          newPassword: z.string().min(8).max(256),
        })
        .safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendError(reply, 400, undefined, "参数无效", parsed.error.issues);
      }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const candidates = [canonical, canonical.replace(/^credentials:/, "")];
      let userId: string | null = null;
      for (const candidate of candidates) {
        const user = await ctx.repo.getUser(candidate);
        if (user) {
          userId = user.id;
          break;
        }
      }
      if (!userId) {
        return sendError(reply, 400, undefined, "该账号没有可修改的登录密码（第三方登录账号请在对应平台修改）");
      }
      const outcome = await ctx.repo.changeUserPassword(userId, parsed.data.currentPassword, parsed.data.newPassword);
      if (!outcome.ok) {
        if (outcome.reason === "wrong_current") return sendError(reply, 400, undefined, "当前密码不正确");
        if (outcome.reason === "weak_password") return sendError(reply, 400, undefined, "新密码不符合强度要求（至少 8 位且不能是常见弱密码）");
        return sendError(reply, 400, undefined, "该账号没有可修改的登录密码");
      }
      await ctx.repo.audit({
        ip: req.ip,
        actor: canonical,
        actorKind: "user",
        action: "user.password_change",
        target: canonical,
      }).catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
      return { ok: true, message: "密码已修改，全部旧会话已失效" };
    },
  );

  app.post(
    "/api/me/diagnostics",
    { config: { scope: "public", rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const canonical = await ctx.repo.resolveIdentity(identity);

      const checks: Array<{
        id: string;
        label: string;
        // 前 3 项是“检查并修复”，状态是 ok/repaired；后 3 项（第 15 项）是只读
        // 安全检查，不修复、不删数，状态用 ok/warning/critical/unknown 四态。
        status: "ok" | "repaired" | "warning" | "critical" | "unknown";
        detail: string;
      }> = [];
      let repairedCount = 0;

      // 1. 检查并自动修复悬空收藏夹引用（folder_id 指向已不存在的收藏夹）
      const orphanFavRows = await ctx.repo.raw(
        `SELECT COUNT(*) AS c FROM favorites
         WHERE user_id = ? AND deleted_at IS NULL AND folder_id IS NOT NULL
           AND folder_id NOT IN (SELECT id FROM favorite_folders WHERE user_id = ?)`,
        [canonical, canonical],
      );
      const orphanFolderCount = Number(orphanFavRows[0]?.c ?? 0);
      if (orphanFolderCount > 0) {
        await ctx.repo.run(
          `UPDATE favorites SET folder_id = NULL, updated_at = ?
           WHERE user_id = ? AND deleted_at IS NULL AND folder_id IS NOT NULL
             AND folder_id NOT IN (SELECT id FROM favorite_folders WHERE user_id = ?)`,
          [Date.now(), canonical, canonical],
        );
        repairedCount += orphanFolderCount;
        checks.push({
          id: "orphan_folders",
          label: "收藏夹归属引用完整性",
          status: "repaired",
          detail: `发现并修复了 ${orphanFolderCount} 条指向失效收藏夹的书签，已自动归回「未分组」`,
        });
      } else {
        checks.push({
          id: "orphan_folders",
          label: "收藏夹归属引用完整性",
          status: "ok",
          detail: "全部云端收藏夹引用一致，无悬空孤儿项",
        });
      }

      // 2. 检查并清理超出用户设定保留周期的过期搜索历史
      const settings = await ctx.repo.getUserSettings(canonical);
      const retentionDays = settings.historyRetentionDays || 180;
      const cutoffTs = Date.now() - retentionDays * 86_400_000;
      const expiredHistRows = await ctx.repo.raw(
        "SELECT COUNT(*) AS c FROM search_history WHERE user_id = ? AND created_at < ?",
        [canonical, cutoffTs],
      );
      const expiredHistCount = Number(expiredHistRows[0]?.c ?? 0);
      if (expiredHistCount > 0) {
        await ctx.repo.run(
          "DELETE FROM search_history WHERE user_id = ? AND created_at < ?",
          [canonical, cutoffTs],
        );
        repairedCount += expiredHistCount;
        checks.push({
          id: "history_retention",
          label: `历史保留窗口 (${retentionDays} 天) 巡检`,
          status: "repaired",
          detail: `已自动清理 ${expiredHistCount} 条超过 ${retentionDays} 天保留期的陈旧搜索记录`,
        });
      } else {
        checks.push({
          id: "history_retention",
          label: `历史保留窗口 (${retentionDays} 天) 巡检`,
          status: "ok",
          detail: `所有搜索历史均在 ${retentionDays} 天保留期内`,
        });
      }

      // 3. 校验个人设置与画像同步状态
      if (settings.personalizationEnabled) {
        invalidateProfileThrottle(canonical);
        await refreshUserProfile(ctx, canonical).catch(() => {
          // 尽力而为的附带操作：失败不影响主流程。
          return false;
        });
      }
      checks.push({
        id: "settings_and_profile",
        label: "云端偏好设置与个性化画像一致性",
        status: "ok",
        detail: settings.personalizationEnabled
          ? "偏好配置校验通过，已同步触发个性化画像实时重算"
          : "偏好配置校验通过（当前已关闭个性化画像重排）",
      });

      // 4-6. 数据安全只读检查（第 15 项）：复用 /api/me/safety 的同一聚合，
      //    只读、不修复、不删数、不计入 repairedCount。local_snapshot 是纯前端
      //    探针（JSON.parse，不读内容），不在服务端检查里。
      const safety = await ctx.repo.getUserSafetyStatus(canonical);
      for (const check of safety.checks) {
        checks.push({ ...check });
      }

      await ctx.repo.audit({
        ip: req.ip,
        actor: canonical,
        actorKind: "user",
        action: "user.diagnostics",
        target: canonical,
        diff: { repairedCount },
      }).catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });

      return {
        ok: true,
        identity: canonical,
        repairedCount,
        checks,
        checkedAt: Date.now(),
      };
    },
  );

  /* ------------------------- 我的插件、星标与评价聚合 ------------------------- */

  app.get(
    "/api/me/plugins",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const canonical = await ctx.repo.resolveIdentity(identity);

      const [installs, starRows, reviewRows] = await Promise.all([
        ctx.repo.listPluginInstallsByIdentity(canonical),
        ctx.repo.raw(
          `SELECT s.plugin_id, p.slug, p.name, p.description, s.created_at
           FROM plugin_stars s
           LEFT JOIN plugins p ON p.id = s.plugin_id
           WHERE s.identity = ?
           ORDER BY s.created_at DESC`,
          [canonical],
        ),
        ctx.repo.raw(
          `SELECT r.id, r.plugin_id, p.slug AS plugin_slug, p.name AS plugin_name,
                  r.rating, r.title, r.content, r.installed_version, r.status, r.created_at, r.updated_at
           FROM plugin_reviews r
           LEFT JOIN plugins p ON p.id = r.plugin_id
           WHERE r.identity = ?
           ORDER BY r.created_at DESC
           LIMIT 200`,
          [canonical],
        ),
      ]);

      return {
        ok: true,
        identity: canonical,
        installed: installs.map((item) => ({
          pluginId: item.install.pluginId,
          slug: item.plugin.slug,
          name: item.plugin.name,
          description: item.plugin.description ?? "",
          version: item.install.version,
          installedAt: item.install.installedAt,
        })),
        starred: starRows.map((row) => ({
          pluginId: String(row.plugin_id),
          slug: row.slug == null ? null : String(row.slug),
          name: row.name == null ? String(row.plugin_id) : String(row.name),
          description: row.description == null ? "" : String(row.description),
          category: null,
          starredAt: Number(row.created_at ?? 0),
        })),
        reviews: reviewRows.map((row) => ({
          id: String(row.id),
          pluginId: String(row.plugin_id),
          pluginSlug: row.plugin_slug == null ? null : String(row.plugin_slug),
          pluginName: row.plugin_name == null ? String(row.plugin_id) : String(row.plugin_name),
          rating: Number(row.rating ?? 5),
          title: row.title == null ? null : String(row.title),
          content: row.content == null ? null : String(row.content),
          installedVersion: String(row.installed_version ?? ""),
          status: String(row.status ?? "visible"),
          createdAt: Number(row.created_at ?? 0),
          updatedAt: Number(row.updated_at ?? 0),
        })),
      };
    },
  );

  /* ------------------------- 数据主权：导出、导入恢复、按域清理与注销 ------------------------- */

  /** 导出全部个人数据（JSON 附件；LLM 密钥已脱敏，金库只带版本元信息） */
  app.get(
    "/api/me/export",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const payload = await ctx.repo.exportUserData(canonical);
    await ctx.repo.audit({
      ip: req.ip,
      actor: canonical,
      actorKind: "user",
      action: "user.export",
      target: canonical,
      diff: {
        favorites: payload.favorites.length,
        folders: payload.favoriteFolders.length,
        searches: payload.searchHistory.items.length,
        // 第 15 项：记下这次导出是否被截断，下次打开页面才能知道“上次导出全不全”。
        // 只影响未来导出，历史导出保持 unknown（审计里没有这个字段）。
        truncated: { favorites: payload.favoritesTruncated, history: payload.searchHistory.truncated },
      },
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    recordUserCenterMetric("dataSovereignty.exportJson");
    const stamp = new Date().toISOString().slice(0, 10);
    reply.header("content-type", "application/json; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="navhub-export-${stamp}.json"`);
    return payload;
  });

  /**
   * 从导出的 JSON 备份恢复个人数据（解决「有导出无导入」的核心痛点）。
   * 幂等合并：同名收藏夹自动复用、已有收藏跳过不覆盖、偏好设置合并写回、搜索历史去重导入。
   * 返回的是「实际恢复了多少」，不是「备份里有多少」：跳过、截断、设置校验失败都要回传。
   */
  app.post(
    "/api/me/import",
    { config: { scope: "public", rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const canonical = await ctx.repo.resolveIdentity(identity);

      // 上限必须 ≥ 导出侧能产出的条数：否则用户拿一份合法备份来恢复，
      // 会因为某一个数组超长而整份被拒（收藏、收藏夹、偏好全都没导进来）。
      // 体积另有 4MB bodyLimit 兜底，这里的条数只用于拦「十万条超短记录」那种形状。
      // P1-3：schema 覆盖导出包的全部域。条数上限与导出侧同源
      // （EXPORT_DOMAIN_LIMITS / EXPORT_FAVORITES_LIMIT / EXPORT_HISTORY_LIMIT），
      // 合法备份不会被自己的上限整份拒掉；体积另有 4MB bodyLimit 兜底。
      // 恢复语义全部在 store 层 importUserData，这里只做形状校验、
      // 设置校验、未知字段申报与版本判别。
      const schema = z.object({
        schemaVersion: z.number().int().min(1).optional(),
        identity: z.string().max(200).optional(),
        exportedAt: z.number().optional(),
        favoriteFolders: z
          .array(
            z.object({
              id: z.string().min(1).max(64).optional(),
              name: z.string().trim().min(1).max(40),
            }),
          )
          .max(1000)
          .optional(),
        favorites: z
          .array(
            z.object({
              siteId: z.string().min(1).max(64),
              folderId: z.string().max(64).nullable().optional(),
              note: z.string().max(200).nullable().optional(),
              tags: z.array(z.string().max(24)).max(8).nullable().optional(),
              // Quicklinks 对：形状上限在此，成对/模板合法性在 store 层收敛
              quickPrefix: z.string().max(64).nullable().optional(),
              templateUrl: z.string().max(2048).nullable().optional(),
            }),
          )
          .max(EXPORT_FAVORITES_LIMIT)
          .optional(),
        favoritesTruncated: z.boolean().optional(),
        // 导出/导入同源口径：导出侧 pluginReviews 写 pluginSlug、pluginStars
        // 的 slug 在插件已删时为 null。旧导入 schema 只认必填 slug，含评价的
        // 官方备份整单 400。导入接受两种字段名并归一化，slug 缺失的条目
        // 按「插件不存在」计数跳过，不连坐整份备份。
        pluginStars: z
          .array(
            z.object({
              slug: z.string().trim().min(1).max(160).nullable().optional(),
              starredAt: z.number().optional(),
            }),
          )
          .max(5000)
          .optional(),
        pluginReviews: z
          .array(
            z.object({
              // 导出字段名是 pluginSlug，早期手写备份可能用 slug：两者都接受，
              // 否则真实导出包会整份 400（P1-3 修复的往返断点）；插件已删时
              // 导出写 null，导入按「插件不存在」计数跳过（与 main 口径一致）
              slug: z.string().trim().min(1).max(160).nullable().optional(),
              pluginSlug: z.string().trim().min(1).max(160).nullable().optional(),
              rating: z.number().int().min(1).max(5),
              title: z.string().max(200).nullable().optional(),
              content: z.string().max(4000).nullable().optional(),
              authorReply: z.string().max(4000).nullable().optional(),
              helpfulCount: z.number().int().min(0).optional(),
            }),
          )
          .max(1000)
          .optional(),
        pluginInstalls: z
          .array(
            z.object({
              pluginId: z.string().max(64).optional(),
              slug: z.string().trim().max(160).nullable().optional(),
              version: z.string().max(64).optional(),
              installedAt: z.number().optional(),
              removedAt: z.number().nullable().optional(),
              disabledAt: z.number().nullable().optional(),
              meta: z.unknown().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.pluginInstalls)
          .optional(),
        pluginReviewHelpfulVotes: z
          .array(
            z.object({
              reviewId: z.string().min(1).max(64),
              createdAt: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.pluginReviewHelpfulVotes)
          .optional(),
        watchEntries: z
          .array(
            z.object({
              key: z.string().min(1).max(200),
              title: z.string().max(200).optional(),
              platformSiteId: z.string().max(64).optional(),
              platformTitle: z.string().max(200).optional(),
              playUrl: z.string().max(2048).optional(),
              icon: z.string().max(2048).nullable().optional(),
              episode: z.number().int().min(0).optional(),
              priority: z.enum(["high", "normal"]).optional(),
              cadence: z
                .object({
                  kind: z.enum(["daily", "weekly", "finished", "unknown"]),
                  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
                })
                .optional(),
              remind: z.boolean().optional(),
              dismissedOn: z.string().max(16).nullable().optional(),
              lastProgressAt: z.number().optional(),
              createdAt: z.number().optional(),
              updatedAt: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.watchEntries)
          .optional(),
        // 考试关注已整删（2026-12-11）：旧备份带此字段时接住申报忽略，不恢复
        examFollows: z.unknown().optional(),
        customSites: z
          .array(
            z.object({
              title: z.string().trim().min(1).max(120),
              url: z.string().trim().min(1).max(2048),
              note: z.string().max(500).nullable().optional(),
              sortOrder: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.customSites)
          .optional(),
        wantedSearches: z
          .array(
            z.object({
              query: z.string().trim().min(1).max(MAX_SEARCH_QUERY_LENGTH),
              correctedQuery: z.string().max(MAX_SEARCH_QUERY_LENGTH).nullable().optional(),
              status: z.string().max(16).optional(),
              notifiedSiteId: z.string().max(64).nullable().optional(),
              notifiedAt: z.number().nullable().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.wantedSearches)
          .optional(),
        publicPages: z
          .array(
            z.object({
              slug: z.string().trim().min(1).max(64),
              title: z.string().trim().min(1).max(120),
              description: z.string().max(500).nullable().optional(),
              folderId: z.string().max(64).nullable().optional(),
              status: z.string().max(16).optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.publicPages)
          .optional(),
        sceneSubmissions: z
          .array(
            z.object({
              id: z.string().min(1).max(64),
              title: z.string().trim().min(1).max(120),
              description: z.string().max(1000).nullable().optional(),
              steps: z.array(z.string().max(500)).max(64).optional(),
              sceneId: z.string().max(64).nullable().optional(),
              status: z.string().max(16).optional(),
              xpAwarded: z.number().int().min(0).optional(),
              createdAt: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.sceneSubmissions)
          .optional(),
        sceneFavorites: z
          .array(
            z.object({
              sceneId: z.string().min(1).max(64),
              createdAt: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.sceneFavorites)
          .optional(),
        comparisonSnapshots: z
          .array(
            z.object({
              id: z.string().min(1).max(64),
              siteIds: z.array(z.string().max(64)).max(64).optional(),
              items: z.unknown().optional(),
              createdAt: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.comparisonSnapshots)
          .optional(),
        comparisonSnapshotShares: z
          .array(
            z.object({
              id: z.string().max(64).optional(),
              snapshotId: z.string().min(1).max(64),
              slug: z.string().trim().min(1).max(64),
              publishedFields: z.array(z.string().max(64)).max(32).optional(),
              publishedJson: z.unknown().optional(),
              status: z.string().max(16).optional(),
              createdAt: z.number().optional(),
              updatedAt: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.comparisonSnapshotShares)
          .optional(),
        sitePrices: z
          .array(
            z.object({
              siteId: z.string().min(1).max(64),
              amountMinor: z.number().int().min(0),
              currency: z.string().min(1).max(8),
              period: z.string().min(1).max(16),
              freeTierLimit: z.string().max(200).nullable().optional(),
              sourceType: z.string().min(1).max(16),
              sourceUrl: z.string().max(2048).nullable().optional(),
              verifiedAt: z.number().optional(),
              updatedAt: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.sitePrices)
          .optional(),
        workspaces: z
          .array(
            z.object({
              key: z.string().min(1).max(300),
              payload: z.string().max(1_000_000).nullable().optional(),
              updatedAt: z.number().optional(),
            }),
          )
          .max(EXPORT_DOMAIN_LIMITS.workspaces)
          .optional(),
        crdt: z
          .object({
            exists: z.boolean().optional(),
            payload: z.string().max(2_000_000).nullable().optional(),
            updatedAt: z.number().optional(),
          })
          .nullable()
          .optional(),
        llmConfig: z
          .object({
            model: z.string().max(200),
            baseUrl: z.string().max(2048),
            timeoutMs: z.number().nullable().optional(),
            jsonMode: z.string().max(64).nullable().optional(),
            allowPrivateNetwork: z.boolean().nullable().optional(),
            updatedAt: z.number().optional(),
          })
          .nullable()
          .optional(),
        pluginAuthorProfile: z
          .object({
            displayName: z.string().max(80).nullable().optional(),
            bio: z.string().max(500).nullable().optional(),
            avatar: z.string().max(2048).nullable().optional(),
            links: z
              .object({
                homepage: z.string().max(2048).optional(),
                github: z.string().max(2048).optional(),
                x: z.string().max(2048).optional(),
              })
              .optional(),
            donateUrl: z.string().max(2048).nullable().optional(),
          })
          .nullable()
          .optional(),
        truncatedDomains: z.array(z.string().max(64)).max(32).optional(),
        searchHistory: z
          .union([
            z.object({
              items: z
                .array(
                  z.object({
                    query: z.string().trim().min(1).max(MAX_SEARCH_QUERY_LENGTH),
                    resultCount: z.number().int().min(0).optional(),
                  }),
                )
                .max(EXPORT_HISTORY_LIMIT)
                .optional(),
              truncated: z.boolean().optional(),
            }),
            z
              .array(
                z.object({
                  query: z.string().trim().min(1).max(MAX_SEARCH_QUERY_LENGTH),
                  resultCount: z.number().int().min(0).optional(),
                }),
              )
              .max(EXPORT_HISTORY_LIMIT),
          ])
          .optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
        growthSnapshot: z.unknown().optional(),
        searchHistoryOffset: z.number().int().min(0).max(1_000_000).optional(),
        // 以下为「只申报不恢复」的导出域：接住它们是为了进 ignoredFields
        // 申报，而不是被 zod 静默剥离假装不存在
        profile: z.unknown().optional(),
        eventsSummary: z.unknown().optional(),
        user: z.unknown().optional(),
        vault: z.unknown().optional(),
        submissionOwners: z.unknown().optional(),
      });

      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const tooBig = parsed.error.issues.filter((i) => i.code === "too_big");
        return sendError(
          reply,
          400,
          undefined,
          tooBig.length
            ? `备份里有字段超出单次可接受的最大条数：${tooBig.map((i) => i.path.join(".") || "(root)").join("、")}`
            : "导入的备份 JSON 格式无效",
          parsed.error.issues,
        );
      }

      // 备份比当前服务新：明确拒绝并告知行动（升级），而不是按 zod 报错堆崩一脸
      const backupVersion = parsed.data.schemaVersion ?? 1;
      if (backupVersion > EXPORT_SCHEMA_VERSION) {
        return sendError(reply, 400, undefined, `备份格式版本较新（v${backupVersion}），当前服务只支持 v${EXPORT_SCHEMA_VERSION}；请先升级山羊胡再导入这份备份。`);
      }

      // 设置先过 settingsPatchSchema：校验结果（补丁或错误）交给 store 恢复
      let settingsPatch: UserDataImportPayload["settingsPatch"] = null;
      let settingsError: string | null = null;
      if (parsed.data.settings && typeof parsed.data.settings === "object") {
        const candidate = settingsPatchSchema.safeParse(parsed.data.settings);
        if (candidate.success) settingsPatch = candidate.data;
        else settingsError = candidate.error.issues[0]?.message ?? "设置字段不符合当前格式";
      }

      // 未知顶层键不静默吞掉：备份里有、schema 不认识的字段逐个申报
      const knownKeys = new Set(Object.keys(schema.shape));
      const rawBody = (req.body ?? {}) as Record<string, unknown>;
      const unknownFields = Object.keys(rawBody).filter((k) => !knownKeys.has(k));

      const payload: UserDataImportPayload = {
        identity: parsed.data.identity,
        favoriteFolders: parsed.data.favoriteFolders,
        favorites: parsed.data.favorites,
        favoritesTruncated: parsed.data.favoritesTruncated,
        searchHistory: parsed.data.searchHistory,
        searchHistoryOffset: parsed.data.searchHistoryOffset,
        settingsPatch,
        settingsError,
        growthSnapshot: parsed.data.growthSnapshot,
        pluginStars: (parsed.data.pluginStars ?? []).map((s) => ({
          slug: (s.slug ?? "").trim(),
          starredAt: s.starredAt,
        })),
        pluginReviews: (parsed.data.pluginReviews ?? []).map((r) => ({
          slug: (r.slug ?? r.pluginSlug ?? "").trim(),
          rating: r.rating,
          title: r.title ?? null,
          content: r.content ?? null,
          authorReply: r.authorReply ?? null,
          helpfulCount: r.helpfulCount,
        })),
        pluginInstalls: parsed.data.pluginInstalls,
        pluginReviewHelpfulVotes: parsed.data.pluginReviewHelpfulVotes,
        watchEntries: (parsed.data.watchEntries ?? []).map((w) => ({
          ...w,
          // cadence 归一到 store 的 WatchCadence 联合形态（weekly 必带 weekdays）
          cadence:
            w.cadence?.kind === "weekly"
              ? { kind: "weekly" as const, weekdays: w.cadence.weekdays ?? [] }
              : w.cadence
                ? { kind: w.cadence.kind }
                : undefined,
        })),
        examFollows: parsed.data.examFollows,
        customSites: parsed.data.customSites,
        wantedSearches: parsed.data.wantedSearches,
        publicPages: parsed.data.publicPages,
        sceneSubmissions: parsed.data.sceneSubmissions,
        sceneFavorites: parsed.data.sceneFavorites,
        comparisonSnapshots: parsed.data.comparisonSnapshots,
        comparisonSnapshotShares: parsed.data.comparisonSnapshotShares,
        sitePrices: parsed.data.sitePrices,
        workspaces: parsed.data.workspaces,
        crdt: parsed.data.crdt
          ? {
              exists: parsed.data.crdt.exists,
              payload: parsed.data.crdt.payload ?? null,
              updatedAt: parsed.data.crdt.updatedAt,
            }
          : null,
        llmConfig: parsed.data.llmConfig
          ? {
              model: parsed.data.llmConfig.model,
              baseUrl: parsed.data.llmConfig.baseUrl,
              timeoutMs: parsed.data.llmConfig.timeoutMs ?? null,
              jsonMode: parsed.data.llmConfig.jsonMode ?? null,
              allowPrivateNetwork: parsed.data.llmConfig.allowPrivateNetwork ?? null,
              updatedAt: parsed.data.llmConfig.updatedAt ?? 0,
            }
          : null,
        pluginAuthorProfile: parsed.data.pluginAuthorProfile,
        truncatedDomains: parsed.data.truncatedDomains,
        profile: parsed.data.profile,
        eventsSummary: parsed.data.eventsSummary,
        user: parsed.data.user,
        vault: parsed.data.vault,
        submissionOwners: parsed.data.submissionOwners,
      };

      const result = await ctx.repo.importUserData(canonical, payload);
      const ignoredFields = [...result.ignoredFields, ...unknownFields];
      await ctx.repo.audit({
        ip: req.ip,
        actor: canonical,
        actorKind: "user",
        action: "user.import",
        target: canonical,
        diff: {
          foldersImported: result.foldersImported,
          favoritesImported: result.favoritesImported,
          favoritesSkipped: result.favoritesSkipped,
          favoritesSkippedMissingSite: result.favoritesSkippedMissingSite,
          searchesImported: result.searchesImported,
          searchesSkippedDuplicate: result.searchesSkippedDuplicate,
          searchesTruncated: result.searchesTruncated,
          settingsRestored: result.settingsRestored,
          settingsError: result.settingsError,
          starsImported: result.starsImported,
          reviewsImported: result.reviewsImported,
          installsImported: result.installsImported,
          watchImported: result.watchImported,
          ignoredFields,
        },
      }).catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });

      return {
        ok: true,
        identity: canonical,
        foldersImported: result.foldersImported,
        favoritesImported: result.favoritesImported,
        favoritesSkipped: result.favoritesSkipped,
        favoritesSkippedMissingSite: result.favoritesSkippedMissingSite,
        searchesImported: result.searchesImported,
        searchesSkippedDuplicate: result.searchesSkippedDuplicate,
        searchesTruncated: result.searchesTruncated,
        settingsRestored: result.settingsRestored,
        settingsError: result.settingsError,
        backupHistoryTruncated: result.backupHistoryTruncated,
        backupFavoritesTruncated: result.backupFavoritesTruncated,
        backupTruncatedDomains: result.backupTruncatedDomains,
        historyExportLimit: EXPORT_HISTORY_LIMIT,
        historyImportCap: HISTORY_IMPORT_CAP,
        nextHistoryOffset: result.nextHistoryOffset,
        starsImported: result.starsImported,
        starsSkippedDuplicate: result.starsSkippedDuplicate,
        starsSkippedMissing: result.starsSkippedMissing,
        reviewsImported: result.reviewsImported,
        reviewsSkippedMissing: result.reviewsSkippedMissing,
        reviewsSkippedNotInstalled: result.reviewsSkippedNotInstalled,
        reviewsSkippedInvalid: result.reviewsSkippedInvalid,
        installsImported: result.installsImported,
        installsRemovedRestored: result.installsRemovedRestored,
        installsSkippedDuplicate: result.installsSkippedDuplicate,
        installsSkippedMissing: result.installsSkippedMissing,
        installsSkippedVersion: result.installsSkippedVersion,
        votesImported: result.votesImported,
        votesSkippedDuplicate: result.votesSkippedDuplicate,
        votesSkippedMissing: result.votesSkippedMissing,
        votesSkippedSelf: result.votesSkippedSelf,
        watchImported: result.watchImported,
        watchSkipped: result.watchSkipped,
        customSitesImported: result.customSitesImported,
        customSitesSkippedDuplicate: result.customSitesSkippedDuplicate,
        customSitesSkippedCap: result.customSitesSkippedCap,
        wantedSearchesImported: result.wantedSearchesImported,
        wantedSearchesSkippedDuplicate: result.wantedSearchesSkippedDuplicate,
        wantedSearchesSkippedCap: result.wantedSearchesSkippedCap,
        publicPagesImported: result.publicPagesImported,
        publicPagesSkippedDuplicate: result.publicPagesSkippedDuplicate,
        publicPagesSkippedSlugTaken: result.publicPagesSkippedSlugTaken,
        sceneSubmissionsImported: result.sceneSubmissionsImported,
        sceneSubmissionsSkippedDuplicate: result.sceneSubmissionsSkippedDuplicate,
        sceneFavoritesImported: result.sceneFavoritesImported,
        sceneFavoritesSkippedDuplicate: result.sceneFavoritesSkippedDuplicate,
        snapshotsImported: result.snapshotsImported,
        snapshotsRebuilt: result.snapshotsRebuilt,
        snapshotsSkippedDuplicate: result.snapshotsSkippedDuplicate,
        snapshotSharesImported: result.snapshotSharesImported,
        snapshotSharesSkippedDuplicate: result.snapshotSharesSkippedDuplicate,
        snapshotSharesSkippedSlugTaken: result.snapshotSharesSkippedSlugTaken,
        snapshotSharesSkippedMissingSnapshot: result.snapshotSharesSkippedMissingSnapshot,
        sitePricesImported: result.sitePricesImported,
        sitePricesSkippedNewer: result.sitePricesSkippedNewer,
        sitePricesSkippedMissingSite: result.sitePricesSkippedMissingSite,
        workspacesRestored: result.workspacesRestored,
        workspacesSkippedNewer: result.workspacesSkippedNewer,
        crdtRestored: result.crdtRestored,
        crdtSkippedNewer: result.crdtSkippedNewer,
        llmConfigRestored: result.llmConfigRestored,
        llmConfigNeedsKey: result.llmConfigNeedsKey,
        authorProfileRestored: result.authorProfileRestored,
        authorProfileError: result.authorProfileError,
        favoritesExportLimit: EXPORT_FAVORITES_LIMIT,
        /** 备份里存在但未恢复的字段/域（含未知顶层键）：如实申报，绝不静默剥离 */
        ignoredFields,
      };
    },
  );

  /**
   * 按域精细化清理云端个人数据（告别「只能整号删除」的一刀切痛点）。
   */
  app.post(
    "/api/me/prune",
    { config: { scope: "public", rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const canonical = await ctx.repo.resolveIdentity(identity);

      const schema = z.object({
        domains: z
          .array(z.enum(["search_history", "events_profile", "vault", "crdt", "llm_config"]))
          .min(1)
          .max(5),
      });

      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendError(reply, 400, undefined, "请选择至少一个要清理的数据域", parsed.error.issues);
      }

      const pruned: Record<string, number> = {};
      for (const domain of parsed.data.domains) {
        if (domain === "search_history") {
          pruned.search_history = await ctx.repo.runCount(
            "DELETE FROM search_history WHERE user_id = ?",
            [canonical],
          );
        } else if (domain === "events_profile") {
          const evCount = await ctx.repo.runCount("DELETE FROM events WHERE identity = ?", [canonical]);
          const pfCount = await ctx.repo.runCount("DELETE FROM user_profiles WHERE user_id = ?", [canonical]);
          pruned.events_profile = evCount + pfCount;
          invalidateProfileThrottle(canonical);
        } else if (domain === "vault") {
          pruned.vault = await ctx.repo.runCount(
            "DELETE FROM user_vault_sync WHERE user_id = ?",
            [canonical],
          );
        } else if (domain === "crdt") {
          pruned.crdt = await ctx.repo.runCount(
            "DELETE FROM user_vault_sync WHERE user_id = ?",
            ["crdt:" + canonical],
          );
        } else if (domain === "llm_config") {
          pruned.llm_config = await ctx.repo.runCount(
            "DELETE FROM user_llm_configs WHERE identity = ?",
            [canonical],
          );
        }
      }

      await ctx.repo.audit({
        ip: req.ip,
        actor: canonical,
        actorKind: "user",
        action: "user.prune",
        target: canonical,
        diff: pruned,
      }).catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });

      return { ok: true, identity: canonical, pruned };
    },
  );

  /**
   * 我的操作记录：用户可见的数据主权面板（M10）。
   * 数据源是既有 audit_logs（user.export / user.delete / identity.merge / workspace:*），
   * 只暴露 action / target / 时间；IP 与内部 diff 不外传。
   */
  /**
   * 访问历史（T23）：events kind=click 按身份分页，附带站点展示信息。
   * 清理入口复用既有 DELETE /api/profile/signals/click（按信号类型清，
   * 收藏与搜索历史不动）。数据本就在采集——这里只是把它交还给用户。
   */
  app.get(
    "/api/me/visits",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) return sendError(reply, 401, "UNAUTHORIZED", "身份未受信：需要 Bearer token 或有效的身份签名");
      const identity = requestIdentityOf(req as never);
      if (!identity) return sendError(reply, 401, "UNAUTHORIZED", "缺少登录身份");
      const canonical = await ctx.repo.resolveIdentity(identity);
      // 逐字段 catch + limit 钳制：任一字段非法只丢该字段，不要整份
      // safeParse 失败后静默回落第一页（翻页拿到重复页且无信号）。
      const query = z
        .object({
          limit: z.coerce.number().int().min(1).transform((v) => Math.min(v, 50)).optional().catch(undefined),
          offset: z.coerce.number().int().min(0).optional().catch(undefined),
          // Keyset 游标（M12）：传了就走 WHERE id > (?) 谓词，不再 OFFSET。
          // @deprecated 游标分页已废弃（仍可用）：请用 limit/offset 翻页。
          cursor: z.string().max(4096).optional(),
        })
        .safeParse(req.query ?? {});
      const limit = query.success ? (query.data.limit ?? 20) : 20;
      const offset = query.success ? (query.data.offset ?? 0) : 0;
      // 无效游标由全局错误处理器映射成 400 INVALID_CURSOR。
      const cursor = query.success && typeof query.data.cursor === "string" && query.data.cursor ? query.data.cursor : undefined;
      if (cursor) markCursorPaginationDeprecated(reply);
      const [page, total] = await Promise.all([
        ctx.repo.listVisitsPage(canonical, limit, offset, cursor),
        ctx.repo.countVisits(canonical),
      ]);
      const siteMap = await ctx.repo.getSitesByIds([...new Set(page.items.map((v) => v.siteId))]);
      return {
        ok: true,
        total,
        hasMore: page.hasMore,
        nextOffset: offset + page.items.length,
        nextCursor: page.nextCursor ?? null,
        items: page.items.map((v) => {
          const site = siteMap.get(v.siteId) ?? null;
          return {
            id: v.id,
            siteId: v.siteId,
            at: v.at,
            site: site ? { id: site.id, title: site.title, url: site.url, description: site.description ?? null } : null,
          };
        }),
      };
    },
  );

  /* --------------------------- 会话治理（T8） --------------------------- */

  /**
   * 会话活跃登记 + 吊销核对（BFF 每次代理 /api/me/* 时调用一次）。
   * sid 原文不出 Web 侧：库里只落 sha256。无行 = 旧会话（fail-open 未吊销），
   * revoked 非空 = 用户已踢出，BFF 负责把后续请求打成 401。
   */
  app.post(
    "/api/me/sessions/check",
    { config: { scope: "public", rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 1200, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const body = z
        .object({
          sid: z.string().min(8).max(128),
          userAgent: z.string().max(300).nullable().optional(),
          expiresAt: z.number().int().positive().optional(),
          issuedAt: z.number().int().positive().optional(),
          passwordVersion: z.number().int().nonnegative().optional(),
        })
        .safeParse(req.body ?? {});
      if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const sidHash = createHash("sha256").update(body.data.sid).digest("hex");
      // 先核对再登记：登记会建行，无行兜底须在建行前查。
      const revoked = await ctx.repo.isSessionRevoked(
        sidHash,
        canonical,
        body.data.issuedAt,
        body.data.passwordVersion,
      );
      if (revoked) return { ok: true, revoked: true };
      const throttleKey = `${sidHash}:${canonical}`;
      const now = Date.now();
      const lastWritten = sessionActivityWrittenAt.get(throttleKey) ?? 0;
      if (now - lastWritten >= SESSION_ACTIVITY_THROTTLE_MS) {
        // 过期时间缺失时给 7 天兜底：老客户端不带 expiresAt 也不至于把行写成永不过期
        const expiresAt = body.data.expiresAt ?? now + 7 * 86_400_000;
        await ctx.repo.upsertSessionActivity({
          token: sidHash,
          userId: canonical,
          userAgent: body.data.userAgent ?? null,
          expiresAt,
        });
        recordSessionActivityWritten(throttleKey, now);
      }
      return { ok: true, revoked };
    },
  );

  /* --------------------- 用户级 API 令牌（T20） --------------------- */

  /**
   * 自建个人令牌：MCP 与自建脚本等外部客户端第一次可以持「自己的」凭据
   * 读写（默认只读；创建时显式勾选可获 write）自己的用户域数据——收藏/历史/画像/金库在路由层把 owner
   * 令牌解析为该用户身份（requestIdentityOf），自称头不可能覆盖真实凭据。
   * 明文只在创建响应里出现一次，库里只有 sha256。
   */
  app.post("/api/me/tokens", { config: { scope: "public", rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    if (identity.startsWith("anon-")) { return sendError(reply, 403, undefined, "匿名身份不支持创建 API 令牌"); }
    const body = z
      .object({
        name: z.string().trim().min(1).max(40),
        /** 权限档位（P1 按域收敛）：read=只读；favorites=只读+收藏写；write=全部用户域写 */
        permission: z.enum(["read", "favorites", "write"]).optional(),
        /**
         * 注意 write 的边界：只覆盖**用户域**（收藏/历史/画像/金库/工作区/CRDT）。
         * 实例级写面（站点/类目/标签/合集/任务/插件治理）由 server.ts 的
         * evaluateInstanceWrite 拦截——个人令牌即使带 write 也会 403。
         */
        /** 兼容旧客户端：write:true 等价 permission=write（permission 显式给定时优先） */
        write: z.boolean().optional(),
        /**
         * 有效期天数（security-audit-a-1213 P1-2，与管理员令牌同一策略
         * resolveTokenExpiry）：省略落策略上限（默认 365 天）；可传更短；
         * 显式 null = 请求永久，默认拒绝（NAVHUB_TOKEN_ALLOW_PERMANENT 放行）。
         */
        expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
      })
      .safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }
    const maxLifetimeMs = ctx.config.tokenPolicy.maxLifetimeDays > 0
      ? ctx.config.tokenPolicy.maxLifetimeDays * 86_400_000
      : 0;
    const rawExpiry = body.data.expiresAt;
    let resolvedExpiresAt: number | null;
    if (rawExpiry === undefined) {
      resolvedExpiresAt = maxLifetimeMs === 0 ? null : Date.now() + maxLifetimeMs;
    } else if (rawExpiry === null) {
      if (!ctx.config.tokenPolicy.allowPermanentTokens) {
        return sendError(reply, 400, undefined, "本实例禁止签发永不过期的个人令牌，请指定 expiresAt 或由管理员开启 NAVHUB_TOKEN_ALLOW_PERMANENT");
      }
      resolvedExpiresAt = null;
    } else {
      if (rawExpiry <= Date.now()) {
        return sendError(reply, 400, undefined, "expiresAt 必须是未来的时间戳");
      }
      if (maxLifetimeMs > 0 && rawExpiry - Date.now() > maxLifetimeMs + 60_000) {
        return sendError(reply, 400, undefined, `expiresAt 超出最长有效期（${ctx.config.tokenPolicy.maxLifetimeDays} 天）`);
      }
      resolvedExpiresAt = rawExpiry;
    }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const count = (await ctx.repo.listApiTokensByOwner(canonical)).length;
    if (count >= 10) { return sendError(reply, 409, undefined, "个人令牌数量已达上限（10 条），请先吊销不用的令牌"); }
    const permission = body.data.permission ?? (body.data.write ? "write" : "read");
    // 有效期与管理员令牌同一口径：省略落上限（默认 365 天）、禁止默认永久。
    // 此前不传 expiresAt 落 NULL，个人令牌永久有效（P1-2）。
    const expiry = resolveTokenExpiry(
      ctx.config.tokenPolicy,
      body.data.expiresInDays === undefined
        ? undefined
        : body.data.expiresInDays === null
          ? null
          : Date.now() + body.data.expiresInDays * 86_400_000,
      "expiresInDays",
    );
    if (expiry.error) { return sendError(reply, 400, undefined, expiry.error); }
    const raw = generateToken();
    const record = await ctx.repo.createApiToken({
      name: body.data.name,
      tokenHash: hashToken(raw),
      // 三档：read / read+favorites（只写收藏域）/ read+write（全部用户域写）。
      // 存量令牌不受影响；write 令牌不再被描述为「只能收藏」。
      scopes: permission === "write" ? "read,write" : permission === "favorites" ? "read,favorites" : "read",
      expiresAt: expiry.expiresAt,
      tokenPrefix: tokenPrefixOf(raw),
      ownerIdentity: canonical,
      expiresAt: resolvedExpiresAt,
    });
    await ctx.repo.audit({
      ip: req.ip,
      actor: canonical,
      actorKind: "user",
      action: "user.token_create",
      target: record.id,
      diff: { name: record.name, scopes: record.scopes, expiresAt: record.expiresAt },
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    return { ok: true, token: raw, record };
  });

  app.get("/api/me/tokens", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const tokens = await ctx.repo.listApiTokensByOwner(canonical);
    return {
      ok: true,
      tokens: tokens.map((t) => ({
        id: t.id,
        name: t.name,
        scopes: t.scopes,
        tokenPrefix: t.tokenPrefix,
        createdAt: t.createdAt,
        expiresAt: t.expiresAt,
        lastUsedAt: t.lastUsedAt,
      })),
    };
  });

  app.delete("/api/me/tokens/:id", { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const id = String((req.params as { id: string }).id || "");
    if (!id || id.length > 64) { return sendError(reply, 400, undefined, "id 无效"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const revoked = await ctx.repo.revokeApiTokenByOwner(canonical, id);
    if (!revoked) { return sendError(reply, 404, undefined, "令牌不存在或已吊销"); }
    await ctx.repo.audit({
      ip: req.ip,
      actor: canonical,
      actorKind: "user",
      action: "user.token_revoke",
      target: id,
      diff: {},
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    return { ok: true };
  });

  /* --------------------------- 站内通知（T13） --------------------------- */

  app.get("/api/me/notifications/unread-count", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    reply.header("cache-control", "private, no-store");
    return { ok: true, unread: await ctx.repo.countUnreadNotifications(canonical) };
  });

  /** 通知列表：默认含已读；?unread=1 只看未读。附带未读数供面板角标。 */
  app.get("/api/me/notifications", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) return sendError(reply, 401, "UNAUTHORIZED", "身份未受信：需要 Bearer token 或有效的身份签名");
    const identity = requestIdentityOf(req as never);
    if (!identity) return sendError(reply, 401, "UNAUTHORIZED", "缺少登录身份");
    const canonical = await ctx.repo.resolveIdentity(identity);
    // unread 不能用 z.coerce.boolean()：字符串 "false"/"0" 会被转成 true，
    // ?unread=false 反而只看未读。逐字段 catch 同 visits：非法字段只丢自己。
    const query = z
      .object({
        limit: z.coerce.number().int().min(1).transform((v) => Math.min(v, 50)).optional().catch(undefined),
        offset: z.coerce.number().int().min(0).optional().catch(undefined),
        unread: z.enum(["1", "true", "0", "false"]).transform((v) => v === "1" || v === "true").optional().catch(undefined),
        // Keyset 游标（M12）：传了就走 WHERE (created_at,id) 谓词，不再 OFFSET。
        // @deprecated 游标分页已废弃（仍可用）：请用 limit/offset 翻页。
        cursor: z.string().max(4096).optional(),
      })
      .safeParse(req.query ?? {});
    const limit = query.success ? (query.data.limit ?? 20) : 20;
    const offset = query.success ? (query.data.offset ?? 0) : 0;
    const unreadOnly = Boolean(query.success && query.data.unread);
    // 无效游标由全局错误处理器映射成 400 INVALID_CURSOR。
    const cursor = query.success && typeof query.data.cursor === "string" && query.data.cursor ? query.data.cursor : undefined;
    if (cursor) markCursorPaginationDeprecated(reply);
    const [page, unread] = await Promise.all([
      ctx.repo.listNotificationsPage(canonical, limit, offset, unreadOnly, cursor),
      ctx.repo.countUnreadNotifications(canonical),
    ]);
    return {
      ok: true,
      unread,
      hasMore: page.hasMore,
      nextOffset: offset + page.items.length,
      nextCursor: page.nextCursor ?? null,
      items: page.items,
    };
  });

  /** 单条已读：幂等（已读的再标一次不计入返回值） */
  app.post("/api/me/notifications/:id/read", { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const id = String((req.params as { id: string }).id || "");
    if (!id || id.length > 64) { return sendError(reply, 400, undefined, "id 无效"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const marked = await ctx.repo.markNotificationRead(canonical, id);
    return { ok: true, marked };
  });

  /** 全部已读 */
  app.post("/api/me/notifications/read-all", { config: { scope: "public", rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const marked = await ctx.repo.markAllNotificationsRead(canonical);
    return { ok: true, marked };
  });

  /** 设备列表：未吊销且未过期的会话（库里只有 sidHash，展示端不需要知道原文） */
  app.get("/api/me/sessions", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const devices = await ctx.repo.listSessionDevicesForUser(canonical);
    return { ok: true, devices };
  });

  /** 踢出设备：按 sidHash，跨用户无效 404 */
  app.delete("/api/me/sessions/:id", { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    const id = String((req.params as { id: string }).id || "");
    if (!/^[a-f0-9]{64}$/.test(id)) { return sendError(reply, 400, undefined, "会话 id 无效"); }
    const canonical = await ctx.repo.resolveIdentity(identity);
    const removed = await ctx.repo.revokeSessionDeviceForUser(canonical, id);
    if (!removed) { return sendError(reply, 404, undefined, "会话不存在或已吊销"); }
    await ctx.repo.audit({
      ip: req.ip,
      actor: canonical,
      actorKind: "user",
      action: "user.session_revoke",
      target: canonical,
      diff: { session: id.slice(0, 12) },
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    return { ok: true };
  });

  /**
   * LLM 用量自查（T21）：当前身份 24h 滚动窗口内的调用次数与 token，
   * 连同该身份档位的上限一起返回——「今天还剩多少」此前只在 429 时才可见。
   * 只读聚合，不产生新用量；上限来自 config（与环境变量同源）。
   */
  app.get(
    "/api/me/llm-usage",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const WINDOW_MS = 24 * 60 * 60 * 1000;
      const since = Date.now() - WINDOW_MS;
      const used = await ctx.repo.sumLlmUsage({ since, identity: canonical });
      const limits = ctx.config.llmQuota;
      return {
        ok: true,
        windowMs: WINDOW_MS,
        calls: used.calls,
        tokens: used.tokens,
        limits: {
          calls: limits.identityDailyCalls,
          tokens: limits.identityDailyTokens,
        },
      };
    },
  );

  app.get(
    "/api/me/activity",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const q = (req.query ?? {}) as Record<string, string>;
      const limit = Math.min(Math.max(Number(q.limit ?? 20) || 20, 1), 100);
      const page = await ctx.repo.listAuditLogs({ actor: canonical, limit });
      recordUserCenterMetric("dataSovereignty.activityRead");
      return {
        ok: true,
        identity: canonical,
        items: page.items.map((row) => ({ action: row.action, target: row.target, at: row.createdAt })),
        hasMore: page.hasMore,
      };
    },
  );

  /**
   * 收藏批量同步（M1）。
   */
  app.post(
    "/api/me/favorites/sync",
    { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const parsed = z.object({
        ops: z.array(z.object({
          op: z.enum(["add", "update", "remove"]),
          siteId: z.string().min(1).max(64),
          folderId: z.string().max(64).optional().nullable(),
          tags: z.array(z.string().max(24)).max(8).optional().nullable(),
          // 结构上限放宽到 2000：note 是用户内容，单条超长不允许让整批 400——
          // 那会让同步链路被一条脏数据永久卡死（客户端重试永远撞同一个错误）。
          // 业务上限 200 在下方逐条截断并计数回传。siteId/folderId 属结构字段
          // （客户端 bug 才会超限），保持整批 400 的严格口径。
          note: z.string().max(2000).optional().nullable(),
          // Quicklinks 对：结构上限放宽（模板业务上限 2048），合法性在 store
          // 层逐条收敛为双 null，不让一条脏模板整批 400 卡死同步链路。
          quickPrefix: z.string().max(64).optional().nullable(),
          templateUrl: z.string().max(4096).optional().nullable(),
          at: z.number().optional(),
        })).max(500),
        since: z.number().optional(),
        // 3d 分页：传 limit 或 cursor 才进入分页模式；不传 = 旧协议全量返回
        limit: z.number().int().min(1).max(5000).optional(),
        cursor: z.string().max(4096).optional(),
      }).safeParse(req.body ?? {});
      if (!parsed.success) {
        recordUserCenterMetric("favoritesSync.failure");
        return sendError(reply, 400, undefined, "参数无效", parsed.error.issues);
      }
      // T19：满批（500 ops）说明客户端在分片提交——大账号同步行为的关键观测点，
      // 此前该指标定义了从未发射。
      if (parsed.data.ops.length >= 500) {
        recordUserCenterMetric("favoritesSync.sharded");
      }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const NOTE_MAX = 200;
      let truncatedNotes = 0;
      const ops = parsed.data.ops.map((op) => {
        if (typeof op.note === "string" && op.note.length > NOTE_MAX) {
          truncatedNotes += 1;
          return { ...op, note: op.note.slice(0, NOTE_MAX) };
        }
        return op;
      });
      let applied: { applied: number; version: number; skippedSiteIds: string[]; clampedOps: number };
      let slice: Awaited<ReturnType<typeof ctx.repo.listFavoritesSince>>;
      let folders: Awaited<ReturnType<typeof ctx.repo.listFavoriteFolders>>;
      let siteMap: Map<string, unknown>;
      const page: SyncPageRequest | undefined =
        parsed.data.limit !== undefined || parsed.data.cursor !== undefined
          ? { limit: parsed.data.limit, cursor: parsed.data.cursor }
          : undefined;
      try {
        applied = await ctx.repo.applyFavoriteOps(canonical, ops);
        recordUserCenterMetric("favoritesSync.opsSubmitted", parsed.data.ops.length);
        [slice, folders] = await Promise.all([
          ctx.repo.listFavoritesSince(canonical, parsed.data.since ?? 0, page),
          ctx.repo.listFavoriteFolders(canonical),
        ]);
        siteMap = await ctx.repo.getSitesByIds(slice.items.map((item) => item.siteId));
      } catch (err) {
        // 分页游标无效是客户端参数错误（400），不是可重试故障——
        // 不记同步失败水位、不发失败通知，客户端丢弃游标从 since 重拉即可。
        if (err instanceof InvalidKeysetCursorError) {
          reply.code(400);
          return { error: "分页游标无效" };
        }
        // 瞬时故障（锁竞争 / 磁盘忙）与 400 的参数错误不同：客户端重试是有意义的。
        // 失败同时落一条审计——进程内计数重启清零，持久存储里只有这里能追溯。
        recordUserCenterMetric("favoritesSync.failureRetryable");
        await ctx.repo.audit({
          ip: req.ip,
          actor: canonical,
          actorKind: "user",
          action: "user.sync_failed",
          target: canonical,
          diff: { domain: "favorites", ops: parsed.data.ops.length, error: String((err as Error)?.message ?? "unknown") },
        }).catch(() => {
          // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
        });
        // 同步水位（第 15 项）：只记时间戳与有限枚举错误码，不记内容；
        // 原始 error 文本只留在审计里，绝不展示给用户。
        await ctx.repo.recordSyncFailure(canonical, "favorites", mapSyncErrorCode(err)).catch(() => { /* 同步水位是尽力而为：原始错误随后即 throw，记水位失败不掩盖原错 */ });
        // 站内通知（T13）：同步失败告知用户。中枢抖动会连续失败——60 分钟去重窗口内不重发
        try {
          const recent = await ctx.repo.hasRecentNotification(canonical, "sync_failed", 60 * 60_000);
          if (!recent) {
            await ctx.repo.emitNotification({
              identity: canonical,
              idempotencyKey: `sync_failed:${Math.floor(Date.now() / (60 * 60_000))}`,
              kind: "sync_failed",
              title: "收藏同步失败",
              body: "本机收藏暂时没能同步到云端（网络或服务波动）。你的收藏仍安全保存在本机，稍后会自动重试；也可打开收藏页手动重试。",
            });
          }
        } catch { /* 通知是增强信息，不改变失败语义 */ }
        throw err;
      }
      recordUserCenterMetric("favoritesSync.success");
      // 同步水位（第 15 项）：成功时间落库，/api/me/safety 才能诚实地说“同步正常”。
      await ctx.repo.recordSyncSuccess(canonical, "favorites").catch(() => { /* 同步成功水位是尽力而为：同步已成功，记水位失败不改写响应 */ });
      return {
        ok: true,
        applied: applied.applied,
        // U-371：LWW 跳过的 op 必须显式回传（计数 + 哪些 siteId），
        // 客户端按它清脏、报数——只回 applied 时客户端只能拿「提交数」
        // 冒充成功数，跳过的改动还会被静默清脏丢掉。
        skipped: applied.skippedSiteIds.length,
        skippedSiteIds: applied.skippedSiteIds,
        // 3c：被钳进 [now−30d, now+5min] 的 op 数，客户端据此校时
        clampedOps: applied.clampedOps,
        // 分页模式未拉完时 version 只报本页进度（slice.version），
        // 全量水位只在末页/旧协议回——否则客户端提前推进游标会漏页。
        version: page ? slice.version : Math.max(applied.version, slice.version),
        hasMore: slice.hasMore,
        nextCursor: slice.nextCursor,
        items: slice.items.map((item) => ({ ...item, site: siteMap.get(item.siteId) ?? null })),
        folders,
        truncatedNotes,
      };
    },
  );

  /**
   * 追剧清单批量同步：与收藏同步同一套协议（批量 ops + 版本游标 + 墓碑），
   * 条目自带平台快照，不需要收藏那样的站点 JOIN。
   *
   * 内容字段的口径与收藏 note 一致：结构字段（key / platformSiteId / episode /
   * cadence）超限整批 400；剧名、平台名是用户内容，超长只逐条截断并计数回传，
   * 不许让一条脏数据把整批同步永久卡死。
   */
  app.post(
    "/api/me/watchlist/sync",
    // scope 显式声明（route-policy 闸门要求新写路由不许漏写）：public = 用户域写面，
    // 与收藏同步同级——真正的闸门是处理器里的 identityTrusted 签名身份校验，
    // 无可信身份一律 401，「匿名可写」只是网关等级口径，不是无鉴权。
    { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const cadenceSchema = z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("daily") }),
        z.object({
          kind: z.literal("weekly"),
          weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
        }),
        z.object({ kind: z.literal("finished") }),
        z.object({ kind: z.literal("unknown") }),
      ]);
      const parsed = z.object({
        ops: z.array(z.object({
          op: z.enum(["add", "update", "remove"]),
          key: z.string().min(1).max(200),
          // 内容字段结构上限放宽：超长在下方截断并计数，不整批 400（同收藏 note 口径）
          title: z.string().max(500).optional(),
          platformSiteId: z.string().max(64).optional(),
          platformTitle: z.string().max(500).optional(),
          playUrl: z.string().max(2048).optional(),
          icon: z.string().max(2048).optional().nullable(),
          episode: z.number().int().min(0).max(100_000).optional(),
          priority: z.enum(["high", "normal"]).optional(),
          cadence: cadenceSchema.optional(),
          remind: z.boolean().optional(),
          dismissedOn: z.string().max(10).optional().nullable(),
          lastProgressAt: z.number().optional(),
          createdAt: z.number().optional(),
          at: z.number().optional(),
        })).max(500),
        since: z.number().optional(),
        // 3d 分页：传 limit 或 cursor 才进入分页模式；不传 = 旧协议全量返回
        limit: z.number().int().min(1).max(5000).optional(),
        cursor: z.string().max(4096).optional(),
      }).safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendError(reply, 400, undefined, "参数无效", parsed.error.issues);
      }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const TITLE_MAX = 80;
      const PLATFORM_TITLE_MAX = 60;
      let truncatedTitles = 0;
      const ops = parsed.data.ops.map((op) => {
        let next = op;
        if (typeof next.title === "string" && next.title.length > TITLE_MAX) {
          truncatedTitles += 1;
          next = { ...next, title: next.title.slice(0, TITLE_MAX) };
        }
        if (typeof next.platformTitle === "string" && next.platformTitle.length > PLATFORM_TITLE_MAX) {
          truncatedTitles += 1;
          next = { ...next, platformTitle: next.platformTitle.slice(0, PLATFORM_TITLE_MAX) };
        }
        return next;
      });
      // 追剧同步此前没有任何 catch/审计/通知：失败只剩 HTTP 500，客户端重试、
      // 用户无感知（第 15 项补齐，与收藏同步同口径：审计 + 60 分钟去重通知 + 水位）。
      let applied: Awaited<ReturnType<typeof ctx.repo.applyWatchOps>>;
      let slice: Awaited<ReturnType<typeof ctx.repo.listWatchSince>>;
      const page: SyncPageRequest | undefined =
        parsed.data.limit !== undefined || parsed.data.cursor !== undefined
          ? { limit: parsed.data.limit, cursor: parsed.data.cursor }
          : undefined;
      try {
        applied = await ctx.repo.applyWatchOps(canonical, ops);
        slice = await ctx.repo.listWatchSince(canonical, parsed.data.since ?? 0, page);
      } catch (err) {
        if (err instanceof InvalidKeysetCursorError) {
          reply.code(400);
          return { error: "分页游标无效" };
        }
        await ctx.repo.audit({
          ip: req.ip,
          actor: canonical,
          actorKind: "user",
          action: "user.sync_failed",
          target: canonical,
          diff: { domain: "watchlist", ops: parsed.data.ops.length, error: String((err as Error)?.message ?? "unknown") },
        }).catch(() => { /* 审计/遥测类写库是尽力而为：失败不阻断主操作，原始错误随后即 throw */ });
        await ctx.repo.recordSyncFailure(canonical, "watchlist", mapSyncErrorCode(err)).catch(() => { /* 同步水位是尽力而为：原始错误随后即 throw，记水位失败不掩盖原错 */ });
        try {
          const recent = await ctx.repo.hasRecentNotification(canonical, "sync_failed", 60 * 60_000);
          if (!recent) {
            await ctx.repo.emitNotification({
              identity: canonical,
              idempotencyKey: `sync_failed:watchlist:${Math.floor(Date.now() / (60 * 60_000))}`,
              kind: "sync_failed",
              title: "追剧同步失败",
              body: "本机追剧清单暂时没能同步到云端（网络或服务波动）。你的追剧记录仍安全保存在本机，稍后会自动重试。",
            });
          }
        } catch { /* 通知是增强信息，不改变失败语义 */ }
        throw err;
      }
      // 同步水位（第 15 项）：成功时间落库。
      await ctx.repo.recordSyncSuccess(canonical, "watchlist").catch(() => { /* 同步成功水位是尽力而为：同步已成功，记水位失败不改写响应 */ });
      return {
        ok: true,
        applied: applied.applied,
        // 3c：被钳进 [now−30d, now+5min] 的 op 数，客户端据此校时
        clampedOps: applied.clampedOps,
        version: page ? slice.version : Math.max(applied.version, slice.version),
        hasMore: slice.hasMore,
        nextCursor: slice.nextCursor,
        items: slice.items,
        truncatedTitles,
      };
    },
  );

  /**
   * 用户级书签导出（M9 互操作）：收藏 → Netscape 书签 HTML
   */
  app.get(
    "/api/me/export/bookmarks.html",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
      const identity = requestIdentityOf(req as never);
      if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const [favorites, folders] = await Promise.all([
        ctx.repo.listFavorites(canonical),
        ctx.repo.listFavoriteFolders(canonical),
      ]);
      const sites = await ctx.repo.getSitesByIds(favorites.map((f) => f.siteId));
      const folderName = new Map(folders.map((f) => [f.id, f.name]));

      // 转义 HTML 特殊字符（书签导出用）
      const esc = (value: string) =>
        value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      const byFolder = new Map<string, Array<{ url: string; title: string; createdAt: number; tags?: string[] | null }>>();
      for (const fav of favorites) {
        const site = sites.get(fav.siteId);
        if (!site) continue;
        if (!/^https?:\/\//i.test(site.url)) continue;
        const key = fav.folderId ? (folderName.get(fav.folderId) ?? "未分组") : "未分组";
        const list = byFolder.get(key) ?? [];
        list.push({ url: site.url, title: fav.note || site.title, createdAt: fav.createdAt, tags: fav.tags });
        byFolder.set(key, list);
      }
      const sections = [...byFolder.entries()]
        .sort((a, b) => a[0].localeCompare(b[0], "zh-CN"))
        .map(([folder, items]) => {
          const links = items
            .map(
              (item) =>
                `    <DT><A HREF="${esc(item.url)}" ADD_DATE="${Math.floor(item.createdAt / 1000)}"${item.tags?.length ? ` TAGS="${esc(item.tags.join(","))}"` : ""}>${esc(item.title)}</A>`,
            )
            .join("\n");
          return `  <DT><H3>${esc(folder)}</H3>\n  <DL><p>\n${links}\n  </DL><p>`;
        })
        .join("\n");
      const html =
        `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n` +
        `<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n` +
        `<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${sections}\n</DL><p>\n`;

      await ctx.repo.audit({
        ip: req.ip,
        actor: canonical,
        actorKind: "user",
        action: "user.export",
        target: canonical,
        // 书签导出没有条数上限（全量收藏都进文件），截断恒为 false；
        // 若将来加了上限，触顶时应记 true（以实际代码为准）。
        diff: { format: "netscape", favorites: favorites.length, truncated: false },
      }).catch(() => { /* 审计写入失败不阻断主操作（与全站审计口径一致） */ return undefined; });

      recordUserCenterMetric("dataSovereignty.exportBookmarks");
      reply.header("content-type", "text/html; charset=utf-8");
      reply.header("content-disposition", 'attachment; filename="navhub-bookmarks.html"');
      return html;
    },
  );

  /**
   * 注销：删除该身份的全部个人数据，包括登录账号本身（凭据账号的邮箱与密码哈希一并删除）；重新登录是全新的空账号。
   */
  app.delete("/api/me", { config: { scope: "public", rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const identity = requestIdentityOf(req as never);
    if (!identity) { return sendError(reply, 401, undefined, "缺少登录身份"); }
    if (identity.startsWith("anon-")) {
      return sendError(reply, 403, undefined, "匿名身份不支持云端注销，请直接清理本机数据");
    }
    const parsed = z.object({ confirm: z.literal("DELETE") }).safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, undefined, '需要 confirm: "DELETE" 二次确认');
    }
    const canonical = await ctx.repo.resolveIdentity(identity);
    // 内置管理员账号（id='admin'）永远不得删除：裸 admin 或 credentials:admin 一律 403。
  if (canonical === "admin" || canonical === "credentials:admin") {
    return sendError(reply, 403, undefined, "内置管理员账号不允许注销");
  }
  // 会话可能仍登记在 raw UUID、credentials:<uuid> 或 provider canonical 下；
  // 删除域数据前必须先按全部别名整体吊销，不能只处理当前规范化身份。
  const canonicalIdentity = canonical.includes(":") ? canonical : "credentials:" + canonical;
  await ctx.repo.revokeAllSessionsForUser(canonical);
  const counts = await ctx.repo.deleteUserData(canonicalIdentity);
    recordUserCenterMetric("dataSovereignty.deleteAccount");
    await ctx.repo.audit({
      ip: req.ip,
      actor: canonical,
      actorKind: "user",
      action: "user.delete",
      target: canonical,
      diff: counts,
    }).catch(() => { /* 审计写入失败不阻断主操作（与全站审计口径一致） */ return undefined; });
    return { ok: true, deleted: counts };
  });

  app.post(
    "/api/me/merge",
    {
      config: {
        scope: "public",
        rateLimit: {
          max: 5,
          timeWindow: "1 minute",
          // 按调用方身份分桶（E2E 2/2 分片里 /api/me/merge 吃 429 的根因）：
          // 默认 key 是 req.ip，分片与生产 NAT 下全部请求同 IP，共用 5 次/分钟
          // 的桶；requestIdentityOf 在 onRequest 阶段可读头（X-Navhub-Anon-Id /
          // x-navhub-user-id）、?anonId= 查询与令牌 owner，body 读不到时回退
          // req.ip（与改造前同口径，不放宽也不收紧）。
          // 注意：本修复只认领 merge 429 本身，不认领该分片失败的 2 个 E2E
          // 用例（它们发生在 17:33:04，晚于全部 429/502，另有原因在查）。
          keyGenerator: (req) => requestIdentityOf(req as never) ?? req.ip,
        },
      },
    },
    async (req, reply) => {
    if (!identityTrusted(ctx, req as never)) { return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名"); }
    const target = requestIdentityOf(req as never);
    if (!target) {
      return sendError(reply, 401, undefined, "缺少登录身份");
    }
    if (target.startsWith("anon-")) {
      return sendError(reply, 400, undefined, "合并目标必须是登录身份");
    }

    const parsed = z.object({ anonId: z.string().regex(ANON_ID_RE) }).safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, undefined, "anonId 无效", parsed.error.issues);
    }

    if (ctx.config.identitySecret) {
      // 匿名签名与登录身份签名是两组独立凭据：nonce 各自独立，重放缓存按签名去重
      const verdict = verifyIdentityHeaders({
        secret: ctx.config.identitySecret,
        identity: parsed.data.anonId,
        headers: req.headers,
        prefix: "x-navhub-anon",
        strict: ctx.config.identitySignatureStrict,
      });
      if (!verdict.ok) {
        return sendError(reply, 401, undefined, "匿名身份签名缺失或无效");
      }
    }

    const canonicalTarget = await ctx.repo.resolveIdentity(target);
    const resolvedSource = await ctx.repo.resolveIdentity(parsed.data.anonId);
    if (canonicalTarget === ADMIN_NOTIFICATION_IDENTITY || resolvedSource === ADMIN_NOTIFICATION_IDENTITY) {
      return sendError(reply, 403, undefined, "保留身份不能作为合并的来源或目标");
    }
    if (resolvedSource === canonicalTarget) {
      recordUserCenterMetric("identityMerge.alreadyMerged");
      return {
        ok: true,
        alreadyMerged: true,
        source: resolvedSource,
        target: canonicalTarget,
        vaultNeedsChoice: false,
      };
    }

    let result: Awaited<ReturnType<typeof ctx.repo.mergeIdentity>>;
    try {
      result = await ctx.repo.mergeIdentity(resolvedSource, canonicalTarget);
      recordUserCenterMetric("identityMerge.success");
    } catch (err) {
      recordUserCenterMetric("identityMerge.failure");
      throw err;
    }

    invalidateProfileThrottle(canonicalTarget);
    void refreshUserProfile(ctx, canonicalTarget).catch(() => { /* 画像刷新是尽力而为的后台动作，失败下次访问再刷 */ return undefined; });

    await ctx.repo.audit({
      ip: req.ip,
      actor: canonicalTarget,
      actorKind: "user",
      action: "identity.merge",
      target: resolvedSource,
      diff: {
        favoritesMoved: result.favoritesMoved,
        favoritesSkipped: result.favoritesSkipped,
        searchesMoved: result.searchesMoved,
        eventsMoved: result.eventsMoved,
        pluginsMoved: result.pluginsMoved,
        vaultNeedsChoice: result.vaultNeedsChoice,
      },
    }).catch(() => { /* 审计写入失败不阻断主操作（与全站审计口径一致） */ return undefined; });

    return { ok: true, ...result };
  });

  /* ------------------------- 个人采集（配置云端保存；结果严格仅存用户本机） ------------------------- */

  app.get(
    "/api/me/crawl-configs",
    { config: { scope: "public", cache: { maxAge: 0 }, rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) {
        return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名");
      }
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 401, undefined, "缺少登录身份");
      }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const data = await ctx.repo.getUserCrawlConfigs(canonical);
      return { ok: true, items: data.items, updatedAt: data.updatedAt };
    },
  );

  app.post(
    "/api/me/crawl-configs",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) {
        return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名");
      }
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 401, undefined, "缺少登录身份");
      }
      const configItemSchema = z.object({
        id: z.string().trim().min(1).max(64),
        name: z.string().trim().min(1).max(80),
        url: httpUrl(),
        kind: z.enum(["sitemap", "rss", "page"]).default("rss"),
        maxUrls: z.number().int().min(1).max(15).default(10),
        intervalMinutes: z.number().int().min(15).max(10_080).default(360),
        enabled: z.boolean().default(true),
        tags: z.array(z.string().trim().min(1).max(24)).max(8).default([]),
        includeKeywords: z.array(z.string().trim().min(1).max(32)).max(16).default([]),
        excludeKeywords: z.array(z.string().trim().min(1).max(32)).max(16).default([]),
        createdAt: z.number().finite().optional(),
        updatedAt: z.number().finite().optional(),
      });
      const parsed = z.object({
        items: z.array(configItemSchema).max(20),
      }).safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendError(reply, 400, undefined, "采集配置参数无效", parsed.error.issues);
      }
      for (const item of parsed.data.items) {
        const unsafe = validatePublicCrawlUrl(item.url);
        if (unsafe) {
          return sendError(reply, 400, "UNSAFE_CRAWL_URL", `配置「${item.name}」地址不安全：${unsafe}`);
        }
      }
      const canonical = await ctx.repo.resolveIdentity(identity);
      const now = Date.now();
      const normalized = parsed.data.items.map((item) => ({
        ...item,
        createdAt: item.createdAt ?? now,
        updatedAt: item.updatedAt ?? now,
      }));
      const saved = await ctx.repo.saveUserCrawlConfigs(canonical, normalized);
      await ctx.repo.audit({
        ip: req.ip,
        actor: canonical,
        actorKind: "user",
        action: "user.crawl_configs_save",
        target: canonical,
        diff: { count: saved.items.length },
      }).catch(() => undefined);
      return { ok: true, items: saved.items, updatedAt: saved.updatedAt };
    },
  );

  app.post(
    "/api/me/crawl/run",
    { config: { scope: "public", rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) {
        return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名");
      }
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 401, undefined, "缺少登录身份");
      }
      const parsed = z.object({
        url: httpUrl(),
        kind: z.enum(["sitemap", "rss", "page"]).default("rss"),
        maxUrls: z.number().int().min(1).max(15).default(10),
        includeKeywords: z.array(z.string().trim().min(1).max(32)).max(16).optional(),
        excludeKeywords: z.array(z.string().trim().min(1).max(32)).max(16).optional(),
        skipUrls: z.array(z.string().trim().min(1).max(2048)).max(300).optional(),
      }).safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendError(reply, 400, undefined, "采集请求参数无效", parsed.error.issues);
      }
      const unsafe = validatePublicCrawlUrl(parsed.data.url);
      if (unsafe) {
        return sendError(reply, 400, "UNSAFE_CRAWL_URL", unsafe);
      }
      try {
        const result = await runUserStatelessCrawl(ctx, parsed.data);
        return { ok: true, persistedOnServer: false as const, result };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return sendError(reply, 400, "USER_CRAWL_BLOCKED", msg);
      }
    },
  );

  app.post(
    "/api/me/crawl/probe",
    { config: { scope: "public", rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) {
        return sendError(reply, 401, undefined, "身份未受信：需要 Bearer token 或有效的身份签名");
      }
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 401, undefined, "缺少登录身份");
      }
      const parsed = z.object({
        url: httpUrl(),
      }).safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendError(reply, 400, undefined, "探测 URL 格式无效（只允许 http/https）", parsed.error.issues);
      }
      const unsafe = validatePublicCrawlUrl(parsed.data.url);
      if (unsafe) {
        return sendError(reply, 400, "UNSAFE_CRAWL_URL", unsafe);
      }
      const probe = await probeCrawlUrl(ctx, parsed.data.url);
      return { ok: true, probe };
    },
  );
};
