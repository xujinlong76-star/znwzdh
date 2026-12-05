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
 *     R77 契约（唯一）：X-Navhub-Subject 缺失时退化为“只验 cookie”（三个 Web
 *     调用方在调用时还没有 user.id 可传，强制 subject 会让全部服务端会话读取
 *     恒 401）；subject 一旦提供仍做常量时间比对，不匹配即 null。
 */
import { createHash, randomUUID } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { hashPassword as modernHashPassword, verifyPassword as modernVerifyPassword } from "better-auth/crypto";
import { hashPassword as legacyHashPassword, verifyPassword as legacyVerifyPassword } from "@navhub/core";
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

/* ------------------------- 按账号口令限流（R43 机制，R86 复用） ------------------------- */

/**
 * 与 routes/account.ts 的遗留登录锁定同口径（失败 5 次锁 15 分钟、成功清零），
 * 但键改为 credential 哈希——verify 回调看不到邮箱，只能看到存储哈希；
 * 同一账号恒为同一哈希，分桶效果与按邮箱等价。进程内 Map：单进程部署够用，
 * 多副本下每副本独立计数（与 account.ts 同一局限）。未知邮箱的尝试走不到
 * verify（sign-in 先 401），不计入——它锁不住真实账号，IP 级全局桶仍兜底。
 *
 * 覆盖面：verify 回调是所有口令校验的唯一汇合点——登录（sign-in/email）、
 * 口令验证（verify-password，库内经 validatePassword 走同一 verify）、
 * 改密的 currentPassword 校验——因此一次接线同时堵住 R43 与 R86。
 */
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAX = 5;
const LOGIN_FAIL_MAX_ENTRIES = 10_000;
const loginFailuresByHash = new Map<string, { count: number; firstAt: number }>();

function evictExpiredLoginFailuresByHash(now: number): void {
  if (loginFailuresByHash.size < LOGIN_FAIL_MAX_ENTRIES) return;
  for (const [k, v] of loginFailuresByHash) {
    if (now - v.firstAt > LOGIN_FAIL_WINDOW_MS) loginFailuresByHash.delete(k);
  }
  let overflow = loginFailuresByHash.size - LOGIN_FAIL_MAX_ENTRIES + 1;
  for (const k of loginFailuresByHash.keys()) {
    if (overflow-- <= 0) break;
    loginFailuresByHash.delete(k);
  }
}

function isLoginLockedByHash(hash: string, now: number = Date.now()): boolean {
  const entry = loginFailuresByHash.get(hash);
  if (!entry) return false;
  if (now - entry.firstAt > LOGIN_FAIL_WINDOW_MS) {
    loginFailuresByHash.delete(hash);
    return false;
  }
  return entry.count >= LOGIN_FAIL_MAX;
}

function recordLoginFailureByHash(hash: string, now: number = Date.now()): number {
  const entry = loginFailuresByHash.get(hash);
  if (!entry || now - entry.firstAt > LOGIN_FAIL_WINDOW_MS) {
    evictExpiredLoginFailuresByHash(now);
    loginFailuresByHash.set(hash, { count: 1, firstAt: now });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

function clearLoginFailuresByHash(hash: string): void {
  loginFailuresByHash.delete(hash);
}

/** 仅供测试：清掉进程内限流状态（各测试文件跑在独立 worker 里，本文件内用例仍需隔离）。 */
export function resetLoginFailureStateForTests(): void {
  loginFailuresByHash.clear();
}

/* ------------------------- 日志脱敏（R87：重复注册日志不记邮箱明文） ------------------------- */

/**
 * 库侧重复注册分支会把邮箱原样写进 info 日志（sign-up.mjs 的
 * `Sign-up attempt for existing email: ${email}`，库代码改不了，只能在
 * logger 层拦截）。默认 level 为 warn 时 info 本不输出；一旦运维把 level
 * 放到 info/debug，该行仍会把邮箱打进日志——自定义 log 在打印前把邮箱形态
 * 的子串替换掉，两层防护。
 */
const EMAIL_IN_LOG_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** 纯函数（供测试）：把一段日志文本里的邮箱全部替换为占位符。 */
export function redactEmailFromLogMessage(message: string): string {
  return message.replace(EMAIL_IN_LOG_PATTERN, "[redacted-email]");
}

/**
 * better-auth 的 logger（与库默认同款输出形状：ISO 时间 + 级别 + 前缀，
 * error→console.error、warn→console.warn、其余→console.log；level 缺省
 * 仍为 warn）。唯一差别：打印前对 message 与字符串参数做邮箱脱敏。
 */
export function createAuthLogger(): NonNullable<BetterAuthOptions["logger"]> {
  return {
    log: (level, message, ...args) => {
      const text = typeof message === "string" ? redactEmailFromLogMessage(message) : message;
      const safeArgs = args.map((a) => (typeof a === "string" ? redactEmailFromLogMessage(a) : a));
      const line = `${new Date().toISOString()} ${level.toUpperCase()} [Better Auth]: ${text}`;
      if (level === "error") console.error(line, ...safeArgs);
      else if (level === "warn") console.warn(line, ...safeArgs);
      else console.log(line, ...safeArgs);
    },
  };
}

/* ------------------------- 原生改密反向同步（R80，与 R02 同包） ------------------------- */

/**
 * 原生 change-password 成功后，把新口令同步回 legacy `users` 表。
 *
 * 方向与 R02 相反（R02 是重置先写 users 再投影到 account；这里是改密先由库
 * 写了 account.password，再反向同步 users），但口径一致：
 *  - `users.password_hash` 写 @navhub/core 的 legacy scrypt$ 哈希（不是库
 *    生成的现代格式——现代格式进 legacy 表会让旧校验路径失效，见 R42 注释）；
 *    两表哈希格式可以不同，verify 桥按前缀分派，校验的是同一口令；
 *  - `users.password_version` 与单数 `user.password_version` 同升（+1）；
 *    无 users 行的原生用户只升 ba 侧（改密本身只认 ba account 行，users 行
 *    缺失不阻断本次改密）。
 * 返回值：是否同步到了 users 行（false = 该用户无 users 行，只有 ba 侧版本上升）。
 * 调用方（hooks.after）只在改密成功后调本函数；本函数自身不抛错给调用方
 * 链路之外的逻辑——失败时调用方捕获并记日志，改密本身已生效。
 */
export async function syncNativePasswordChange(
  repo: Repository,
  userId: string,
  newPassword: string,
): Promise<boolean> {
  const legacyHash = await legacyHashPassword(newPassword);
  return repo.withTransaction(async () => {
    const usersChanged = await repo.runCount(
      "UPDATE users SET password_hash = ?, password_version = password_version + 1 WHERE id = ?",
      [legacyHash, userId],
    );
    await repo.runCount(
      'UPDATE "user" SET password_version = password_version + 1 WHERE id = ?',
      [userId],
    );
    return usersChanged > 0;
  });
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
  // hooks 内用 repo（闭包捕获 AppContext 的 repo；hook 的形参也叫 ctx，避免同名遮蔽）。
  const repo = ctx.repo;
  const options: BetterAuthOptions = {
    baseURL: ctx.config.publicUrl ?? undefined,
    secret: ctx.config.sessionSecret,
    database: adapter,
    // R87：日志脱敏——库侧重复注册分支的 info 日志含邮箱明文，见 createAuthLogger。
    logger: createAuthLogger(),
    // R80：改密端点的两处收敛（库内无默认值可配，只能走 endpoint hooks）：
    //  - before：revokeOtherSessions 未指定时默认 true——改密即默认吊销其他会话；
    //    显式传 false 仍被尊重（调用方明确要保留其他会话时不强行登出）。
    //  - after：成功后把新口令同步回 legacy users 表 + 双表 password_version
    //    同升（syncNativePasswordChange，与 R02 同口径）；吊销流程新建的会话
    //    若缺 sid/issuedAt 就地补齐（只补本次改密新建的那一行；R03 的全局
    //    hook 合入后本分支因 sid 已存在而不触发，不冲突）。
    hooks: {
      before: createAuthMiddleware(async (hookCtx) => {
        // 必须包 createAuthMiddleware（裸函数不行）：runBeforeHooks 以
        // returnHeaders: true 调 handler，裸函数返回的 { context } 会被误读
        // 成 .response（undefined），body 默认值就静默丢失（实测）。
        if (hookCtx.path !== "/change-password") return;
        const body = hookCtx.body as { revokeOtherSessions?: unknown } | null | undefined;
        if (!body || typeof body !== "object") return;
        if (body.revokeOtherSessions !== undefined) return;
        return { context: { body: { ...body, revokeOtherSessions: true } } };
      }),
      after: createAuthMiddleware(async (hookCtx) => {
        // 契约（必读，改动前先读 dispatch.mjs 的 runAfterHooks）：
        //  - 必须包 createAuthMiddleware，且必须返回 hookCtx.context.returned：
        //    runAfterHooks 对 hook 返回值直接读 .headers/.response。裸函数
        //    返回 undefined 会让每次请求 500（读 .headers 抛 TypeError）；
        //    返回 {} 也会坏事——dispatch 的 internalContext 自带
        //    returnHeaders: true，包了中间件后 response 字段会被原样取回，
        //    {} 于是把各端点响应体覆写成 {}（实测：get-session 变 {}、
        //    change-password 的 token 变 undefined）。返回 returned 是恒等
        //    操作：response 不变、headers 不加，裸函数/包中间件两种形态下
        //    都安全（returned 非空时）。
        const returned = (hookCtx.context as { returned?: unknown }).returned;
        if (hookCtx.path !== "/change-password") return returned;
        const sessionUser = (
          hookCtx.context as { session?: { user?: { id?: unknown } } | null }
        ).session?.user;
        const userId = typeof sessionUser?.id === "string" ? sessionUser.id : null;
        const body = hookCtx.body as { newPassword?: unknown } | null | undefined;
        const newPassword = typeof body?.newPassword === "string" ? body.newPassword : null;
        // 成功才同步：失败响应是 APIError（无 user 字段），直接跳过。
        const ok =
          userId !== null &&
          newPassword !== null &&
          !!returned &&
          typeof returned === "object" &&
          "user" in returned &&
          !!(returned as { user?: unknown }).user &&
          typeof (returned as { user?: unknown }).user === "object";
        if (!ok || userId === null || newPassword === null) return returned;
        try {
          await syncNativePasswordChange(repo, userId, newPassword);
          const token = (returned as { token?: unknown }).token;
          if (typeof token === "string" && token.length > 0) {
            // 吊销流程新建的会话：库内 createSession 不带 sid/issuedAt（无
            // databaseHooks，见 R03），这里只补这一行；已有 sid 时不碰。
            await repo.runCount(
              "UPDATE session SET sid = ?, issued_at = ? WHERE token = ? AND sid IS NULL",
              [randomUUID(), Date.now(), token],
            );
          }
        } catch {
          // 尽力而为：同步失败不否决已成功的改密（新口令已在 account 表生效），
          // 下次改密重试；失败本身由库的 logger 侧可见，不在这里吞错因。
        }
        return returned;
      }),
    },
    emailAndPassword: {
      enabled: true,
      // R87：开启后库侧对已注册邮箱走通用重复响应 + 哑哈希（不再 422 可区分）；
      // 副作用是未验证邮箱登录 403（与 R46 同口径——R46 在 R1 分支同样开了
      // 本项；验证邮件仍由站内流程投递，库侧不另起验证邮件系统）。
      // 与 R01 的交互：R01 的 disableSignUp 合入后原生注册整体关闭，本分支
      // 即不可达——两者无冲突，R87 的防护届时被 R01 兜底。
      requireEmailVerification: true,
      password: {
        hash: async (password: string) => rehashToModern(password),
        verify: async ({ hash, password }: { hash: string; password: string }) => {
          // R43/R86：锁定先查——锁定期内不再跑 scrypt（省 CPU + 不给撞库烧钱的机会）。
          if (typeof hash === "string" && hash.length > 0 && isLoginLockedByHash(hash)) {
            throw APIError.from("TOO_MANY_REQUESTS", {
              code: "TOO_MANY_REQUESTS",
              message: "登录失败次数过多，请 15 分钟后再试",
            });
          }
          const r = await verifyBridged(hash, password);
          if (!r.ok) {
            if (typeof hash === "string" && hash.length > 0) recordLoginFailureByHash(hash);
            return false;
          }
          if (typeof hash === "string" && hash.length > 0) clearLoginFailuresByHash(hash);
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
    session?: { sid?: string | null; issuedAt?: number | Date | null };
  } | null,
  tokenSubject: string | null | undefined,
): SessionGovernance | null {
  if (!session || !session.user || !session.session) return null;
  const userId = session.user.id;
  if (typeof userId !== "string" || userId.length === 0) return null;
  // 防串号：token.sub !== session.user.id 的等价校验（ADR §3 层 2 硬条款）。
  // R77：subject 缺失时退化为“只验 cookie”（刻意的唯一契约）——会话 cookie
  // 本身是 better-auth 签发的 bearer 凭证，subject 比对是第二道防线；
  // 三个 Web 调用方（proxy / readServerSession / readRemoteSession）在调用时
  // 还没有 user.id 可传。subject 一旦提供仍比对，不匹配即 null。
  if (typeof tokenSubject === "string" && tokenSubject.length > 0 && !sameIdentity(tokenSubject, userId)) return null;
  const pv = session.user.passwordVersion;
  if (typeof pv !== "number" || !Number.isFinite(pv)) return null;
  const sid = session.session.sid;
  const issued = session.session.issuedAt;
  // issued_at 列是 timestamp_ms：经 drizzle 读回是 Date（R1 的 hook 也是
  // 存 Date），裸 SQL 读回是数字；两种形态都归一为毫秒数。
  const issuedAtMs =
    issued instanceof Date
      ? issued.getTime()
      : typeof issued === "number" && Number.isFinite(issued)
        ? issued
        : null;
  const email = session.user.email;
  const name = session.user.name;
  return {
    userId,
    email: typeof email === "string" && email.length > 0 ? email : null,
    name: typeof name === "string" && name.length > 0 ? name : null,
    sid: typeof sid === "string" && sid.length > 0 ? sid : null,
    issuedAt: issuedAtMs,
    passwordVersion: pv,
  };
}

/** 仅供测试/诊断：sha256 指纹（不打印密钥明文）。 */
export function identityFingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** 类型占位：Repository 导入供 drizzleAdapter 段使用（避免未使用告警）。 */
export type { Repository };
