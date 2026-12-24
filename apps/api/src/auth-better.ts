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
 *     lazy rehash + 90 天硬期限 + 按账号限流都在 verify 回调内实施（见 R42/R43，
 *     2026-12-05 安全修复：verify 是唯一能同时看到「口令明文 + 存储哈希」的点，
 *     且登录必经它，不依赖 HTTP 层解析 body）。
 *  3. 会话读取：readSessionForProxy —— fail-closed（无 cookie / 验签失败 / 字段缺失
 *     → null），并做 token.sub !== session.user.id 的防串号等价校验。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { hashPassword as modernHashPassword, verifyPassword as modernVerifyPassword } from "better-auth/crypto";
import { verifyPassword as legacyVerifyPassword } from "@navhub/core";
import { betterAuthSchema, type Repository } from "@navhub/store";
import type { AppContext } from "./context.ts";
import { secureEqual } from "./auth.ts";
import { normalizeOriginEntry } from "./cors-origins.ts";

/** 旧格式自描述前缀：scrypt$N$r$p$saltB64$hashB64（N=16384 r=8 p=1）。 */
export const LEGACY_PREFIX = "scrypt$";
/** 硬期限：搬迁时点起 90 天。 */
export const LEGACY_GRACE_MS = 90 * 24 * 60 * 60 * 1000;

export interface BridgeResult {
  ok: boolean;
  legacy: boolean;
}

/**
 * 按前缀判定是否为旧格式口令哈希。
 * @param hash 口令哈希（可为空）
 * @returns 旧格式返回 true，否则返回 false
 */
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

/* ------------------------- 登录限流（R43 + IP 双维，2026-12-14） ------------------------- */

/**
 * 防爆破 vs 定向锁号的双维策略（A 线 P2-3，此前只有账号维度：攻击者对
 * 受害者邮箱错 5 次即可把受害者锁 15 分钟，可反复续锁）：
 *  - (账号, IP) 桶：同一 IP 对同一账号 15 分钟错 5 次 → 该 IP 锁定。
 *    攻击者锁的是自己，受害者换 IP/原 IP 不受影响。
 *  - 账号全局桶：15 分钟累计错 20 次（多 IP 轮换撞库）→ 未知 IP 锁定；
 *    曾成功登录过的 IP（30 天内，每账号至多记 8 个）豁免全局桶，
 *    只受自己的 (账号, IP) 桶约束——受害者在常用 IP 上永远进得来。
 *  - 无 IP 上下文（非 HTTP 调用 verify）时退回旧口径：全局 5 次锁定，
 *    不给无 IP 路径开口子。HTTP 路径由 routes/auth-better.ts 用
 *    runWithLoginClientIp 注入 Fastify req.ip（其真实性取决于部署的
 *    NAVHUB_TRUST_PROXY 配置：未配可信代理时 req.ip 是 BFF 对端地址，
 *    全站共享一个桶，行为退化为旧口径、不弱于旧口径）。
 *  - 成功登录：清该 IP 桶 + 全局桶，并把该 IP 记入曾成功集合。
 * 键用 credential 哈希（verify 回调看不到邮箱，同一账号恒为同一哈希）。
 * 进程内 Map：单进程够用，多副本每副本独立计数（既有局限）。
 * 未知邮箱走不到 verify，不计入——锁不住真实账号，IP 级全局限流兜底。
 */
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAX_PER_IP = 5;
const LOGIN_FAIL_MAX_GLOBAL = 20;
const LOGIN_FAIL_MAX_ENTRIES = 10_000;
const LOGIN_KNOWN_IP_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LOGIN_KNOWN_IP_MAX_PER_ACCOUNT = 8;

interface LoginFailEntry { count: number; firstAt: number }
const loginFailuresByHash = new Map<string, LoginFailEntry>();
const loginFailuresByHashIp = new Map<string, LoginFailEntry>();
const loginKnownIpsByHash = new Map<string, Map<string, number>>();

const loginClientIpContext = new AsyncLocalStorage<string>();

/** 在登录请求上下文里注入客户端 IP（verify 回调经 ALS 读取）。 */
export function runWithLoginClientIp<T>(ip: string | null | undefined, fn: () => T): T {
  const normalized = typeof ip === "string" ? ip.trim() : "";
  return normalized ? loginClientIpContext.run(normalized, fn) : fn();
}

function currentLoginClientIp(): string | null {
  return loginClientIpContext.getStore() ?? null;
}

function evictLoginFailures(map: Map<string, LoginFailEntry>, now: number): void {
  if (map.size < LOGIN_FAIL_MAX_ENTRIES) return;
  for (const [k, v] of map) {
    if (now - v.firstAt > LOGIN_FAIL_WINDOW_MS) map.delete(k);
  }
  let overflow = map.size - LOGIN_FAIL_MAX_ENTRIES + 1;
  for (const k of map.keys()) {
    if (overflow-- <= 0) break;
    map.delete(k);
  }
}

function freshEntry(map: Map<string, LoginFailEntry>, key: string, now: number): LoginFailEntry | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (now - entry.firstAt > LOGIN_FAIL_WINDOW_MS) {
    map.delete(key);
    return null;
  }
  return entry;
}

function bumpLoginFailure(map: Map<string, LoginFailEntry>, key: string, now: number): number {
  const entry = freshEntry(map, key, now);
  if (!entry) {
    evictLoginFailures(map, now);
    map.set(key, { count: 1, firstAt: now });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

function isKnownLoginIp(hash: string, ip: string, now: number): boolean {
  const known = loginKnownIpsByHash.get(hash);
  const last = known?.get(ip);
  if (last === undefined) return false;
  if (now - last > LOGIN_KNOWN_IP_TTL_MS) {
    known!.delete(ip);
    return false;
  }
  return true;
}

/** 该 (账号, IP) 当前是否锁定。ip 为 null = 无 IP 上下文，退回旧全局口径。 */
export function isLoginLocked(hash: string, ip: string | null, now: number = Date.now()): boolean {
  const global = freshEntry(loginFailuresByHash, hash, now);
  if (!ip) return (global?.count ?? 0) >= LOGIN_FAIL_MAX_PER_IP;
  const perIp = freshEntry(loginFailuresByHashIp, hash + "|" + ip, now);
  if ((perIp?.count ?? 0) >= LOGIN_FAIL_MAX_PER_IP) return true;
  if ((global?.count ?? 0) >= LOGIN_FAIL_MAX_GLOBAL && !isKnownLoginIp(hash, ip, now)) return true;
  return false;
}

/** 记录一次登录失败（全局桶 + IP 桶双记）。 */
export function recordLoginFailure(hash: string, ip: string | null, now: number = Date.now()): void {
  bumpLoginFailure(loginFailuresByHash, hash, now);
  if (ip) bumpLoginFailure(loginFailuresByHashIp, hash + "|" + ip, now);
}

/** 记录一次登录成功：清桶 + 记曾成功 IP（有界）。 */
export function recordLoginSuccess(hash: string, ip: string | null, now: number = Date.now()): void {
  loginFailuresByHash.delete(hash);
  if (!ip) return;
  loginFailuresByHashIp.delete(hash + "|" + ip);
  let known = loginKnownIpsByHash.get(hash);
  if (!known) {
    if (loginKnownIpsByHash.size >= LOGIN_FAIL_MAX_ENTRIES) {
      const oldest = loginKnownIpsByHash.keys().next().value;
      if (oldest !== undefined) loginKnownIpsByHash.delete(oldest);
    }
    known = new Map();
    loginKnownIpsByHash.set(hash, known);
  }
  known.delete(ip);
  known.set(ip, now);
  while (known.size > LOGIN_KNOWN_IP_MAX_PER_ACCOUNT) {
    const oldest = known.keys().next().value;
    if (oldest === undefined) break;
    known.delete(oldest);
  }
}

/** 锁定剩余秒数（窗口剩余时长）；未锁定返回 0。429 包络 quota/Retry-After 同源。 */
export function loginLockRemainingSeconds(
  hash: string,
  ip: string | null = null,
  now: number = Date.now(),
): number {
  // 只计算真正触发当前锁定的桶。未达到阈值的另一个桶不能延长 Retry-After。
  const candidates: LoginFailEntry[] = [];
  const global = freshEntry(loginFailuresByHash, hash, now);
  if (!ip) {
    if (global && global.count >= LOGIN_FAIL_MAX_PER_IP) candidates.push(global);
  } else {
    const perIp = freshEntry(loginFailuresByHashIp, hash + "|" + ip, now);
    if (perIp && perIp.count >= LOGIN_FAIL_MAX_PER_IP) candidates.push(perIp);
    if (
      global &&
      global.count >= LOGIN_FAIL_MAX_GLOBAL &&
      !isKnownLoginIp(hash, ip, now)
    ) {
      candidates.push(global);
    }
  }
  const remaining = candidates
    .map((entry) => LOGIN_FAIL_WINDOW_MS - (now - entry.firstAt))
    .filter((ms) => ms > 0);
  return remaining.length ? Math.ceil(Math.max(...remaining) / 1000) : 0;
}

/**
 * 按邮箱查锁定剩余秒数（派发层组装 429 包络用）：邮箱 → credential 哈希 →
 * 锁定表。ip 须与 verify 时同一来源，否则剩余秒数可能与实际锁定不一致。
 */
export async function loginLockRemainingSecondsForEmail(
  repo: Repository,
  email: string,
  ip: string | null = null,
): Promise<number> {
  const rows = await repo.raw(
    "SELECT a.password AS password FROM account a JOIN \"user\" u ON u.id = a.user_id WHERE u.email = ? AND a.provider_id = 'credential' LIMIT 1",
    [email],
  );
  const hash = rows[0]?.password as unknown;
  if (typeof hash !== "string" || hash.length === 0) return 0;
  return loginLockRemainingSeconds(hash, ip);
}

/** 返回实际触发当前锁定的阈值：IP 桶为 5，全局桶为 20；无 IP 退回旧阈值 5。 */
export function loginLockQuotaLimit(
  hash: string,
  ip: string | null = null,
  now: number = Date.now(),
): number {
  const global = freshEntry(loginFailuresByHash, hash, now);
  if (!ip) return global && global.count >= LOGIN_FAIL_MAX_PER_IP ? LOGIN_FAIL_MAX_PER_IP : 0;
  const perIp = freshEntry(loginFailuresByHashIp, hash + "|" + ip, now);
  if (perIp && perIp.count >= LOGIN_FAIL_MAX_PER_IP) return LOGIN_FAIL_MAX_PER_IP;
  if (global && global.count >= LOGIN_FAIL_MAX_GLOBAL && !isKnownLoginIp(hash, ip, now)) {
    return LOGIN_FAIL_MAX_GLOBAL;
  }
  return 0;
}

/** 仅供测试：清掉进程内限流状态。 */
export function resetLoginFailureStateForTests(): void {
  loginFailuresByHash.clear();
  loginFailuresByHashIp.clear();
  loginKnownIpsByHash.clear();
}

/* ------------------------- R44 / R26 配置口径 ------------------------- */

/**
 * R44：GitHub OAuth 应用凭证，与 Web 侧 `hasGithubAuth`（lib/auth.ts）同一份
 * 环境变量口径（GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET）。两项缺一或为占位值
 * 即视为未配置——此时不注册 provider，登录页的 /api/auth/providers 探针也
 * 不返回 github，两侧永不同步漂移。OAuth access_token 由 better-auth 按其
 * 标准行为存在 `account` 表行上（access_token 列），不走 Web 侧已无写入点的
 * EncryptedServerTokenStore。
 */
export function githubOAuthConfig(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  if (clientId === "your-github-client-id" || clientSecret === "your-github-client-secret") return null;
  return { clientId, clientSecret };
}

/**
 * R26：显式受信源 = 站点 Web 源。来源：publicUrl 自身 origin + CORS 白名单里的
 * Web 源（NAVHUB_CORS_ORIGINS）。通配符 "*" 不是源，过滤掉；解析失败的条目跳过。
 * 待验证：真实登录 Origin 负测需部署环境（跨站 Origin 应 403），见修复笔记。
 *
 * 集成补记（2026-12-05 gate1 组装）：publicUrl 默认是 API 自身源
 * （http://localhost:8787），浏览器登录 POST 的 Origin 却是 Web 源
 * （http://localhost:3000 / E2E 随机端口）——只信 publicUrl 会把本机与
 * E2E 的真实登录全判 403（auth-better-fastify 等 6 条实证）。回环源
 * （localhost / 127.0.0.1 任意端口）一并受信：远端站点无法伪造回环
 * Origin（浏览器按真实源填写），CSRF 面不因此扩大；远端源仍只认
 * publicUrl + CORS 白名单。
 */
export function trustedAuthOrigins(config: {
  publicUrl?: string | null;
  corsOrigins?: readonly string[];
}): string[] {
  const out: string[] = [
    "http://localhost",
    "http://127.0.0.1",
    "http://localhost:*",
    "http://127.0.0.1:*",
  ];
  const push = (value: string | undefined | null): void => {
    // 与 CORS 白名单同一解析口径（cors-origins.ts）；`*` 不是源，过滤掉，
    // 非法条目跳过，不阻断启动。
    const origin = normalizeOriginEntry(value);
    if (!origin || origin === "*") return;
    if (!out.includes(origin)) out.push(origin);
  };
  push(config.publicUrl ?? undefined);
  for (const o of config.corsOrigins ?? []) push(o);
  return out;
}

/**
 * R42：取 credential account 行的 created_at（90 天硬期限锚点）。按口令哈希查：
 * verify 回调只有哈希没有 userId；哈希含 16 字节随机盐，同一账号恒唯一。
 * 返回 null = 行缺失或时间不可读，调用方按 isLegacyExpired 保守判过期。
 */
export async function findCredentialAccountCreatedAt(
  repo: Repository,
  passwordHash: string,
): Promise<number | null> {
  const rows = await repo.raw(
    "SELECT created_at FROM account WHERE password = ? AND provider_id = 'credential' LIMIT 1",
    [passwordHash],
  );
  const v = rows[0]?.created_at as unknown;
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v !== "") {
    const n = Date.parse(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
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
  const clientId = env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_CLIENT_SECRET?.trim();
  return Boolean(
    clientId &&
      clientSecret &&
      clientId !== "your-github-client-id" &&
      clientSecret !== "your-github-client-secret",
  );
}

/**
 * 构造 better-auth 实例。启动时核对 $context.tables 与 betterAuthSchema 键名。
 * password.verify 走 verify 桥（前缀分派），hash 走 better-auth 默认（新格式）。
 *
 * 安全修复 2026-12-05（R01/R03/R42/R43/R44/R46/R47）：
 *  - R01：`disableSignUp: true`——站内注册（/api/account/register，带保留名/
 *    保留域校验）是唯一注册入口；原生注册默认开启时任何人可用保留管理员邮箱
 *    自注册提权。管理员白名单的硬编码回退在 auth.config.ts（W2 负责）。
 *  - R46：`requireEmailVerification: true`——未验证邮箱登录 403；验证邮件由站内
 *    流程投递（/api/account/resend-verification），better-auth 侧不另起一套
 *    验证邮件系统（避免两套 token 表漂移）。
 *  - R47：会话有效期显式配置（7 天 + 每日滑动刷新，与 me.ts 的 7 天兜底同口径）。
 *    30 天绝对上限（SEC-07）：better-auth 1.7 的 session 选项无绝对上限配置，
 *    readSessionGovernance 优先按 issuedAt 判定，老会话回退标准 createdAt；两者都缺失则拒绝。
 *  - R26：`trustedOrigins` 显式写死为站点 Web 源（不再默认只跟 baseURL）。
 *  - R44：GitHub OAuth 有凭证才注册 provider（与 Web 侧同一 env 口径）。
 */
export function createBetterAuth(ctx: AppContext): BetterAuthHost {
  const handle = ctx.repo.drizzleOrm();
  // store 的 provider 口径是 "postgres"|"sqlite"，drizzleAdapter 用 "pg"|"sqlite"。
  const adapterProvider = handle.provider === "postgres" ? "pg" : "sqlite";
  const adapter = drizzleAdapter(handle.orm as Parameters<typeof drizzleAdapter>[0], {
    provider: adapterProvider,
    schema: betterAuthSchema,
  });
  const github = githubOAuthConfig();
  const options: BetterAuthOptions = {
    baseURL: ctx.config.publicUrl ?? undefined,
    secret: ctx.config.sessionSecret,
    database: adapter,
    trustedOrigins: trustedAuthOrigins(ctx.config),
    // GitHub OAuth：env 齐备才挂 provider（DS1204-A1）。此前 better-auth 未配
    // socialProviders，登录页 GitHub 入口永远不可用、且探测端点恒 404。
    // GitHub OAuth App 的回调地址须填 {publicUrl}/api/auth/callback/github。
    ...(github ? { socialProviders: { github } } : {}),
    // 账号链接口径（2026-12-18 显式写死，此前靠默认值不可见）：
    // 同邮箱本地账号未验证时，better-auth 拒绝把 GitHub 身份隐式链接
    // 进去，回调以 ?error=account_not_linked 落登录页引导先验证邮箱
    // （errorCallbackURL 见 Web 侧 auth-client，文案见 signin-failure）。
    // 刻意不设 trustedProviders=['github']：它不解除本地未验证门
    // （link-account 里是独立 OR 条件），只会绕过 provider 侧邮箱验证
    // ——GitHub 邮箱可未验证（provider 按 /user/emails 的 verified 标志
    // 如实上报），绕过即允许攻击者把受害者邮箱未验证挂到自己 GitHub
    // 后链接进受害者账号。也不设 requireLocalEmailVerified=false：
    // 上游已 deprecated、下一 minor 移除且门变无条件，且正是上游点名
    // 的预注册抢注 takeover（攻击者先以受害者邮箱注册未验证账号，
    // 受害者 OAuth 登录链进攻击者行并翻转 emailVerified，攻击者口令
    // 随即可用）。守卫：apps/api/test/auth-account-linking-guard.test.ts。
    account: {
      accountLinking: {
        enabled: true,
        requireLocalEmailVerified: true,
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
      password: {
        // 旧格式口令重算为新格式（lazy rehash 的哈希一步）
        hash: async (password: string) => rehashToModern(password),
        // 桥接校验：新旧哈希都走 verifyBridged，是否重哈希由外层 databaseHooks 决定
        verify: async ({ hash, password }: { hash: string; password: string }) => {
          // R43：锁定先查——锁定期内不再跑 scrypt（省 CPU + 不给撞库烧钱的机会）。
          const clientIp = currentLoginClientIp();
          if (typeof hash === "string" && hash.length > 0 && isLoginLocked(hash, clientIp)) {
            throw APIError.from("TOO_MANY_REQUESTS", {
              code: "TOO_MANY_REQUESTS",
              message: "登录失败次数过多，请 15 分钟后再试",
            });
          }
          const r = await verifyBridged(hash, password);
          if (!r.ok) {
            if (typeof hash === "string" && hash.length > 0) recordLoginFailure(hash, clientIp);
            return false;
          }
          if (typeof hash === "string" && hash.length > 0) recordLoginSuccess(hash, clientIp);
          if (!r.legacy) return true;
          // R42：legacy 哈希 90 天硬期限——锚点是 credential account.created_at。
          // 过期拒绝登录并引导重置（403 + LEGACY_PASSWORD_EXPIRED，区别于口令错的 401）。
          const createdAt = await findCredentialAccountCreatedAt(ctx.repo, hash);
          if (isLegacyExpired(createdAt)) {
            throw APIError.from("FORBIDDEN", {
              code: "LEGACY_PASSWORD_EXPIRED",
              message: "旧口令已超过 90 天有效期，请使用忘记密码重置",
            });
          }
          // R42：lazy rehash——登录成功且为 legacy 哈希时立即升级为现代格式写回
          // account.password（只升级登录读的这张表；users.password_hash 保持 legacy
          // 格式，现代格式进 legacy 表会让旧校验路径失效）。WHERE password=旧哈希：
          // 并发登录只有一方写成功，另一方 0 行是正常结果。写失败不否决本次登录
          // （口令已验证通过），下次登录重试。
          try {
            const modern = await rehashToModern(password);
            await ctx.repo.runCount(
              "UPDATE account SET password = ?, updated_at = ? WHERE password = ? AND provider_id = 'credential'",
              [modern, Date.now(), hash],
            );
          } catch {
            // 忽略：rehash 是尽力而为的升级，不影响本次登录结论
          }
          return true;
        },
      },
    },
    // session.additionalFields：治理字段（sid / issued_at）落库，不再依赖 JWE 解析。
    // R47：有效期显式配置——7 天过期、每日滑动刷新（与 me.ts:1067-1073 的 7 天兜底同口径）。
    session: {
      expiresIn: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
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
          // 的吊销核对（③ 无 sid → 拒绝），issuedAt 供 30 天绝对上限（SEC-07）
          // 与吊销点比对。注：90 天是 LEGACY_GRACE_MS（老口令哈希宽限），与会话无关。
          before: async (session) => ({
            data: {
              ...session,
              sid: session.sid ?? randomUUID(),
              // issued_at 列是 drizzle timestamp_ms：必须给 Date，给毫秒数会 500
              issuedAt: session.issuedAt ?? new Date(),
            },
          }),
          // 登录成功审计（与遗留 /api/account/login 的 account.login 同口径）：
          // 会话创建即登录成功。best-effort——审计写失败不否决已成立的登录，
          // 否则审计存储抖动会把全部用户锁在门外。
          after: async (session) => {
            try {
              const userId = (session as { userId?: unknown }).userId;
              if (typeof userId !== "string" || userId.length === 0) return;
              await ctx.repo.audit({
                actor: userId,
                actorKind: "user",
                action: "account.login",
              });
            } catch {
              // 忽略：审计是尽力而为，失败不阻断登录结论。
            }
          },
        },
        delete: {
          // R54：登出删 better-auth 会话行时，同步吊销 legacy sessions 表里的
          // 同一设备行（token = sha256(sid)），登出后设备列表不再列出它。
          // 尽力而为：失败不否决登出。
          after: async (session) => {
            try {
              const sid = (session as { sid?: unknown }).sid;
              const userId = (session as { userId?: unknown }).userId;
              if (typeof sid !== "string" || sid.length === 0) return;
              if (typeof userId !== "string" || userId.length === 0) return;
              const token = createHash("sha256").update(sid).digest("hex");
              await ctx.repo.revokeSessionDevice(userId, token);
            } catch {
              // 忽略：legacy 行缺失或写失败都不该让登出失败
            }
          },
        },
      },
      user: {
        create: {
          // R44/R45：经 better-auth 建用户的路径（现为 GitHub OAuth）创建用户后，
          // 把用户镜像进复数 users 表——否则 isSessionRevoked 在 users 表查无此人、
          // 恒判吊销，OAuth 用户登录后处处 401。尽力而为：失败不否决登录。
          // email_verified：同步 provider 的真实验证状态（账号-G2），镜像
          // 不再恒记 1；管理员判定只读 better-auth 真列，镜像仅止假数据扩散。
          after: async (user) => {
            try {
              const email = typeof user.email === "string" ? user.email : null;
              const name =
                typeof user.name === "string" && user.name.length > 0
                  ? user.name
                  : (email?.split("@")[0] ?? user.id);
              await ctx.repo.upsertOauthUser({
                id: user.id, username: name, email, source: "github",
                emailVerified: (user as { emailVerified?: unknown }).emailVerified === true,
              });
            } catch {
              // 账号-G4 可见性：镜像失败不再静默——审计留痕（target 只记
              // user.id、不记邮箱明文），但绝不否决登录（best-effort 不变）；
              // 审计自身失败再嵌套吞掉，缺行由 auth-nh 自愈补齐。
              console.error("[navhub-auth] OAuth 用户镜像写入失败（登录不受影响）");
              try {
                await ctx.repo.audit({
                  actor: "system",
                  actorKind: "system",
                  action: "account.oauth_mirror_failed",
                  target: user.id,
                });
              } catch {
                // 忽略：审计是尽力而为，失败不阻断登录结论。
              }
            }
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
  /**
   * 邮箱验证状态（账号-G2）：better-auth user.email_verified 真列，仅
   * ===true 为 true。PR1 只加字段不改判定——未验证会话照常返回，
   * fail-closed 严判在 web PR2（api 字段上线回读后才合，防锁管理员）。
   * 镜像 users.email_verified 绝不作判定源。
   */
  emailVerified: boolean;
  name: string | null;
  sid: string | null;
  issuedAt: number | null;
  passwordVersion: number;
}

/** 会话绝对上限：签发满 30 天即失效（SEC-07）。better-auth 的 expiresIn（7 天）
 * 是滑动刷新（updateAge 24h），持续活跃的会话永不过期；这里按签发时间硬切，
 * 与 7 天滑动过期取更严者。 */
const SESSION_ABSOLUTE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 会话读取（fail-closed）：校验 token 主体与 session 用户一致后返回治理字段，任一缺失返回 null。
 * @param session better-auth 会话对象
 * @param tokenSubject token 主体（防串号校验输入）
 * @returns 治理字段或 null
 */
export function readSessionGovernance(
  session: {
    user?: { id?: string; email?: string | null; name?: string | null; passwordVersion?: number | null; emailVerified?: unknown };
    session?: {
      sid?: string | null;
      issuedAt?: number | Date | string | null;
      /** Better Auth 标准列，老会话没有 issuedAt 时作为稳定的签发时间回退。 */
      createdAt?: number | Date | string | null;
    };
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
  const toTimestampMs = (raw: number | Date | string | null | undefined): number | null => {
    const value = raw instanceof Date ? raw.getTime() : typeof raw === "string" ? Date.parse(raw) : raw;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  // 新会话优先使用治理字段；旧会话回退 Better Auth 不会滑动更新的 createdAt。
  // 两者都缺失/损坏时 fail-closed，不能让缺字段成为绕过绝对上限的通道。
  const issued = toTimestampMs(session.session.issuedAt) ?? toTimestampMs(session.session.createdAt);
  if (issued === null) return null;
  const ageMs = Date.now() - issued;
  // SEC-07：30 天绝对上限；未来时间戳超过 5 分钟也拒绝，避免异常时钟/脏数据绕过。
  if (ageMs < -5 * 60_000 || ageMs >= SESSION_ABSOLUTE_MAX_AGE_MS) return null;
  const email = session.user.email;
  const name = session.user.name;
  return {
    userId,
    email: typeof email === "string" && email.length > 0 ? email : null,
    emailVerified: session.user.emailVerified === true,
    name: typeof name === "string" && name.length > 0 ? name : null,
    sid: typeof sid === "string" && sid.length > 0 ? sid : null,
    // issued_at 列是 timestamp_ms：drizzle 读回 Date，JSON 层是 ISO 串，
    // 旧客户端也可能直接传毫秒数——三者都归一化成毫秒数。
    issuedAt: issued,
    passwordVersion: pv,
  };
}

/** 仅供测试/诊断：sha256 指纹（不打印密钥明文）。 */
export function identityFingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** 类型占位：Repository 导入供 drizzleAdapter 段使用（避免未使用告警）。 */
export type { Repository };
