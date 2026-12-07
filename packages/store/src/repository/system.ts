import type { Repository } from "../repository.ts";

export async function getSystemState<T = unknown>(repo: Repository, key: string): Promise<T | null> {
  const rows = await repo.raw("SELECT value FROM system_states WHERE key = ? LIMIT 1", [key]);
  const val = rows[0]?.value;
  if (val === undefined || val === null) return null;
  try {
    return JSON.parse(String(val)) as T;
  } catch {
    return val as T;
  }
}

// 写一条系统状态（字符串原样存，其他值存 JSON；分方言 UPSERT）
export async function setSystemState(repo: Repository, key: string, value: unknown): Promise<void> {
  const now = Date.now();
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  if (repo.db.dialect === "pg") {
    await repo.run(
      "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at",
      [key, serialized, now],
    );
  } else {
    await repo.run(
      "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      [key, serialized, now],
    );
  }
}

/** 删除一条系统状态（用于「恢复默认」：清除 DB 覆盖后回退环境变量）。 */
export async function deleteSystemState(repo: Repository, key: string): Promise<void> {
  await repo.run("DELETE FROM system_states WHERE key = ?", [key]);
}

/**
 * system_states 总行数（§6.3 指标：防静默膨胀的哨兵）。
 * 这张表混装持久配置与带日期的窗口键，后者若写入方漏了清扫会线性增长——
 * 行数本身就是最便宜的告警信号。
 */
export async function countSystemStates(repo: Repository): Promise<number> {
  const rows = await repo.raw("SELECT COUNT(*) AS n FROM system_states");
  return Number(rows[0]?.n ?? 0);
}

/**
 * 旧 scrypt 哈希未迁移的凭据账号数（§6.3 指标，ADR-0012）。
 * 判定口径与 verify 桥一致：account.password 以旧格式前缀 `scrypt$` 开头
 * 即尚未在登录时被透明升级为 better-auth 格式；该数归零即迁移收官，
 * 90 天窗口内持续 >0 意味着有长期未登录账号将在窗口关闭后被锁在门外。
 */
export async function countLegacyHashAccounts(repo: Repository): Promise<number> {
  const rows = await repo.raw(
    "SELECT COUNT(*) AS n FROM account WHERE password LIKE 'scrypt$%'",
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * 原子占坑：多实例共享的「窗口内只做一次」原语。
 *
 * 仅当 key 不存在、或已存在的记录 `updated_at` 早于 `now - windowMs` 时，
 * 才把它写成 value 并返回 true；并发调用中最多只有一个返回 true。
 * 为什么必须是单条 UPSERT 而不是「先读后写」：两个副本同时读到「没有记录」
 * 再各自写入，就会各发一条告警——去重反而变成了双发。
 */
export async function claimSystemState(
  repo: Repository,
  key: string,
  value: unknown,
  windowMs: number,
  now = Date.now(),
): Promise<boolean> {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  const threshold = now - Math.max(0, windowMs);
  const sql =
    repo.db.dialect === "pg"
      ? "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at WHERE system_states.updated_at < ?"
      : "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE system_states.updated_at < ?";
  const changes = await repo.runCount(sql, [key, serialized, now, threshold]);
  return changes > 0;
}

/**
 * 写入带显式过期时间戳的系统状态（供 DbKvCacheStore 临时态键使用）：
 * `updated_at` 存 `expiresAt`，便于按范围索引直接清扫过期行，无需 SQL 内解析 JSON。
 */
export async function setSystemStateWithExpiry(
  repo: Repository,
  key: string,
  value: unknown,
  expiresAt: number,
): Promise<void> {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  const sql =
    repo.db.dialect === "pg"
      ? "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at"
      : "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at";
  await repo.run(sql, [key, serialized, expiresAt]);
}

/**
 * 单语句原子 setIfAbsent（零咨询锁、零多往返事务）：
 * 仅当 key 不存在或 `updated_at <= now`（已过期）时占坑并返回 true。
 */
export async function claimSystemStateUntil(
  repo: Repository,
  key: string,
  value: unknown,
  expiresAt: number,
  now = Date.now(),
): Promise<boolean> {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  const sql =
    repo.db.dialect === "pg"
      ? "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at WHERE system_states.updated_at <= ?"
      : "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE system_states.updated_at <= ?";
  const changes = await repo.runCount(sql, [key, serialized, expiresAt, now]);
  return changes > 0;
}

/**
 * 单语句原子固定窗口计数（PG / SQLite 双模同构，零咨询锁）：
 * - 未存在或已过期（updated_at <= now）或历史非数字值：重置为 '1' 并写入新 expiresAt；
 * - 有效期内且计数 <= max：原子 +1（封顶 max + 1 防溢出）；
 * - 返回 count <= max 表示放行，否则拒绝并返回封顶计数 max。
 */
export async function incrementSystemStateWindow(
  repo: Repository,
  key: string,
  max: number,
  expiresAt: number,
  now = Date.now(),
): Promise<{ allowed: boolean; count: number }> {
  const limit = Math.max(0, Math.floor(max));
  if (limit === 0) return { allowed: false, count: 0 };
  const isPg = repo.db.dialect === "pg";
  const sql = isPg
    ? `INSERT INTO system_states (key, value, updated_at) VALUES (?, '1', ?)
       ON CONFLICT (key) DO UPDATE SET
         value = CASE
           WHEN system_states.updated_at <= ? OR system_states.value !~ '^[0-9]+$' THEN '1'
           WHEN (system_states.value)::integer <= ? THEN ((system_states.value)::integer + 1)::text
           ELSE system_states.value
         END,
         updated_at = CASE
           WHEN system_states.updated_at <= ? OR system_states.value !~ '^[0-9]+$' THEN ?
           ELSE system_states.updated_at
         END
       RETURNING value`
    : `INSERT INTO system_states (key, value, updated_at) VALUES (?, '1', ?)
       ON CONFLICT(key) DO UPDATE SET
         value = CASE
           WHEN system_states.updated_at <= ? OR system_states.value GLOB '*[^0-9]*' OR system_states.value = '' THEN '1'
           WHEN CAST(system_states.value AS INTEGER) <= ? THEN CAST(CAST(system_states.value AS INTEGER) + 1 AS TEXT)
           ELSE system_states.value
         END,
         updated_at = CASE
           WHEN system_states.updated_at <= ? OR system_states.value GLOB '*[^0-9]*' OR system_states.value = '' THEN ?
           ELSE system_states.updated_at
         END
       RETURNING value`;
  const rows = await repo.raw(sql, [key, expiresAt, now, limit, now, expiresAt]);
  const rawCount = Number(rows[0]?.value ?? 0);
  if (!Number.isFinite(rawCount) || rawCount <= 0) return { allowed: true, count: 1 };
  return {
    allowed: rawCount <= limit,
    count: Math.min(rawCount, limit),
  };
}

/** 统计指定前缀下已过期的临时状态行数（供 data_retention dry-run 预览） */
export async function countExpiredSystemStates(
  repo: Repository,
  prefix: string,
  now = Date.now(),
): Promise<number> {
  const rows = await repo.raw(
    "SELECT COUNT(*) AS n FROM system_states WHERE key LIKE ? AND updated_at <= ?",
    [`${prefix}%`, now],
  );
  return Number(rows[0]?.n ?? 0);
}

/** 分批清扫指定前缀下已过期的临时状态行，防 system_states 随限流桶无限膨胀 */
export async function pruneExpiredSystemStates(
  repo: Repository,
  prefix: string,
  now = Date.now(),
  limit = 5000,
): Promise<number> {
  const cap = Math.max(1, Math.min(50_000, Math.floor(limit)));
  const sql =
    repo.db.dialect === "pg"
      ? "DELETE FROM system_states WHERE key IN (SELECT key FROM system_states WHERE key LIKE ? AND updated_at <= ? LIMIT ?)"
      : "DELETE FROM system_states WHERE key IN (SELECT key FROM system_states WHERE key LIKE ? AND updated_at <= ? LIMIT ?)";
  return repo.runCount(sql, [`${prefix}%`, now, cap]);
}
