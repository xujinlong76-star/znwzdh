import type { Repository } from "../repository.ts";
import { randomUUID } from "node:crypto";
import type {
  ApiTokenRecord,
} from "./records.ts";
import {
  normalizeTokenScopes,
  rowToApiToken,
} from "./dialect.ts";

/** last_used_at 的写入节流窗口：同 id 在这个间隔内只写一次 */

export const TOKEN_TOUCH_THROTTLE_MS = 60_000;



/** 新建 API token：scope 归一化（小写 + 去重 + 丢非法值）；只存哈希，返回记录不含哈希。 */
export async function createApiToken(repo: Repository, input: {
    name: string;
    tokenHash: string;
    scopes?: string;
    expiresAt?: number | null;
    /** 明文前缀（不含可还原部分），供列表页区分凭据 */
    tokenPrefix?: string | null;
    /** 归属用户身份（T20）：非空 = 用户自建个人令牌（用户域以它为身份） */
    ownerIdentity?: string | null;
  }): Promise<ApiTokenRecord> {
  const id = randomUUID();
  const now = Date.now();
  // 归一化：小写 + 去重 + 丢弃非法值。即使调用方绕过路由层直接传大写/非法 scope，
  // 落库也始终是干净的 "read,write,admin" 集合。
  const scopes = normalizeTokenScopes(input.scopes);
  await repo.run(
    "INSERT INTO api_tokens (id, name, token_hash, scopes, expires_at, created_at, token_prefix, owner_identity) VALUES (?,?,?,?,?,?,?,?)",
    [id, input.name, input.tokenHash, scopes, input.expiresAt ?? null, now, input.tokenPrefix ?? null, input.ownerIdentity ?? null],
  );
  return {
    id,
    name: input.name,
    scopes: scopes.split(","),
    ownerIdentity: input.ownerIdentity ?? null,
    expiresAt: input.expiresAt ?? null,
    lastUsedAt: null,
    createdAt: now,
    revokedAt: null,
    rotatedAt: null,
    tokenPrefix: input.tokenPrefix ?? null,
  };
}

/** 用户自建令牌列表（T20）：只返回自己的、未吊销的 */
export async function listApiTokensByOwner(repo: Repository, ownerIdentity: string): Promise<ApiTokenRecord[]> {
  const rows = await repo.raw(
    "SELECT * FROM api_tokens WHERE owner_identity = ? AND revoked_at IS NULL ORDER BY created_at DESC",
    [ownerIdentity],
  );
  return rows.map(rowToApiToken);
}

/** 用户吊销自己的令牌：ownership 校验在 SQL 条件里，跨用户 id 无效返回 false */
export async function revokeApiTokenByOwner(repo: Repository, ownerIdentity: string, id: string): Promise<boolean> {
  const changes = await repo.runCount(
    "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND owner_identity = ? AND revoked_at IS NULL",
    [Date.now(), id, ownerIdentity],
  );
  return changes > 0;
}

// 更新 token 名称 / scope / 过期时间；不存在返回 null
export async function updateApiToken(repo: Repository, id: string, patch: { name?: string; scopes?: string; expiresAt?: number | null }): Promise<ApiTokenRecord | null> {
  const existing = (await repo.raw("SELECT * FROM api_tokens WHERE id = ? LIMIT 1", [id]))[0];
  if (!existing) return null;
  const name = patch.name ?? String(existing.name);
  const scopes = patch.scopes !== undefined ? normalizeTokenScopes(patch.scopes) : String(existing.scopes ?? "read");
  const expiresAt = patch.expiresAt !== undefined ? patch.expiresAt : (existing.expires_at == null ? null : Number(existing.expires_at));
  await repo.run("UPDATE api_tokens SET name = ?, scopes = ?, expires_at = ? WHERE id = ?", [name, scopes, expiresAt, id]);
  const row = (await repo.raw("SELECT * FROM api_tokens WHERE id = ? LIMIT 1", [id]))[0]!;
  return rowToApiToken(row);
}

// 轮换 token：换新哈希、清 last_used_at、记 rotated_at；不存在返回 null
export async function rotateApiToken(repo: Repository, id: string,
    tokenHash: string,
    expiresAt?: number | null,
    tokenPrefix?: string | null): Promise<ApiTokenRecord | null> {
  const existing = (await repo.raw("SELECT * FROM api_tokens WHERE id = ? LIMIT 1", [id]))[0];
  if (!existing) return null;
  const finalExpiresAt = expiresAt !== undefined ? expiresAt : (existing.expires_at == null ? null : Number(existing.expires_at));
  const finalPrefix = tokenPrefix !== undefined ? tokenPrefix : (existing.token_prefix == null ? null : String(existing.token_prefix));
  const now = Date.now();
  await repo.run(
    "UPDATE api_tokens SET token_hash = ?, expires_at = ?, token_prefix = ?, last_used_at = NULL, rotated_at = ? WHERE id = ?",
    [tokenHash, finalExpiresAt, finalPrefix, now, id],
  );
  const row = (await repo.raw("SELECT * FROM api_tokens WHERE id = ? LIMIT 1", [id]))[0]!;
  return rowToApiToken(row);
}

// 吊销 token（幂等，已吊销直接返回原记录）；不存在返回 null
export async function revokeApiToken(repo: Repository, id: string): Promise<ApiTokenRecord | null> {
  const existing = (await repo.raw("SELECT * FROM api_tokens WHERE id = ? LIMIT 1", [id]))[0];
  if (!existing) return null;
  const now = Date.now();
  const already = existing.revoked_at != null;
  if (!already) {
    await repo.run("UPDATE api_tokens SET revoked_at = ? WHERE id = ?", [now, id]);
  }
  const row = (await repo.raw("SELECT * FROM api_tokens WHERE id = ? LIMIT 1", [id]))[0]!;
  return rowToApiToken(row);
}

// 按哈希找可用 token：已吊销或已过期返回 null
export async function findApiTokenByHash(repo: Repository, tokenHash: string): Promise<ApiTokenRecord | null> {
  const row = (await repo.raw("SELECT * FROM api_tokens WHERE token_hash = ? LIMIT 1", [tokenHash]))[0];
  if (!row) return null;
  if (row.revoked_at != null) return null;
  if (row.expires_at != null && Number(row.expires_at) < Date.now()) return null;
  return rowToApiToken(row);
}

// 刷新 last_used_at：同一 id 60 秒内只写一次，先记后写防失败风暴
export async function touchApiToken(repo: Repository, id: string): Promise<void> {
  const now = Date.now();
  const last = repo.tokenTouchAt.get(id) ?? 0;
  if (now - last < TOKEN_TOUCH_THROTTLE_MS) return;
  // 先记后写：即使写失败也不会在下一毫秒重试，避免失败风暴
  repo.tokenTouchAt.set(id, now);
  await repo.run("UPDATE api_tokens SET last_used_at = ? WHERE id = ?", [now, id]);
}

// 列出全部 API token（创建时间倒序）
export async function listApiTokens(repo: Repository): Promise<ApiTokenRecord[]> {
  const rows = await repo.raw("SELECT * FROM api_tokens ORDER BY created_at DESC", []);
  return rows.map(rowToApiToken);
}

// 物理删除 token；不存在返回 false
export async function deleteApiToken(repo: Repository, id: string): Promise<boolean> {
  const existed = (await repo.raw("SELECT id FROM api_tokens WHERE id = ? LIMIT 1", [id]))[0];
  await repo.run("DELETE FROM api_tokens WHERE id = ?", [id]);
  return Boolean(existed);
}
