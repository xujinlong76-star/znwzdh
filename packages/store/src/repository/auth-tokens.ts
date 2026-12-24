/**
 * 认证令牌仓储：邮箱验证 + 密码重置。
 *
 * 核心安全不变量：
 *  - **只存 sha256**：库里的 token_hash 无法反推明文链接；
 *  - **一次性消费**：`consumeAuthToken` 用单条 UPDATE 的条件更新实现原子消费，
 *    避免「先查后改」之间的重放窗口（并发请求同时读到未消费行）；
 *  - **带过期**：过期令牌永不可用，防止链接长期有效被钓鱼；
 *  - **purpose 隔离**：邮箱验证令牌不能当密码重置用（同一张表但 CHECK 约束 + 查询条件双重隔离）。
 */
import { randomUUID } from "node:crypto";
import type { Repository } from "../repository.ts";

export type AuthTokenPurpose = "email_verification" | "password_reset";

export interface CreateAuthTokenInput {
  userId: string;
  purpose: AuthTokenPurpose;
  /** 明文令牌的 sha256（hex） */
  tokenHash: string;
  /** 过期时刻（毫秒） */
  expiresAt: number;
}

/** 生成一条未消费的认证令牌行，返回其 id */
export async function createAuthToken(
  repo: Repository,
  input: CreateAuthTokenInput,
): Promise<string> {
  const id = randomUUID();
  await repo.run(
    "INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, consumed_at, created_at) " +
      "VALUES (?,?,?,?,?,NULL,?)",
    [id, input.userId, input.purpose, input.tokenHash, input.expiresAt, Date.now()],
  );
  return id;
}

/**
 * 原子消费一条令牌。
 *
 * 成功返回 true 并把 consumed_at 置为当前时间；失败（不存在/已用/过期/用途不符/
 * 用户不符）返回 false 且不改任何行。**必须单条 UPDATE**——若拆成 SELECT+UPDATE，
 * 两个并发请求可能都读到「未消费」，从而用同一链接各重置一次密码。
 */
export async function consumeAuthToken(
  repo: Repository,
  input: { userId: string; purpose: AuthTokenPurpose; tokenHash: string; now?: number },
): Promise<boolean> {
  const now = input.now ?? Date.now();
  const changes = await repo.runCount(
    "UPDATE auth_tokens SET consumed_at = ? " +
      "WHERE token_hash = ? AND user_id = ? AND purpose = ? " +
      "AND consumed_at IS NULL AND expires_at > ?",
    [now, input.tokenHash, input.userId, input.purpose, now],
  );
  return changes > 0;
}

/**
 * 最近一条未消费且未过期令牌的创建时间（毫秒），无则 null。
 * 「重新发送」冷却判断用：冷却期内不重复发（防轰炸），冷却后轮换重发——
 * 旧口径「有活跃令牌就不发」会让验证邮件丢失的用户 24 小时收不到新邮件。
 */
export async function latestActiveAuthTokenCreatedAt(
  repo: Repository,
  userId: string,
  purpose: AuthTokenPurpose,
  now?: number,
): Promise<number | null> {
  const t = now ?? Date.now();
  const row = (
    await repo.raw(
      "SELECT created_at FROM auth_tokens WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
      [userId, purpose, t],
    )
  )[0];
  if (!row) return null;
  const v = row.created_at as unknown;
  if (v instanceof Date) return v.getTime();
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 作废该用户某用途下全部未消费令牌（轮换重发时调用）：新链接发出后
 * 旧链接立即失效，不让多条有效链接并存扩大泄露面。返回作废条数。
 */
export async function invalidateAuthTokens(
  repo: Repository,
  userId: string,
  purpose: AuthTokenPurpose,
  now?: number,
): Promise<number> {
  const t = now ?? Date.now();
  return repo.runCount(
    "UPDATE auth_tokens SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL",
    [t, userId, purpose],
  );
}

/** 该用户某用途下是否已有未消费且未过期的令牌（用于「重新发送」的节流判断） */
export async function hasActiveAuthToken(
  repo: Repository,
  userId: string,
  purpose: AuthTokenPurpose,
  now?: number,
): Promise<boolean> {
  const t = now ?? Date.now();
  const row = (
    await repo.raw(
      "SELECT id FROM auth_tokens WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ? LIMIT 1",
      [userId, purpose, t],
    )
  )[0];
  return Boolean(row);
}

/**
 * 清理过期历史令牌：按 expires_at 判（before = now - 宽限期）。
 *
 * P1-4 线C1 修正口径：旧实现按 created_at 删，会把「创建久但未过期」的
 * 长效令牌误判为可删（且与本函数名义「过期清理」不符）；recon-p14 §6
 * 定版为 expires_at 口径——未过期行永不清，已过期行过宽限期后清，
 * 已消费行随过期一并清。调用方：data_retention side-effects（过期+7d）。
 */
export async function pruneAuthTokens(repo: Repository, before: number): Promise<number> {
  return repo.runCount("DELETE FROM auth_tokens WHERE expires_at < ?", [before]);
}

export interface RotateAuthTokenInput extends CreateAuthTokenInput {
  /** 冷却毫秒：最近一条活跃令牌在此窗内创建则不轮换、不发新邮件 */
  cooldownMs: number;
  now?: number;
}

/**
 * 原子轮换重发令牌（复扫 2026-12-12）：冷却检查 + 作废旧令牌 + 插入新令牌
 * 必须同一事务。此前路由层「hasActiveAuthToken 检查 → createAuthToken 插入」
 * 两步裸跑，并发双击/双请求会双双通过检查、双发邮件且两条链接都有效。
 *
 * 串行化：SQLite 靠 BEGIN IMMEDIATE 写锁；PG 普通 BEGIN 不串行化同用户
 * 并发写，另加 advisory xact lock 按 (userId, purpose) 串行（跨进程）。
 *
 * 返回 rotated=false 表示冷却期内：没有插入新令牌、旧链接保持有效，
 * 调用方不得发邮件（响应文案仍须与成功一致，防枚举）。
 */
export async function rotateAuthToken(
  repo: Repository,
  input: RotateAuthTokenInput,
): Promise<{ rotated: boolean }> {
  const now = input.now ?? Date.now();
  return repo.withTransaction(async () => {
    if (repo.db.dialect === "pg") {
      await repo.raw("SELECT pg_advisory_xact_lock(hashtext(?))", [
        "navhub:auth-token:" + input.userId + ":" + input.purpose,
      ]);
    }
    const latest = (
      await repo.raw(
        "SELECT created_at FROM auth_tokens WHERE user_id = ? AND purpose = ? " +
          "AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
        [input.userId, input.purpose, now],
      )
    )[0];
    if (latest && now - Number(latest.created_at) < input.cooldownMs) {
      return { rotated: false };
    }
    // 轮换：旧活跃令牌全部作废（旧链接失效），再插入新令牌
    await repo.run(
      "UPDATE auth_tokens SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL",
      [now, input.userId, input.purpose],
    );
    await repo.run(
      "INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, consumed_at, created_at) " +
        "VALUES (?,?,?,?,?,NULL,?)",
      [randomUUID(), input.userId, input.purpose, input.tokenHash, input.expiresAt, now],
    );
    return { rotated: true };
  });
}
