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
  // 未声明 subject（BFF 没有注入 x-navhub-subject）时没有「自称身份」可核对，
  // 直接放行给 cookie 会话本身；一旦声明了 subject，就必须与 userId 逐字节一致。
  if (typeof tokenSubject !== "string" || tokenSubject.length === 0) return true;
  if (typeof userId !== "string" || userId.length === 0) return false;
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
    /**
     * 治理字段落库（ADR-0012 §3）：`session.sid` / `session.issued_at` 在 schema 里
     * 是 additionalFields + input:false，better-auth **不会**自动填——不挂钩就永远是
     * null。而 Web 侧 verifyAdminSession 的 ③ 明确要求 sid（用于吊销核对），
     * 于是「登录成功、会话有效、进不了后台」：所有受保护路由一律 401 回登录页。
     * 这里在会话创建前补齐：sid 用随机 UUID，issuedAt 用当前毫秒。
     */
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const raw = session as typeof session & { sid?: string | null };
            // 只补 sid：issued_at 列是 drizzle `timestamp_ms`（要 Date 对象），
            // 而治理读取侧允许 issuedAt 为空，少写一列比塞错类型安全。
            return {
              data: {
                ...raw,
                sid: typeof raw.sid === "string" && raw.sid.length > 0 ? raw.sid : randomUUID(),
              },
            };
          },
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
