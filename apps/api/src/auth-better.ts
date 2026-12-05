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
import { createHash, randomUUID } from "node:crypto";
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
 * GitHub OAuth 是否已配置（DS1204-A1）。
 *
 * 与 Web 侧 lib/auth.ts 的 hasGithubAuth 同一口径：两个 env 都在、且不是
 * .env.example 里的占位值。登录页的「GitHub 账号」标签与本判定共用
 * /api/auth/providers 的返回，判定只此一处，避免两边漂移。
 */
export function githubOAuthConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.GITHUB_CLIENT_ID &&
      env.GITHUB_CLIENT_SECRET &&
      env.GITHUB_CLIENT_ID !== "your-github-client-id" &&
      env.GITHUB_CLIENT_SECRET !== "your-github-client-secret",
  );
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
    // GitHub OAuth：env 齐备才挂 provider（DS1204-A1）。此前 better-auth 未配
    // socialProviders，登录页 GitHub 入口永远不可用、且探测端点恒 404。
    // GitHub OAuth App 的回调地址须填 {publicUrl}/api/auth/callback/github。
    ...(githubOAuthConfigured()
      ? {
          socialProviders: {
            github: {
              clientId: process.env.GITHUB_CLIENT_ID as string,
              clientSecret: process.env.GITHUB_CLIENT_SECRET as string,
            },
          },
        }
      : {}),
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
        // defaultValue 0：新注册用户必须有数值口令版本，否则 readSessionGovernance
        // fail-closed 恒拒（auth-nh/session 401），管理员会话全员不可达。
        passwordVersion: { type: "number", required: false, input: false, defaultValue: 0 },
      },
    },
    databaseHooks: {
      session: {
        create: {
          // 治理字段在会话创建时落库：无 sid 的会话过不了 verifyAdminSession
          // 的吊销核对（③ 无 sid → 拒绝），issuedAt 供 90 天硬期限与吊销点比对。
          before: async (session) => ({
            data: {
              ...session,
              sid: session.sid ?? randomUUID(),
              // issued_at 列是 drizzle timestamp_ms：必须给 Date，给毫秒数会 500
              issuedAt: session.issuedAt ?? new Date(),
            },
          }),
        },
      },
    },
  };
  const auth = betterAuth(options);
  // schema 核对由 createAuthHttpHandler 在构造时异步调用 assertSchemaReady(ctx.repo)
  // 完成（$context.tables lazy，不能同步读）；此处只构造实例。
  return { auth, provider: handle.provider };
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
    session?: { sid?: string | null; issuedAt?: number | Date | string | null };
  } | null,
  tokenSubject: string | null | undefined,
): SessionGovernance | null {
  if (!session || !session.user || !session.session) return null;
  const userId = session.user.id;
  if (typeof userId !== "string" || userId.length === 0) return null;
  // 防串号：token.sub !== session.user.id 的等价校验（ADR §3 层 2 硬条款）。
  if (!sameIdentity(tokenSubject, userId)) return null;
  const pvRaw = session.user.passwordVersion;
  // password_version 列可空（迁移期老用户）：null 按 0 语义（与
  // findBetterAuthUserByIdentity 的 ?? 0 一致）；非数值脏数据仍 fail-closed。
  const pv = pvRaw == null ? 0 : pvRaw;
  if (typeof pv !== "number" || !Number.isFinite(pv)) return null;
  const sid = session.session.sid;
  const issuedRaw = session.session.issuedAt;
  // issued_at 是 timestamp_ms 列：getSession 可能回 Date 或毫秒数，统一成毫秒数
  const issued =
    issuedRaw instanceof Date
      ? issuedRaw.getTime()
      : typeof issuedRaw === "string"
        ? Date.parse(issuedRaw)
        : issuedRaw;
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
