import type { Repository } from "../repository.ts";
import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword, validatePassword } from "@navhub/core";
import type {
  UserRecord,
} from "./records.ts";
import {
  rowToUser,
} from "./dialect.ts";

/**
 * UserRecord 的公开列清单（与 rowToUser 映射的字段逐一对应）。
 *
 * 凡是产出 UserRecord 的查询一律只取这些列，绝不用 `SELECT *`：
 * users 行里还有 password_hash，整行读回会让凭据哈希进入行对象，
 * 再经 rowToUser 扩散到返回值——CodeQL 的密码污点正是沿这条路径
 * 从 createUserWithPassword 的返回值流进 emitNotification 的
 * identity（PR #574 第二轮告警）。唯一允许读 password_hash 的是
 * syncBetterAuthUser（凭据投影同步，返回值 void，不产出用户记录）。
 */
const USER_PUBLIC_COLUMNS = "id, username, role, email, avatar, source, email_verified, password_version";

/**
 * OAuth 身份 → users 行的唯一入口。
 *
 * **绑定策略：只认 provider 身份（`id` = `provider:providerId`）与 username 精确匹配，
 * 不再按 email 兜底绑定。**
 */
export async function upsertOauthUser(repo: Repository, input: { id?: string; username: string; email?: string | null | undefined; avatar?: string | null | undefined; source?: string | undefined}): Promise<UserRecord> {
  // 认领判定只需要 id，不整行读回（含 password_hash 的行对象不进本函数）。
  const byId = input.id ? (await repo.raw("SELECT id FROM users WHERE id = ? LIMIT 1", [input.id]))[0] : undefined;
  // username 兜底的认领边界（T7-1）：
  //  - 带规范 id 的调用（现行唯一生产调用方 /api/users/sync）：只允许认领「未绑定
  //    provider 身份」的历史行（随机 UUID / 旧用户名主键）。已绑定 github:<id> 等
  //    规范身份的行不可被 username 命中改写——否则原用户在 provider 改名后，
  //    新用户注册同名即可冒领其资料行（email/avatar 被覆盖）。
  //  - 不带 id 的旧式调用（存量测试 / 遗留客户端）：保持历史行为，按 username 认领。
  //    冒领攻击者必然持有自己的 provider id（即走带 id 分支），此放宽不构成新风险面。
  // credentials 行同样是裸 UUID（createUserWithPassword 随机 UUID + source='local'
  // + password_hash 非空），与「未绑定 provider 身份的历史行」在 id 形状上不可区分。
  // username 是可自由设置的显示名（同步体 / better-auth user.name 均不与目标行绑定），
  // 若认领命中 credentials 行，下方 UPDATE 会把其邮箱覆写为同步带来的邮箱并写入
  // identity_aliases，攻击者再走忘记密码即可接管该账号。故认领必须排除有口令的
  // 行与 source='local' 行；历史 OAuth 行 password_hash='' 仍可认领。
  const usernameClaimSql = input.id
    ? "SELECT id FROM users WHERE username = ? AND id NOT LIKE '%:%' AND (password_hash IS NULL OR password_hash = '') AND (source IS NULL OR source <> 'local') LIMIT 1"
    : "SELECT id FROM users WHERE username = ? AND (password_hash IS NULL OR password_hash = '') AND (source IS NULL OR source <> 'local') LIMIT 1";
  const byUsername = byId ? undefined
    : (await repo.raw(usernameClaimSql, [input.username]))[0];
  const row = byId ?? byUsername;
  if (row) {
    try {
      await repo.run(
        "UPDATE users SET email = COALESCE(?, email), avatar = COALESCE(?, avatar), source = ? WHERE id = ?",
        [input.email ?? null, input.avatar ?? null, input.source ?? "github", String(row.id)],
      );
    } catch {
      // 该 email 已属于另一行（历史重复数据或跨 provider 同邮箱）：只更新非唯一字段。
      await repo.run(
        "UPDATE users SET avatar = COALESCE(?, avatar), source = ? WHERE id = ?",
        [input.avatar ?? null, input.source ?? "github", String(row.id)],
      );
    }
    // 历史行被 canonical provider 身份认领后，users.id 仍是旧 UUID。必须把
    // “旧 id -> provider:providerId” 持久化，否则密码重置只能吊销 credentials:<uuid>，
    // 真实 github:<providerId> 会话会继续有效。identity_aliases 已是双方言共享底座。
    if (input.id && input.id !== String(row.id)) {
      await repo.run(
        `INSERT INTO identity_aliases (alias, canonical, created_at) VALUES (?,?,?)
         ON CONFLICT (alias) DO UPDATE SET canonical = excluded.canonical`,
        [String(row.id), input.id, Date.now()],
      );
    }
    const updated = (await repo.raw(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`, [String(row.id)]))[0];
    if (!updated) throw new Error("更新用户后无法读回");
    return rowToUser(updated);
  }
  const id = input.id ?? randomUUID();
  // password_hash 为 NOT NULL；OAuth 用户无密码，置空串（登录走 better-auth 会话，不查 users 表口令）
  const insert = async (username: string, email: string | null): Promise<void> => {
    await repo.run(
      "INSERT INTO users (id, username, password_hash, role, email, avatar, source, email_verified, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      [id, username, "", "user", email, input.avatar ?? null, input.source ?? "github", 1, Date.now()],
    );
  };
  // username 全局唯一：插入失败逐层降级——原用户名+email → 原用户名+null email
  // （email 撞唯一索引时，保住用户名）→ 消歧用户名（用户名被他人占用时，追加
  // provider 数字后缀，tap 同名导入的既有模式）。绝不覆盖他人行，也不让登录因同名而 500。
  const fallbackSuffix = input.id?.includes(":") ? input.id.split(":").pop()! : randomUUID().slice(0, 8);
  const disambiguated = `${input.username.slice(0, 56)}-${fallbackSuffix}`;
  let storedEmail = input.email ?? null;
  let storedUsername = input.username;
  let inserted = false;
  try {
    await insert(storedUsername, storedEmail);
    inserted = true;
  } catch { /* 落降级链 */ }
  if (!inserted && storedEmail !== null) {
    storedEmail = null;
    try {
      await insert(storedUsername, null);
      inserted = true;
    } catch { /* 用户名也冲突，继续降级 */ }
  }
  if (!inserted) {
    storedEmail = null;
    await insert(disambiguated, null);
    storedUsername = disambiguated;
  }
  return { id, username: storedUsername, role: "user", email: storedEmail, avatar: input.avatar ?? null, source: input.source ?? "github", emailVerified: true, passwordVersion: 0 };
}

// 按 id 或用户名取用户；找不到返回 null
export async function getUser(repo: Repository, idOrUsername: string): Promise<UserRecord | null> {
  const row = (await repo.raw(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ? OR username = ? LIMIT 1`, [idOrUsername, idOrUsername]))[0];
  return row ? rowToUser(row) : null;
}

/**
 * 更新用户中心个人展示资料（昵称 username / 头像 avatar）。
 * 若该登录身份尚未在 users 表落行，则按 canonical id 自动初始化一行。
 */
export async function updateUserProfileInfo(
  repo: Repository,
  identity: string,
  patch: { username?: string | undefined; avatar?: string | null | undefined; email?: string | null | undefined},
): Promise<{ ok: true; user: UserRecord } | { ok: false; reason: "username_taken" | "email_taken" | "invalid_input" }> {
  // 身份别名收敛（fullscan-1211 C2-F1 残余）：会话身份可能是
  // credentials:<裸 UUID>，注册行 id 是裸 UUID；此前按 identity 直查
  // 查不到就 INSERT 一行 id=credentials:... 的幻影行，与注册行分叉。
  // 先经别名集合定位真实行，后续冲突检查与更新都以真实行 id 为准。
  const aliasIds = await listUserIdentityAliases(repo, identity);
  let rowId = identity;
  for (const candidate of aliasIds) {
    const hit = (await repo.raw("SELECT id FROM users WHERE id = ? LIMIT 1", [candidate]))[0];
    if (hit) {
      rowId = String(hit.id);
      break;
    }
  }
  if (rowId === identity && identity.startsWith("credentials:")) {
    // users 无行但 better-auth user 有行（OAuth 镜像缺失等）：以裸 UUID 落行，
    // 与注册行 id 口径一致，不再产生 credentials: 前缀幻影行。
    rowId = identity.slice("credentials:".length);
  }
  const aliasPlaceholders = aliasIds.map(() => "?").join(", ");

  const cleanUsername = patch.username !== undefined ? patch.username.trim() : undefined;
  if (cleanUsername !== undefined && (cleanUsername.length < 1 || cleanUsername.length > 40)) {
    return { ok: false, reason: "invalid_input" };
  }
  if (cleanUsername) {
    if (RESERVED_USERNAMES.has(cleanUsername.toLowerCase())) {
      return { ok: false, reason: "username_taken" };
    }
    const conflict = (
      await repo.raw(`SELECT id FROM users WHERE username = ? AND id NOT IN (${aliasPlaceholders}) LIMIT 1`, [cleanUsername, ...aliasIds])
    )[0];
    if (conflict) {
      return { ok: false, reason: "username_taken" };
    }
  }

  // 邮箱与注册路径共用同一套校验（fullscan-1211 F1）：此前资料路径只查
  // 精确唯一性，可绑保留域 admin@navhub.local、可大小写双行、改邮箱不
  // 重置验证状态。归一小写 + 形状 + 保留域 + 大小写不敏感唯一性，
  // 变更后 email_verified 归零（新邮箱未经证明不得显示已验证）。
  let cleanEmail: string | null | undefined;
  if (patch.email !== undefined) {
    if (patch.email === null) {
      cleanEmail = null;
    } else {
      cleanEmail = patch.email.trim().toLowerCase();
      if (!isValidEmailShape(cleanEmail)) {
        return { ok: false, reason: "invalid_input" };
      }
      const emailDomain = cleanEmail.split("@")[1]?.toLowerCase();
      if (emailDomain && RESERVED_EMAIL_DOMAINS.has(emailDomain)) {
        return { ok: false, reason: "invalid_input" };
      }
      const conflict = (
        await repo.raw(`SELECT id FROM users WHERE lower(email) = ? AND id NOT IN (${aliasPlaceholders}) LIMIT 1`, [cleanEmail, ...aliasIds])
      )[0];
      if (conflict) {
        return { ok: false, reason: "email_taken" };
      }
      // C2-F1 残余：唯一性还要查 better-auth user 表——只存在于单数表的
      // 账号（OAuth 等）邮箱同样不得被资料改绑抢注，否则登录面与资料面分叉。
      if (await betterAuthTablesReady(repo)) {
        const baConflict = (
          await repo.raw(
            `SELECT id FROM ${betterAuthUserTableName(repo)} WHERE lower(email) = ? AND id NOT IN (${aliasPlaceholders}) LIMIT 1`,
            [cleanEmail, ...aliasIds],
          )
        )[0];
        if (baConflict) {
          return { ok: false, reason: "email_taken" };
        }
      }
    }
  }

  // 更新分支只需要现有 username/avatar/email 三个公开字段，不整行读回。
  const existing = (await repo.raw("SELECT username, avatar, email FROM users WHERE id = ? LIMIT 1", [rowId]))[0];
  if (!existing) {
    const source = identity.includes(":") ? identity.split(":")[0]! : "local";
    const defaultName = cleanUsername || (identity.includes(":") ? identity.split(":").slice(1).join(":") : identity);
    await repo.run(
      "INSERT INTO users (id, username, password_hash, role, email, avatar, source, email_verified, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      [rowId, defaultName, "", "user", cleanEmail ?? null, patch.avatar ?? null, source, 0, Date.now()],
    );
  } else {
    const nextUsername = cleanUsername ?? String(existing.username);
    const nextAvatar = patch.avatar === undefined ? (existing.avatar == null ? null : String(existing.avatar)) : patch.avatar;
    const existingEmail = existing.email == null ? null : String(existing.email).toLowerCase();
    const nextEmail = cleanEmail === undefined ? existingEmail : cleanEmail;
    const emailChanged = cleanEmail !== undefined && cleanEmail !== existingEmail;
    await repo.run(
      emailChanged
        ? "UPDATE users SET username = ?, avatar = ?, email = ?, email_verified = 0 WHERE id = ?"
        : "UPDATE users SET username = ?, avatar = ?, email = ? WHERE id = ?",
      [nextUsername, nextAvatar, nextEmail, rowId],
    );
  }

  const updated = (await repo.raw(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ? LIMIT 1`, [rowId]))[0];
  if (!updated) return { ok: false, reason: "invalid_input" };
  return { ok: true, user: rowToUser(updated) };
}

/* ------------------------- better-auth 投影同步（R02/R03/R45） ------------------------- */

/**
 * 单写路径收敛（2026-12-05 安全修复 R02/R03/R45）：
 *
 * 唯一写入口仍是复数 `users` 表（注册 / 改密 / 验邮都先写它），本函数把同一行
 * 同步投影到 better-auth 的单数 `user` + credential `account` 行，**与写 users
 * 在同一事务内完成**（调用方在 withTransaction 内调用，或本函数被包在
 * createUserWithPassword / updateUserPassword / setUserEmailVerified 各自的
 * withTransaction 里；嵌套时复用外层事务，见 Repository.withTransaction）。
 *
 * 约定（与 migrate.ts 回填保持一致）：
 *  - `user.id` = `users.id`（同一 id，两表靠它 join，登录后 governance 直接读）；
 *  - credential account 行：`provider_id='credential'`、`account_id=user.id`，
 *    id 用 `ba-cred:<userId>`；若已存在任意 credential 行（回填的 `ba-backfill:`
 *    或本站的 `ba-cred:`），一律先 UPDATE 口令——绝不留下两条 credential 行，
 *    否则 sign-in 的 `accounts.find(providerId==='credential' && accountId===id)`
 *    可能命中旧口令行（R02 复发）；
 *  - `account.created_at` 只在新建时写（取 users.created_at，即旧哈希诞生时刻，
 *    是 90 天硬期限的起算锚点），后续同步不改它；
 *  - `users.password_hash` 保持 legacy scrypt$ 格式原样搬运（verify 桥按前缀分派，
 *    登录读 `account.password`；lazy rehash 只升级 `account.password`，不碰
 *    `users.password_hash`——现代格式进 legacy 表会让旧校验路径失效）；
 *  - 口令为空（OAuth 用户）的行只同步 `user` 行，不建 credential account 行
 *    （OAuth 走 provider account 行登录，空口令行只会污染 credential 查找）。
 */
const BETTER_AUTH_CREDENTIAL_ACCOUNT_ID_PREFIX = "ba-cred:";

function betterAuthUserTableName(repo: Repository): string {
  // `user` 是 PostgreSQL 保留字，PG 下必须加双引号；SQLite 不必（与 migrate.ts 同口径）。
  return repo.db.dialect === "pg" ? '"user"' : "user";
}

/**
 * better-auth 四表是否已建（20261203 迁移前的老库没有）。同步投影前先探针，
 * 避免在事务内撞缺表错误把整笔写操作回滚（PG 事务内出错即整事务失效）。
 * 非缺表错误不吞。
 */
async function betterAuthTablesReady(repo: Repository): Promise<boolean> {
  try {
    await repo.raw(`SELECT id FROM ${betterAuthUserTableName(repo)} LIMIT 1`);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/no such table|does not exist/i.test(msg)) throw err;
    return false;
  }
}

export async function syncBetterAuthUser(repo: Repository, userId: string): Promise<void> {
  // 本函数是全仓唯一允许读 password_hash 的用户查询：凭据投影同步的本职
  // 就是把 scrypt 哈希搬进 better-auth account.password。显式列出所需
  // 列（含 password_hash），哈希只进 account 写入参数，函数返回 void，
  // 不产出任何用户记录，污点不出本函数。
  const row = (await repo.raw(
    "SELECT username, email, avatar, email_verified, password_version, created_at, password_hash FROM users WHERE id = ? LIMIT 1",
    [userId],
  ))[0];
  if (!row) return;
  const userTable = betterAuthUserTableName(repo);
  const email =
    row.email != null && String(row.email).length > 0
      ? String(row.email).toLowerCase()
      : `${userId}@backfill.invalid`;
  const name = String(row.username ?? userId);
  const emailVerified = Number(row.email_verified ?? 0) === 1 ? 1 : 0;
  const passwordVersion = Number(row.password_version ?? 0);
  const createdAt = Number(row.created_at ?? Date.now());
  const now = Date.now();
  await repo.run(
    `INSERT INTO ${userTable} (id, name, email, email_verified, image, created_at, updated_at, password_version) ` +
      `VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET ` +
      `name=excluded.name, email=excluded.email, email_verified=excluded.email_verified, ` +
      `password_version=excluded.password_version, updated_at=excluded.updated_at`,
    [userId, name, email, emailVerified, row.avatar ?? null, createdAt, now, passwordVersion],
  );
  const passwordHash = row.password_hash != null ? String(row.password_hash) : "";
  if (passwordHash.length === 0) return;
  const updated = await repo.runCount(
    "UPDATE account SET password = ?, updated_at = ? WHERE user_id = ? AND provider_id = 'credential'",
    [passwordHash, now, userId],
  );
  if (updated === 0) {
    await repo.run(
      "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) " +
        "VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
      [`${BETTER_AUTH_CREDENTIAL_ACCOUNT_ID_PREFIX}${userId}`, userId, "credential", userId, passwordHash, createdAt, now],
    );
  }
}

/* ------------------------- 账号生命周期（注册/登录/找回） ------------------------- */

/**
 * 邮箱格式的宽松校验：只挡明显非法，不追求 RFC 完备（注册转化率优先）。
 *
 * 线性实现（PR #574 CodeQL 第四轮）：旧正则 `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`
 * 在对抗串（`!@!.` + `!.` 重复）上多项式回溯（ReDoS）。本函数单趟扫描 +
 * indexOf 定位，复杂度 O(n)，且接受/拒绝语义与旧正则逐项等价
 * （等价对照见 auth-accounts.test.ts，含对抗串耗时量测）：
 *  - 恰好一个 `@`，本地段与域名段均非空；
 *  - 全串无空白（`\s` 的 JS 字符集，逐字核对）；
 *  - 域名含一个不在首尾的 `.`（等价于旧正则 `[^\s@]+\.[^\s@]+`：
 *    点前、点后各至少一个非空白非 `@` 字符；`a@b..c`、`a@.b.c` 仍合法）。
 * 长度上限 254（RFC 5321 路径上限）：旧正则无上限，但注册路由的 zod
 * 已先行限制 200，生产路径无可见变化；仓储直调的超长输入改为拒绝。
 */
const EMAIL_WHITESPACE: ReadonlySet<string> = new Set([
  "\t", "\n", "\v", "\f", "\r", " ", "\u00a0", "\u1680",
  "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006",
  "\u2007", "\u2008", "\u2009", "\u200a", "\u2028", "\u2029", "\u202f",
  "\u205f", "\u3000", "\ufeff",
]);

export function isValidEmailShape(email: string): boolean {
  if (typeof email !== "string" || email.length < 5 || email.length > 254) return false;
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
  if (email.length - domainStart < 3) return false;
  const dot = email.indexOf(".", domainStart + 1);
  return dot !== -1 && dot < email.length - 1;
}

/** 系统保留用户名（禁止普通注册或修改资料占用） */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  "admin",
  "administrator",
  "root",
  "system",
  "navhub",
  "operator",
  "support",
  "security",
  "master",
]);

/** 系统保留邮箱后缀域名（禁止外部注册冒用） */
export const RESERVED_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "navhub.local",
  "localhost",
  "internal",
]);

/** 按邮箱查用户（邮箱非唯一索引，这里做应用层查重；大小写不敏感，
 * 与注册/资料路径的 lowercase 归一同口径，fullscan-1211 F1） */
export async function findUserByEmail(repo: Repository, email: string): Promise<UserRecord | null> {
  const row = (
    await repo.raw(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE lower(email) = ? LIMIT 1`, [email.trim().toLowerCase()])
  )[0];
  return row ? rowToUser(row) : null;
}

/** 按用户 id 查邮箱（通知 email 投递用）；无邮箱返回 null */
export async function findUserEmailById(repo: Repository, userId: string): Promise<string | null> {
  const row = (
    await repo.raw("SELECT email FROM users WHERE id = ? LIMIT 1", [userId])
  )[0];
  return row?.email == null ? null : String(row.email);
}

/**
 * 按「邮箱或用户名」查用户（登录入口）。
 * 顺序：邮箱优先（注册以邮箱为主键心智），再用户名。
 */
export async function findUserByIdentifier(
  repo: Repository,
  identifier: string,
): Promise<UserRecord | null> {
  const id = identifier.trim();
  if (!id) return null;
  const byEmail = (await repo.raw(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE email = ? LIMIT 1`, [id]))[0];
  if (byEmail) return rowToUser(byEmail);
  const byName = (await repo.raw(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE username = ? LIMIT 1`, [id]))[0];
  return byName ? rowToUser(byName) : null;
}

/**
 * 列出 users.id 及其全部已知会话身份别名。
 *
 * 包含 credentials:<裸 UUID>，并沿 identity_aliases 正向/反向跟随最多 5 跳
 * （与 resolveIdentity 同口径，防环）。legacy OAuth 认领会写入 raw UUID ->
 * github:<providerId>，因此重置可同时覆盖旧凭据身份与真实 OAuth 身份。
 */
export async function listUserIdentityAliases(repo: Repository, userId: string): Promise<string[]> {
  const aliases = new Set<string>([userId]);
// 把一个值及其 credentials: 形态都记进别名集合
  const addAlias = (value: string) => {
    if (!value) return;
    aliases.add(value);
    if (!value.includes(":")) aliases.add("credentials:" + value);
    if (value.startsWith("credentials:")) aliases.add(value.slice("credentials:".length));
  };
  addAlias(userId);
  for (let depth = 0; depth < 5; depth++) {
    const before = aliases.size;
    for (const alias of [...aliases]) {
      const rows = await repo.raw(
        "SELECT alias, canonical FROM identity_aliases WHERE alias = ? OR canonical = ?",
        [alias, alias],
      );
      for (const row of rows) {
        addAlias(String(row.alias));
        addAlias(String(row.canonical));
      }
    }
    if (aliases.size === before) break;
  }
  return [...aliases];
}

/**
 * ADR-0012 P2 段二 · 读**单数 `user` 表**的 additive 仓储函数（架构师双签口径）。
 *
 * 与 findUserByIdentity 的区别（刻意并存，不替换）：
 *   - findUserByIdentity 读复数 `users`，服务现役 next-auth JWT 栈，行为一字不动；
 *   - 本函数读单数 `user`（better-auth 核心表），供段二原子切换时接线——届时单数
 *     user 成为唯一活真源、复数 users 转只读遗留，**禁止双写**。
 *
 * 本轮只交付实现，不接任何调用方；接线属段二范围。
 * 身份兼容：先直查 id，未命中再走 identity_aliases（与现役函数同款别名链）。
 * 返回形状贴合单数表（无 username/role/source 这些复数表专属列）。
 */
export interface BetterAuthUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  /** 语义=复数 users 既有数据随搬迁携带，不是新语义 */
  passwordVersion: number;
}

// 按身份别名在 Better Auth 用户表里找用户；找不到返回 null
export async function findBetterAuthUserByIdentity(repo: Repository, identity: string): Promise<BetterAuthUser | null> {
  const aliases = await listUserIdentityAliases(repo, identity);
  for (const alias of aliases) {
    const rows = await repo.raw(
      "SELECT id, name, email, email_verified, image, password_version FROM user WHERE id = ? LIMIT 1",
      [alias],
    );
    const row = rows[0];
    if (row) {
      return {
        id: String(row.id),
        name: String(row.name ?? ""),
        email: String(row.email ?? ""),
        emailVerified: row.email_verified === 1 || row.email_verified === true,
        image: row.image == null ? null : String(row.image),
        passwordVersion: Number(row.password_version ?? 0),
      };
    }
  }
  return null;
}

/** 按会话身份查用户：兼容 raw UUID、credentials:<uuid> 与 legacy OAuth 别名。 */
export async function findUserByIdentity(repo: Repository, identity: string): Promise<UserRecord | null> {
  for (const alias of await listUserIdentityAliases(repo, identity)) {
    const row = (await repo.raw(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ? LIMIT 1`, [alias]))[0];
    if (row) return rowToUser(row);
  }
  return null;
}

export type CreateUserResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: "username_taken" | "email_taken" | "invalid_username" | "invalid_email" | "invalid_password" };

/**
 * 创建带密码的用户（注册）。
 *
 * 用户名冲突与邮箱冲突都返回可读原因，前端据此提示；密码在写入前用 scrypt 哈希，
 * 明文绝不落库。email_verified 默认 0——注册后必须走邮箱验证才能获得完整权限。
 */
export async function createUserWithPassword(
  repo: Repository,
  usernameInput: string,
  emailInput: string,
  password: string,
): Promise<CreateUserResult> {
  // 入参分离（PR #574 CodeQL 第三轮）：username/email/password 是三个
  // 独立字符串参数，不再装进同一个 input 对象。对象入参时 CodeQL 按
  // 对象内容追踪污点——password 污染整个 input，input.username/email
  // 随之带污点，返回值整体污染后经调用方 result.user.id 流进
  // emitNotification 的 identity（HMAC sink）报「密码被不安全哈希」。
  // 分离参数后 password 只流向 validatePassword/hashPassword，
  // username/email/id 与它无数据流关系，污点在签名处即切断。
  const username = usernameInput.trim();
  const email = emailInput.trim().toLowerCase();
  const pwError = validatePassword(password);
  if (pwError) return { ok: false, reason: "invalid_password" };
  if (username.length < 1 || username.length > 40) return { ok: false, reason: "invalid_username" };
  if (!isValidEmailShape(email)) return { ok: false, reason: "invalid_email" };

  // 1. 保留用户名与保留邮箱阻断
  if (RESERVED_USERNAMES.has(username.toLowerCase())) {
    return { ok: false, reason: "username_taken" };
  }
  const emailDomain = email.split("@")[1]?.toLowerCase();
  if (emailDomain && RESERVED_EMAIL_DOMAINS.has(emailDomain)) {
    return { ok: false, reason: "invalid_email" };
  }

  const nameTaken = (
    await repo.raw("SELECT id FROM users WHERE username = ? LIMIT 1", [username])
  )[0];
  if (nameTaken) return { ok: false, reason: "username_taken" };
  const emailTaken = (
    await repo.raw("SELECT id FROM users WHERE email = ? LIMIT 1", [email])
  )[0];
  if (emailTaken) return { ok: false, reason: "email_taken" };
  // DS1204-A7：登录已切 better-auth（读单数 user/account 表），注册若只写旧
  // users 表，新用户永远登不进来。better-auth 侧同邮箱已存在（经 sign-up/email
  // 直注册）时同样按 email_taken 处置，避免双写出两套凭据。
  const baUserTable = repo.db.dialect === "pg" ? '"user"' : "user";
  let baTablesReady = true;
  try {
    const baEmailTaken = (
      await repo.raw(`SELECT id FROM ${baUserTable} WHERE email = ? LIMIT 1`, [email])
    )[0];
    if (baEmailTaken) return { ok: false, reason: "email_taken" };
  } catch (err) {
    // better-auth 四表未建（20261203 迁移前的老库）：跳过同步，迁移补建后由
    // 20261205 补搬迁移兜底；其余错误不吞。
    const msg = err instanceof Error ? err.message : String(err);
    if (!/no such table|does not exist/i.test(msg)) throw err;
    baTablesReady = false;
  }

  const id = randomUUID();
  const passwordHash = await hashPassword(password);
  const now = Date.now();
  try {
    // users 写入 + better-auth 投影同步必须同生共死（R45）：任一步失败整笔回滚，
    // 不留「注册成功却登录查无此人」的半成品。四表未建的老库跳过同步
    // （baTablesReady 探针已判定），迁移补建后由 20261205 补搬迁移兜底。
    await repo.withTransaction(async () => {
      await repo.run(
        "INSERT INTO users (id, username, password_hash, role, email, avatar, source, email_verified, password_version, created_at) " +
          "VALUES (?,?,?,?,?,?,?,?,?,?)",
        [id, username, passwordHash, "user", email, null, "local", 0, 0, now],
      );
      if (baTablesReady) await syncBetterAuthUser(repo, id);
    });
  } catch (err) {
    // 并发注册撞唯一约束：转成可读原因，不把底层 SQL 错误透给前端
    const msg = err instanceof Error ? err.message : String(err);
    if (/users_username_idx|UNIQUE/i.test(msg)) return { ok: false, reason: "username_taken" };
    throw err;
  }
  // 污点切断点（PR #574 CodeQL 第二轮）：不读回刚插入的行。事务成功即
  // 证明行已按下面这些本地值落库（失败已在上方 catch 转可读原因或抛出），
  // 返回值逐字段由本地变量构造——id 是 randomUUID()、username/email 是
  // 校验后的公开输入、其余是插入时写死的字面量（passwordVersion=0 与
  // 插入语句显式写入的 password_version 一致，不依赖列默认值）。返回值不经
  // 任何含 password_hash 的行对象，密码污点无从流入调用方再进
  // emitNotification 的 identity。上一轮的「显式列读回」仍经行对象
  // 扩散（CodeQL 按行对象整体追踪污点），故本轮改为零读回。
  return {
    ok: true,
    user: {
      id,
      username,
      role: "user",
      email,
      avatar: null,
      source: "local",
      emailVerified: false,
      passwordVersion: 0,
    },
  };
}

/**
 * 校验口令登录。
 *
 * 返回 null 表示「用户不存在或密码错误」——**不区分两者**，避免账号枚举
 * （攻击者可用「该邮箱是否注册」来缩小撞库范围）。
 */
/**
 * E2E/dev 播种专用特权建号（admin-seed.ts 的唯一调用方，env 门控在调用方）。
 *
 * 与 createUserWithPassword 的区别（有意为之，勿合并）：
 *  - 不做保留用户名/保留邮箱域校验：播种账号正是保留身份 admin@navhub.local，
 *    公开注册路径必须继续拒绝它（R01），特权路径只在运维显式开启播种时可达；
 *  - email_verified 直接置 1：播种账号没有真实邮箱可收验证信，
 *    requireEmailVerification 下未验证账号 sign-in 恒 403；
 *  - users 写入与 better-auth 投影同步同事务（R45），口令走 hashPassword
 *    现代格式，verify 桥可直接验。
 * 邮箱已存在时抛错（调用方先查重跳过；此处撞唯一约束同样 fail loud）。
 */
export async function seedPrivilegedUser(
  repo: Repository,
  usernameInput: string,
  emailInput: string,
  password: string,
): Promise<{ id: string }> {
  // 入参分离与 createUserWithPassword 同口径（PR #574 CodeQL 第三轮）：
  // 同型对象入参会让 password 污点污染返回的 id，一并切断。
  const username = usernameInput.trim();
  const email = emailInput.trim().toLowerCase();
  const id = randomUUID();
  const passwordHash = await hashPassword(password);
  const now = Date.now();
  await repo.withTransaction(async () => {
    await repo.run(
      "INSERT INTO users (id, username, password_hash, role, email, avatar, source, email_verified, created_at) " +
        "VALUES (?,?,?,?,?,?,?,?,?)",
      [id, username, passwordHash, "admin", email, null, "e2e-seed", 1, now],
    );
    await syncBetterAuthUser(repo, id);
  });
  return { id };
}

export async function verifyUserPassword(
  repo: Repository,
  identifier: string,
  password: string,
): Promise<UserRecord | null> {
  const user = await findUserByIdentifier(repo, identifier);
  if (!user) {
    // 用户不存在时仍做一次哈希校验，抹平响应时间差异（防时序侧信道）
    await verifyPassword(password, "scrypt$16384$8$1$AAAA$AAAA");
    return null;
  }
  // 口令哈希与版本必须来自同一行快照。返回后若发生重置，version 仍是旧值；
  // NextAuth 的 jwt/session 与 sessions/check 会拒绝该过期版本建立会话。
  const row = (
    await repo.raw("SELECT password_hash, password_version FROM users WHERE id = ? LIMIT 1", [user.id])
  )[0];
  const hash = row?.password_hash;
  if (!hash) return null;
  const ok = await verifyPassword(password, String(hash));
  if (!ok) return null;
  // 逐字段构造（不用整对象展开）：哈希只进 verifyPassword 的入参，
  // 返回值只带公开字段与同行快照的 passwordVersion。
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    email: user.email,
    avatar: user.avatar,
    source: user.source,
    emailVerified: user.emailVerified,
    passwordVersion: Number(row.password_version ?? 0),
  };
}

/** 更新密码（找回密码流程用）：先哈希再写，明文不落库。
 *
 * R02：同一事务内同步投影到 better-auth（`user.password_version` 与
 * `account.password` 一并更新），否则重置只改了 `users` 表、登录读的
 * `account.password` 仍是旧哈希——旧口令继续可用、新口令无法登录。
 * 返回 false = 用户不存在或密码不符合要求（调用方按原有 400 契约处理）。
 */
export async function updateUserPassword(
  repo: Repository,
  userId: string,
  newPassword: string,
): Promise<boolean> {
  const pwError = validatePassword(newPassword);
  if (pwError) return false;
  const passwordHash = await hashPassword(newPassword);
  const baTablesReady = await betterAuthTablesReady(repo);
  return repo.withTransaction(async () => {
    const changes = await repo.runCount(
      "UPDATE users SET password_hash = ?, password_version = password_version + 1 WHERE id = ?",
      [passwordHash, userId],
    );
    if (changes === 0) return false;
    // DS1204-A7：better-auth 登录校验 account.password，只改旧表会让旧密码
    // 继续有效、新密码登不进来。同步投影与 users 更新同事务（R02）；
    // 四表未建的老库跳过（同注册双写口径）。
    if (baTablesReady) await syncBetterAuthUser(repo, userId);
    return true;
  });
}

/**
 * 登录态改密（fullscan-1211 C2-F9）：验当前密码后走 updateUserPassword
 * 同一事务口径（users 更新 + password_version 递增 + better-auth 投影同步）。
 *
 * 为什么不走 better-auth 原生 change-password：原生端点只改
 * account.password、不写 users.password_hash、不 bump password_version，
 * 后续任一 syncBetterAuthUser（验邮/重置触发）会把旧哈希写回 account，
 * 新密码静默回退为旧密码，且其它会话不被吊销。原生端点已在
 * routes/auth-better.ts 拦截停用。
 */
export async function changeUserPassword(
  repo: Repository,
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: true } | { ok: false; reason: "wrong_current" | "weak_password" | "not_found" }> {
  const row = (await repo.raw("SELECT password_hash FROM users WHERE id = ? LIMIT 1", [userId]))[0];
  if (!row || !row.password_hash) return { ok: false, reason: "not_found" };
  const ok = await verifyPassword(currentPassword, String(row.password_hash));
  if (!ok) return { ok: false, reason: "wrong_current" };
  if (validatePassword(newPassword)) return { ok: false, reason: "weak_password" };
  const updated = await updateUserPassword(repo, userId, newPassword);
  return updated ? { ok: true } : { ok: false, reason: "not_found" };
}

/** 标记邮箱已验证（邮箱验证流程消费令牌后调用）。
 *
 * R46：`requireEmailVerification` 读的是单数 `user.email_verified`，只改
 * `users` 表会让已验证用户永远登录 403——同一事务内同步投影。
 */
export async function setUserEmailVerified(repo: Repository, userId: string): Promise<boolean> {
  const baTablesReady = await betterAuthTablesReady(repo);
  return repo.withTransaction(async () => {
    const changes = await repo.runCount(
      "UPDATE users SET email_verified = 1 WHERE id = ?",
      [userId],
    );
    if (changes === 0) return false;
    // DS1204-A7：会话里的 emailVerified 来自 better-auth user 表，同步投影
    // 与 users 更新同事务（R46）；四表未建的老库跳过。
    if (baTablesReady) await syncBetterAuthUser(repo, userId);
    return true;
  });
}
