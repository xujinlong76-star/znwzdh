import { randomBytes } from "node:crypto";
import type { Repository } from "../repository.ts";
import { deleteSystemState, getSystemState, setSystemState } from "./system.ts";

/**
 * 远程插件订阅源（Taps）行级仓储（P14-C2）。
 *
 * 取代 `system_states['plugins:taps']` 整包 Blob：旧形态四个写路径全部
 * 「读整包数组→内存改→整包回写」，同步在长抓取后回写陈旧数组会静默覆盖
 * 并发的创建/删除（丢失更新）。行级表后：
 *  - 判重靠 `url_normalized` 唯一约束（旧内存判重同为小写比较，语义不变）；
 *  - 同步收尾只 UPDATE 自己那一行，永不触碰其他源；
 *  - 同步认领走 `sync_locked_until` 单条 CAS UPDATE，两个实例只有一个能跑。
 *
 * 存量迁移：`migratePluginTapsBlob` 把 Blob 逐行导入（按 id 幂等、URL 去重），
 * 核对无误后原 JSON 存 `plugins:taps:backup-<ts>` 键留底并删原 key。
 * 迁移在启动（main.ts）与首访（ensurePluginTapsMigrated）双入口触发，
 * 滚动发布期间旧实例写回的 Blob 也会被新实例接住。
 * 回滚：`rollbackPluginTapsToBlob` 从表重建 Blob 写回原 key，旧代码可直接读。
 */

/** 对外订阅源记录（字段形态与旧 Blob 条目一致，路由层直接序列化） */
export interface PluginTapRecord {
  id: string;
  name: string;
  url: string;
  description: string | null;
  enabled: boolean;
  pluginCount: number;
  lastSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PluginTapMigrationResult {
  /** 实际新插入的行数 */
  migrated: number;
  /** 跳过条数（无效条目 / URL 重复 / 已存在） */
  skipped: number;
  /** 留底备份键；未迁移时为 null */
  backupKey: string | null;
}

const LEGACY_BLOB_KEY = "plugins:taps";
const BACKUP_KEY_PREFIX = "plugins:taps:backup-";

/** URL 判重归一化：与旧内存判重（trim 后小写比较）同语义 */
export function normalizeTapUrl(url: string): string {
  return url.trim().toLowerCase();
}

function rowToTap(row: Record<string, unknown>): PluginTapRecord {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    url: String(row.url ?? ""),
    description: row.description == null ? null : String(row.description),
    enabled: row.enabled === true || Number(row.enabled ?? 1) !== 0,
    pluginCount: Number(row.plugin_count ?? 0),
    lastSyncedAt: row.last_synced_at == null ? null : Number(row.last_synced_at),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function enabledValue(repo: Repository, enabled: boolean): boolean | number {
  return repo.db.dialect === "pg" ? enabled : enabled ? 1 : 0;
}

/** 唯一约束冲突判定（sqlite / PG 错误文案不同，统一按特征匹配） */
function isUniqueViolation(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /unique|duplicate key/i.test(message);
}

/**
 * 存量迁移：把 system_states['plugins:taps'] Blob 逐行导入 plugin_taps。
 *
 * 幂等：重复执行（双实例并发 / 重启）靠主键与 url_normalized 冲突忽略收敛；
 * 只有全部有效条目都在表里有落点（自身 id 或同 URL 行）才删原 key——
 * 宁可留着 Blob 下次再迁，也不能删了还没迁完的数据。
 */
export async function migratePluginTapsBlob(repo: Repository): Promise<PluginTapMigrationResult> {
  const rawRows = await repo.raw("SELECT value FROM system_states WHERE key = ? LIMIT 1", [LEGACY_BLOB_KEY]);
  const rawValue = rawRows[0]?.value;
  if (rawValue === undefined || rawValue === null) {
    return { migrated: 0, skipped: 0, backupKey: null };
  }
  const blob = await getSystemState<unknown>(repo, LEGACY_BLOB_KEY);
  if (!Array.isArray(blob)) {
    // Blob 形态损坏：不删、不迁，留给运维看；新代码按空表运行
    return { migrated: 0, skipped: 0, backupKey: null };
  }

  const now = Date.now();
  const insertSql =
    repo.db.dialect === "pg"
      ? "INSERT INTO plugin_taps (id, name, url, url_normalized, description, enabled, plugin_count, last_synced_at, sync_locked_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?) ON CONFLICT DO NOTHING"
      : "INSERT OR IGNORE INTO plugin_taps (id, name, url, url_normalized, description, enabled, plugin_count, last_synced_at, sync_locked_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)";

  let migrated = 0;
  let skipped = 0;
  const accountedIds: string[] = [];
  const accountedUrls: string[] = [];
  for (const entry of blob) {
    const e = (entry ?? {}) as Record<string, unknown>;
    const id = typeof e.id === "string" ? e.id.trim() : "";
    const name = typeof e.name === "string" ? e.name.trim() : "";
    const url = typeof e.url === "string" ? e.url.trim() : "";
    if (!id || !name || !url) {
      skipped++;
      continue;
    }
    const normalized = normalizeTapUrl(url);
    const changes = await repo.runCount(insertSql, [
      id,
      name.slice(0, 50),
      url,
      normalized,
      typeof e.description === "string" && e.description.trim() ? e.description.trim().slice(0, 200) : null,
      enabledValue(repo, e.enabled !== false),
      Number.isFinite(Number(e.pluginCount)) ? Math.max(0, Math.floor(Number(e.pluginCount))) : 0,
      Number.isFinite(Number(e.lastSyncedAt)) && Number(e.lastSyncedAt) > 0 ? Math.floor(Number(e.lastSyncedAt)) : null,
      Number.isFinite(Number(e.createdAt)) && Number(e.createdAt) > 0 ? Math.floor(Number(e.createdAt)) : now,
      Number.isFinite(Number(e.updatedAt)) && Number(e.updatedAt) > 0 ? Math.floor(Number(e.updatedAt)) : now,
    ]);
    if (changes > 0) migrated++;
    else skipped++;
    accountedIds.push(id);
    accountedUrls.push(normalized);
  }

  // 核对：每个有效条目必须能在表里找到落点（自己的 id，或同 URL 的先行行）
  if (accountedIds.length > 0) {
    const placeholders = accountedIds.map(() => "?").join(", ");
    const byId = await repo.raw(`SELECT id FROM plugin_taps WHERE id IN (${placeholders})`, accountedIds);
    const foundIds = new Set(byId.map((r: Record<string, unknown>) => String(r.id)));
    const missing = accountedIds.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      const urlPlaceholders = accountedUrls.map(() => "?").join(", ");
      const byUrl = await repo.raw(
        `SELECT url_normalized FROM plugin_taps WHERE url_normalized IN (${urlPlaceholders})`,
        accountedUrls,
      );
      const foundUrls = new Set(byUrl.map((r: Record<string, unknown>) => String(r.url_normalized)));
      const unaccounted = missing.filter((id) => {
        const idx = accountedIds.indexOf(id);
        return !foundUrls.has(accountedUrls[idx]!);
      });
      if (unaccounted.length > 0) {
        // 有条目没落点：不删 Blob，下次启动/首访重试
        return { migrated, skipped, backupKey: null };
      }
    }
  }

  const backupKey = BACKUP_KEY_PREFIX + String(now);
  await setSystemState(repo, backupKey, String(rawValue));
  await deleteSystemState(repo, LEGACY_BLOB_KEY);
  return { migrated, skipped, backupKey };
}

/** 首访兜底：Blob key 还在就先迁移（滚动发布期间旧实例写回的 Blob 也接得住） */
export async function ensurePluginTapsMigrated(repo: Repository): Promise<void> {
  const rows = await repo.raw("SELECT 1 AS present FROM system_states WHERE key = ? LIMIT 1", [LEGACY_BLOB_KEY]);
  if (rows.length > 0) {
    await migratePluginTapsBlob(repo);
  }
}

/**
 * 回滚：从 plugin_taps 表重建旧 Blob 形态写回原 key。
 * 只写 key、不动表——切回旧代码后它读 Blob；再切回新代码时启动迁移会按 id 去重。
 */
export async function rollbackPluginTapsToBlob(repo: Repository): Promise<{ count: number }> {
  const rows = await repo.raw("SELECT * FROM plugin_taps ORDER BY created_at ASC, id ASC");
  const blob = rows.map((row: Record<string, unknown>) => {
    const tap = rowToTap(row);
    return {
      id: tap.id,
      name: tap.name,
      url: tap.url,
      ...(tap.description ? { description: tap.description } : {}),
      enabled: tap.enabled,
      pluginCount: tap.pluginCount,
      ...(tap.lastSyncedAt !== null ? { lastSyncedAt: tap.lastSyncedAt } : {}),
      createdAt: tap.createdAt,
      updatedAt: tap.updatedAt,
    };
  });
  await setSystemState(repo, LEGACY_BLOB_KEY, blob);
  return { count: blob.length };
}

/** 全部订阅源（按创建时间升序，与旧 Blob 数组顺序一致） */
export async function listPluginTaps(repo: Repository): Promise<PluginTapRecord[]> {
  await ensurePluginTapsMigrated(repo);
  const rows = await repo.raw("SELECT * FROM plugin_taps ORDER BY created_at ASC, id ASC");
  return rows.map((row: Record<string, unknown>) => rowToTap(row));
}

/** 仅启用的订阅源（tap_sync 每日任务遍历用） */
export async function listEnabledPluginTaps(repo: Repository): Promise<PluginTapRecord[]> {
  await ensurePluginTapsMigrated(repo);
  const rows = await repo.raw(
    repo.db.dialect === "pg"
      ? "SELECT * FROM plugin_taps WHERE enabled = TRUE ORDER BY created_at ASC, id ASC"
      : "SELECT * FROM plugin_taps WHERE enabled <> 0 ORDER BY created_at ASC, id ASC",
  );
  return rows.map((row: Record<string, unknown>) => rowToTap(row));
}

/** 按 id 取订阅源；不存在返回 null */
export async function getPluginTap(repo: Repository, id: string): Promise<PluginTapRecord | null> {
  await ensurePluginTapsMigrated(repo);
  const rows = await repo.raw("SELECT * FROM plugin_taps WHERE id = ? LIMIT 1", [id]);
  return rows[0] ? rowToTap(rows[0]) : null;
}

/**
 * 新增订阅源。URL 已存在（归一化后撞唯一约束）返回 null，路由层映射为冲突。
 * 判重只靠唯一约束这一条真理：先查后插在并发下仍有竞态窗口。
 */
export async function createPluginTap(
  repo: Repository,
  input: { name: string; url: string; description?: string | null },
): Promise<PluginTapRecord | null> {
  await ensurePluginTapsMigrated(repo);
  const now = Date.now();
  const id = `tap-${now.toString(36)}-${randomBytes(4).toString("hex")}`;
  try {
    await repo.run(
      "INSERT INTO plugin_taps (id, name, url, url_normalized, description, enabled, plugin_count, last_synced_at, sync_locked_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)",
      [id, input.name, input.url, normalizeTapUrl(input.url), input.description ?? null, enabledValue(repo, true), now, now],
    );
  } catch (err) {
    if (isUniqueViolation(err)) return null;
    throw err;
  }
  return getPluginTap(repo, id);
}

/** 删除订阅源；不存在返回 false */
export async function deletePluginTap(repo: Repository, id: string): Promise<boolean> {
  await ensurePluginTapsMigrated(repo);
  const changes = await repo.runCount("DELETE FROM plugin_taps WHERE id = ?", [id]);
  return changes > 0;
}

/**
 * 认领同步租约：单条 CAS UPDATE，无租约或租约已过期才写得进。
 * 成功返回租约到期时刻（释放/续租/收尾都以它为 CAS 凭证）；被占返回 null。
 */
export async function claimPluginTapSync(
  repo: Repository,
  id: string,
  leaseMs: number,
  now = Date.now(),
): Promise<number | null> {
  await ensurePluginTapsMigrated(repo);
  const expiry = now + Math.max(1_000, leaseMs);
  const changes = await repo.runCount(
    "UPDATE plugin_taps SET sync_locked_until = ? WHERE id = ? AND (sync_locked_until IS NULL OR sync_locked_until <= ?)",
    [expiry, id, now],
  );
  return changes > 0 ? expiry : null;
}

/** 续租：只有租约还攥在自己手里（到期时刻未变）才续得上；续不上返回 null */
export async function renewPluginTapSync(
  repo: Repository,
  id: string,
  leaseExpiry: number,
  leaseMs: number,
  now = Date.now(),
): Promise<number | null> {
  const expiry = now + Math.max(1_000, leaseMs);
  const changes = await repo.runCount(
    "UPDATE plugin_taps SET sync_locked_until = ? WHERE id = ? AND sync_locked_until = ?",
    [expiry, id, leaseExpiry],
  );
  return changes > 0 ? expiry : null;
}

/** 释放租约：CAS 于自己的到期时刻，绝不误清别人的租约 */
export async function releasePluginTapSync(repo: Repository, id: string, leaseExpiry: number): Promise<void> {
  await repo.run(
    "UPDATE plugin_taps SET sync_locked_until = NULL WHERE id = ? AND sync_locked_until = ?",
    [id, leaseExpiry],
  );
}

/**
 * 同步收尾：写回 plugin_count / last_synced_at 并释放租约（同一条 CAS UPDATE）。
 * 返回 false 表示租约已易手（过期被他人认领）——本次计数不落盘，由新租约持有者收尾。
 */
export async function finishPluginTapSync(
  repo: Repository,
  id: string,
  leaseExpiry: number,
  result: { pluginCount: number; lastSyncedAt: number },
): Promise<boolean> {
  const changes = await repo.runCount(
    "UPDATE plugin_taps SET plugin_count = ?, last_synced_at = ?, updated_at = ?, sync_locked_until = NULL WHERE id = ? AND sync_locked_until = ?",
    [result.pluginCount, result.lastSyncedAt, result.lastSyncedAt, id, leaseExpiry],
  );
  return changes > 0;
}

/**
 * Repository 的插件订阅源（Taps）委托面（P14-C2 接线迁入新结构，巨石棘轮 delta 归零）。
 *
 * 与 repository/jobs.ts 的 JobsDelegations 同款：Repository 经 extends 链继承
 * 本类，对外方法签名与原 repository.ts 内委托逐字一致；方法体仍是本模块同名
 * 函数的薄委托。`this: Repository` 标注让委托目标的 repo 参数保持完整类型——
 * 本类本身不持有状态，也不单独实例化。
 */
export class PluginTapsDelegations {
  /* ------------------------- 插件订阅源（Taps） ------------------------- */

  async listPluginTaps(this: Repository): Promise<PluginTapRecord[]> {
    return listPluginTaps(this);
  }

  async listEnabledPluginTaps(this: Repository): Promise<PluginTapRecord[]> {
    return listEnabledPluginTaps(this);
  }

  async getPluginTap(this: Repository, id: string): Promise<PluginTapRecord | null> {
    return getPluginTap(this, id);
  }

  /** 新增订阅源；URL 已存在返回 null（路由层映射冲突） */
  async createPluginTap(this: Repository, input: {
    name: string;
    url: string;
    description?: string | null;
  }): Promise<PluginTapRecord | null> {
    return createPluginTap(this, input);
  }

  async deletePluginTap(this: Repository, id: string): Promise<boolean> {
    return deletePluginTap(this, id);
  }

  /** 认领同步行租约；成功返回到期时刻（CAS 凭证），被占返回 null */
  async claimPluginTapSync(this: Repository, id: string, leaseMs: number, now = Date.now()): Promise<number | null> {
    return claimPluginTapSync(this, id, leaseMs, now);
  }

  async renewPluginTapSync(this: Repository, id: string, leaseExpiry: number, leaseMs: number, now = Date.now()): Promise<number | null> {
    return renewPluginTapSync(this, id, leaseExpiry, leaseMs, now);
  }

  async releasePluginTapSync(this: Repository, id: string, leaseExpiry: number): Promise<void> {
    return releasePluginTapSync(this, id, leaseExpiry);
  }

  /** 同步收尾写计数并释放租约；租约已易手返回 false */
  async finishPluginTapSync(
    this: Repository,
    id: string,
    leaseExpiry: number,
    result: { pluginCount: number; lastSyncedAt: number },
  ): Promise<boolean> {
    return finishPluginTapSync(this, id, leaseExpiry, result);
  }

  /** 存量迁移：system_states['plugins:taps'] Blob → plugin_taps 表（启动/首访双入口） */
  async migratePluginTapsBlob(this: Repository): Promise<PluginTapMigrationResult> {
    return migratePluginTapsBlob(this);
  }

  /** 回滚：从表重建 Blob 写回原 key，供切回旧代码 */
  async rollbackPluginTapsToBlob(this: Repository): Promise<{ count: number }> {
    return rollbackPluginTapsToBlob(this);
  }
}
