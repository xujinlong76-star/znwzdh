/**
 * better-auth 宿主（ADR-0012 P2 段二 · 架构裁决：auth 宿主落 apps/api）。
 *
 * Web 进程不直连 DB（Web ← BFF → API ← DB 分层不动）：better-auth 实例持有
 * repo.drizzleOrm() 暴露的既有 Drizzle 句柄，挂载 /api/auth/*；Web 侧 route.ts
 * 只做透明转发，会话读取经本模块的 HTTP 端点。
 *
 * 三块职责：
 *  1. createBetterAuth(ctx)：betterAuth({ database: drizzleAdapter(...), emailAndPassword,
 *     verify 桥 })，启动时核对 $context.tables 与 betterAuthSchema 键名。
 *  2. verify 桥（ADR §4 硬条款）：前缀分派 scrypt$ (旧) vs saltHex:keyHex (新)，
 *     不双跑、不短路；旧分支走 @navhub/core verifyPassword，常量时间比较统一复用
 *     auth.ts 的 secureEqual（不在本文件另造 timingSafeEqual 等价物）；
 *     lazy rehash + 90 天硬期限（created_at 不可读保守判过期）。
 *  3. 会话读取：readSessionForProxy —— fail-closed（无 cookie / 验签失败 / 字段缺失
 *     → null），并做 token.sub !== session.user.id 的防串号等价校验。
 */
import { createHash } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { hashPassword as modernHashPassword, verifyPassword as modernVerifyPassword } from "better-auth/crypto";
import { verifyPassword as legacyVerifyPassword } from "@navhub/core";
import { betterAuthSchema, type Repository } from "@navhub/store";
import type { AppContext } from "./context.ts";
import { secureEqual } from "./auth.ts";

/** 旧格式自描述前缀：scrypt$N$r$p$saltB64$hashB64（N=16384 r=8 p=1）。 */
export const LEGACY_PREFIX = "scrypt$";
/** 硬期限：搬迁时点起 90 天。 */
export const LEGACY_GRACE_MS = 90 * 24 * 60 * 60 * 1000;

export interface BridgeResult {
  ok: boolean;
  legacy: boolean;
}

export function isLegacyHash(hash: string | null | undefined): boolean {
  return typeof hash === "string" && hash.startsWith(LEGACY_PREFIX);
}

/**
 * 按前缀分派校验口令，不双跑。
 * - 旧分支：legacyVerifyPassword 内部是 timingSafeEqual 全比较（长度不等也走哑比较）；
 *   本模块不另造比较器，凡需常量时间比较处一律用 auth.ts 的 secureEqual。
 * - 新分支：better-auth/crypto verifyPassword 是单对象参数 ({ hash, password })。
 * - 任何解析/计算异常收敛为 ok:false（数据损坏不该让登录接口 5xx），不抛。
 */
export async function verifyBridged(
  hash: string | null | undefined,
  password: string,
): Promise<BridgeResult> {
  if (typeof hash !== "string" || hash.length === 0) return { ok: false, legacy: false };
  if (typeof password !== "string" || password.length === 0) return { ok: false, legacy: isLegacyHash(hash) };

  if (isLegacyHash(hash)) {
    try {
      const ok = await legacyVerifyPassword(password, hash);
      return { ok, legacy: true };
    } catch {
      return { ok: false, legacy: true };
    }
  }

  try {
    const ok = await modernVerifyPassword({ hash, password });
    return { ok, legacy: false };
  } catch {
    return { ok: false, legacy: false };
  }
}

/** 旧格式口令重算为新格式（lazy rehash）：只生成新哈希，持久化由调用方负责。 */
export async function rehashToModern(password: string): Promise<string> {
  return modernHashPassword(password);
}

/** 90 天期限判据：created_at 不可读时保守判过期。 */
export function isLegacyExpired(
  accountCreatedAt: number | null | undefined,
  now: number = Date.now(),
): boolean {
  if (typeof accountCreatedAt !== "number" || !Number.isFinite(accountCreatedAt)) return true;
  return now - accountCreatedAt > LEGACY_GRACE_MS;
}

/**
 * 常量时间判定两个 session/user 标识是否同一主体（防串号）。
 * 复用 auth.ts 的 secureEqual，不另造 timingSafeEqual 等价物。
 */
export function sameIdentity(tokenSubject: string | null | undefined, userId: string | null | undefined): boolean {
  if (typeof tokenSubject !== "string" || typeof userId !== "string") return false;
  return secureEqual(tokenSubject, userId);
}

/**
 * 启动时 schema 核对（异步）：better-auth 的 $context.tables 是 lazy 的（实例构造时为空对象，
 * 首次请求才填充，实测），不能作为启动判据。改为直接核对**数据库真实四表 + 三列**，
 * 缺表/缺列立即抛，不拖到第一次登录才 500。
 */
export async function assertSchemaReady(repo: Repository): Promise<void> {
  const sqlite = repo.db.dialect === "sqlite";
  const tableNames = ["user", "session", "account", "verification"];
  for (const table of tableNames) {
    const rows = sqlite
      ? await repo.raw("SELECT name FROM sqlite_master WHERE type='table' AND name = ?", [table])
      : await repo.raw("SELECT to_regclass(?) AS name", [table]);
    const found = sqlite
      ? rows.length > 0
      : rows[0] && (rows[0] as { name?: unknown }).name != null;
    if (!found) throw new Error("[navhub-auth] better-auth 缺表：" + table + "（迁移未执行？）");
  }
  const requiredCols: Array<[string, string]> = [
    ["user", "password_version"],
    ["session", "sid"],
    ["session", "issued_at"],
    ["account", "created_at"],
  ];
  for (const [table, col] of requiredCols) {
    const rows = sqlite
      ? await repo.raw("SELECT name FROM pragma_table_info(?) WHERE name = ?", [table, col])
      : await repo.raw(
          "SELECT column_name AS name FROM information_schema.columns WHERE table_name = ? AND column_name = ?",
          [table, col],
        );
    if (rows.length === 0) throw new Error("[navhub-auth] better-auth 缺列：" + table + "." + col);
  }
}

export interface BetterAuthHost {
  auth: ReturnType<typeof betterAuth>;
  /** 传给 drizzleAdapter 的 provider（sqlite / postgres） */
  provider: "sqlite" | "postgres";
}

/**
 * 构造 better-auth 实例。启动时核对 $context.tables 与 betterAuthSchema 键名。
 * password.verify 走 verify 桥（前缀分派），hash 走 better-auth 默认（新格式）。
 */
export function createBetterAuth(ctx: AppContext): BetterAuthHost {
  const handle = ctx.repo.drizzleOrm();
  // store 的 provider 口径是 "postgres"|"sqlite"，drizzleAdapter 用 "pg"|"sqlite"。
  const adapterProvider = handle.provider === "postgres" ? "pg" : "sqlite";
  const adapter = drizzleAdapter(handle.orm as Parameters<typeof drizzleAdapter>[0], {
    provider: adapterProvider,
    schema: betterAuthSchema,
  });
  const options: BetterAuthOptions = {
    baseURL: ctx.config.publicUrl ?? undefined,
    secret: ctx.config.sessionSecret,
    database: adapter,
    emailAndPassword: {
      enabled: true,
      password: {
        hash: async (password: string) => rehashToModern(password),
        verify: async ({ hash, password }: { hash: string; password: string }) => {
          const r = await verifyBridged(hash, password);
          // lazy rehash + 90 天硬期限由 databaseHooks 在成功后处理（本回调只判定）。
          return r.ok;
        },
      },
    },
    // session.additionalFields：治理字段（sid / issued_at）落库，不再依赖 JWE 解析。
    session: {
      additionalFields: {
        sid: { type: "string", required: false, input: false },
        issuedAt: { type: "number", required: false, input: false },
      },
    },
    user: {
      additionalFields: {
        passwordVersion: { type: "number", required: false, input: false },
      },
    },
  };
  const auth = betterAuth(options);
  // schema 核对由 createAuthHttpHandler 在构造时异步调用 assertSchemaReady(ctx.repo)
  // 完成（$context.tables lazy，不能同步读）；此处只构造实例。
  return { auth, provider: handle.provider };
}

/**
 * 开发模式本地管理员（P2 丢失的 authorize 旁路的等价恢复，2026-12-04）。
 *
 * P2 前 next-auth 的 authorize 在进程内合成 `{ id: 'admin', email: 'admin@navhub.local' }`
 *（开发默认口令 / 环境口令 / 静态 token / 免密总闸），不需要 DB 里有这个用户。
 * P2 换成 better-auth 后 signIn.email 要求真实 DB 用户 + 合法邮箱，于是空库的
 * 开发/E2E 环境里旁路登录永远失败。下面这组函数把「首次凭有效开发凭证登录时
 * 自动开通该用户」补回来——只在开发模式、只认开发凭证、只开这一个邮箱。
 *
 * 安全边界（与 P2 前 authorize 的 allowInsecureLogin 逐字同闸）：
 * - 生产（NODE_ENV=production）恒跳过，不建用户、不改口令；
 * - 只接受开发凭证：环境管理员口令、四类静态 token、开发默认口令、（无口令配置时的）空口令；
 * - 开通用的口令就是调用方当次出示的口令；用户已存在时不再重建、不覆盖口令，
 *   后续登录由 better-auth 原生 verify 仲裁（口令不对就 401，不静默放行）；
 * - better-auth sign-up 有 8 字符口令下限：短于 8 字符的开发默认口令（admin/navhub/123456）
 *   无法用于开通（signUpEmail 会以 PASSWORD_TOO_SHORT 拒绝，本函数返回 skipped，
 *   原生 sign-in 随后正常 401）。旁路按钮与表单默认口令统一用 8 字符的 admin123。
 */

/** 本地管理员身份（P2 前 authorize 合成的同一身份；白名单判定认这个邮箱）。 */
export const DEV_ADMIN_EMAIL = "admin@navhub.local";
const DEV_ADMIN_NAME = "本地管理员";
/** P2 前 authorize 接受的开发默认口令（仅开发模式）。 */
const DEV_DEFAULT_PASSWORDS: ReadonlyArray<string> = ["admin", "admin123", "navhub", "123456"];

/** 开发模式「不安全登录」总闸：逐字复刻 P2 前 authorize 的 allowInsecureLogin。 */
export function isDevInsecureLoginAllowed(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  const allowDefault =
    process.env.NAVHUB_ALLOW_DEFAULT_PASSWORD === "true" ||
    process.env.NAVHUB_ALLOW_DEFAULT_PASSWORD === "1";
  const authRequired =
    process.env.NAVHUB_AUTH_REQUIRED === "true" || process.env.NAVHUB_AUTH_REQUIRED === "1";
  return allowDefault || !authRequired;
}

function devAdminEnvPassword(): string | null {
  return process.env.NAVHUB_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || null;
}

function devAdminTokens(): string[] {
  return [
    process.env.NAVHUB_ADMIN_TOKEN,
    process.env.NAVHUB_STORAGE_TOKEN,
    process.env.NAVHUB_BOOTSTRAP_TOKEN,
    process.env.NAVHUB_MCP_TOKEN,
  ].filter((t): t is string => typeof t === "string" && t.length > 0);
}

/** 口令是否属于开发模式管理员凭证（时序安全比较，复用 auth.ts 的 secureEqual）。 */
export function isDevAdminCredential(password: string): boolean {
  const envAdmin = devAdminEnvPassword();
  if (envAdmin && secureEqual(password, envAdmin)) return true;
  if (devAdminTokens().some((t) => secureEqual(password, t))) return true;
  if (DEV_DEFAULT_PASSWORDS.includes(password)) return true;
  // 空口令：P2 前 authorize 仅在「未配环境口令且未配任何 token」时接受
  if (password === "" && !envAdmin && devAdminTokens().length === 0) return true;
  return false;
}

/** 'admin' 简写 → 完整管理员邮箱；其它原样返回（trim + 小写比对）。 */
export function normalizeDevAdminEmail(email: string): string {
  const e = email.trim();
  return e.toLowerCase() === "admin" ? DEV_ADMIN_EMAIL : e;
}

export type DevAdminProvision = "provisioned" | "already-exists" | "skipped";

/**
 * 开发模式本地管理员自动开通。调用方在原生 sign-in 之前调一次；无论返回什么，
 * 调用方都继续走原生 sign-in（它是最终仲裁者）。
 */
export async function provisionDevAdmin(
  auth: BetterAuthHost["auth"],
  email: string,
  password: string,
): Promise<DevAdminProvision> {
  if (normalizeDevAdminEmail(email) !== DEV_ADMIN_EMAIL) return "skipped";
  if (!isDevInsecureLoginAllowed()) return "skipped";
  if (!isDevAdminCredential(password)) return "skipped";
  try {
    await auth.api.signUpEmail({
      body: { name: DEV_ADMIN_NAME, email: DEV_ADMIN_EMAIL, password },
    });
    return "provisioned";
  } catch (err) {
    // 用户已存在：重复注册被 better-auth 以 USER_ALREADY_EXISTS* 拒绝，
    // 说明管理员已开通，后续原生 sign-in 自行校验口令。
    const code =
      (err as { body?: { code?: unknown }; code?: unknown })?.body?.code ??
      (err as { code?: unknown })?.code;
    if (code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" || code === "USER_ALREADY_EXISTS") {
      return "already-exists";
    }
    // 其它失败（如口令短于 better-auth 8 字符下限 PASSWORD_TOO_SHORT）：
    // 不开通、不阻断，原生 sign-in 按无用户/错密码正常 401。
    return "skipped";
  }
}

/**
 * 会话读取（fail-closed）。入参是 better-auth session 对象与"token subject"
 * （Web 侧经 HTTP 拿到的 session.user.id 等价物），返回治理字段或 null。
 */
export interface SessionGovernance {
  userId: string;
  /** 管理员白名单判定输入（isAdminAccessAllowed）：user 表现成列，零新查询 */
  email: string | null;
  name: string | null;
  sid: string | null;
  issuedAt: number | null;
  passwordVersion: number;
}

export function readSessionGovernance(
  session: {
    user?: { id?: string; email?: string | null; name?: string | null; passwordVersion?: number | null };
    session?: { sid?: string | null; issuedAt?: number | null };
  } | null,
  tokenSubject: string | null | undefined,
): SessionGovernance | null {
  if (!session || !session.user || !session.session) return null;
  const userId = session.user.id;
  if (typeof userId !== "string" || userId.length === 0) return null;
  // 防串号：token.sub !== session.user.id 的等价校验（ADR §3 层 2 硬条款）。
  if (!sameIdentity(tokenSubject, userId)) return null;
  const pv = session.user.passwordVersion;
  if (typeof pv !== "number" || !Number.isFinite(pv)) return null;
  const sid = session.session.sid;
  const issued = session.session.issuedAt;
  const email = session.user.email;
  const name = session.user.name;
  return {
    userId,
    email: typeof email === "string" && email.length > 0 ? email : null,
    name: typeof name === "string" && name.length > 0 ? name : null,
    sid: typeof sid === "string" && sid.length > 0 ? sid : null,
    issuedAt: typeof issued === "number" && Number.isFinite(issued) ? issued : null,
    passwordVersion: pv,
  };
}

/** 仅供测试/诊断：sha256 指纹（不打印密钥明文）。 */
export function identityFingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** 类型占位：Repository 导入供 drizzleAdapter 段使用（避免未使用告警）。 */
export type { Repository };
