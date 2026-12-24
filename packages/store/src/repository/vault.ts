import { randomUUID } from "node:crypto";
import type { Repository } from "../repository.ts";
import type {
  ImportVaultConflictSnapshot,
  ImportVaultRecord,
  UserVaultRecord,
} from "./records.ts";

export type { ImportVaultConflictSnapshot, ImportVaultRecord } from "./records.ts";

// 取某用户的金库记录；没有返回 null
export async function getUserVault(repo: Repository, userId: string): Promise<UserVaultRecord | null> {
  const rows = await repo.raw(
    "SELECT user_id, payload, version, updated_at AS updatedat FROM user_vault_sync WHERE user_id = ? LIMIT 1",
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    userId: String(row.user_id),
    payload: String(row.payload),
    version: Number(row.version ?? 1),
    updatedAt: Number(row.updatedat ?? 0),
  };
}

/** 保存 / 更新金库（按 user_id UPSERT，版本号 +1）：返回写后版本号与更新时间。 */
export async function saveUserVault(repo: Repository, userId: string, payload: string): Promise<{ version: number; updatedAt: number }> {
  const now = Date.now();
  await repo.run(
    `INSERT INTO user_vault_sync (user_id, payload, version, updated_at)
     VALUES (?,?, 1, ?)
     ON CONFLICT (user_id) DO UPDATE SET
       payload = excluded.payload,
       version = user_vault_sync.version + 1,
       updated_at = excluded.updated_at`,
    [userId, payload, now],
  );
  const updated = await repo.getUserVault(userId);
  return {
    version: updated?.version ?? 1,
    updatedAt: updated?.updatedAt ?? now,
  };
}

// 删除某用户的金库行（恒返回 true）
export async function deleteUserVault(repo: Repository, userId: string): Promise<boolean> {
  await repo.run("DELETE FROM user_vault_sync WHERE user_id = ?", [userId]);
  return true;
}

export type VaultSaveResult =
  | { ok: true; version: number; updatedAt: number }
  | { ok: false; conflict: true; current: { version: number; updatedAt: number } | null };

/**
 * 带版本前置条件的写入（多端同步）。
 *
 * 客户端带上「我最后看到的版本」：
 *  - expectedVersion = 0 表示本地认为云端没有金库；
 *  - expectedVersion = n 表示只在云端仍是第 n 版时才覆盖。
 * 不匹配就返回 409 语义的冲突结果，由前端决定「拉取最新」还是「强制覆盖」。
 * 条件写在 UPDATE 的 WHERE 里而不是先读后写：读与写之间可能被另一个设备插入一次写入。
 */
export async function saveUserVaultIfUnchanged(
  repo: Repository,
  userId: string,
  payload: string,
  expectedVersion: number,
): Promise<VaultSaveResult> {
  return repo.withTransaction(async () => {
    const current = await getUserVault(repo, userId);
    if (!current) {
      if (expectedVersion > 0) return { ok: false, conflict: true, current: null };
      const saved = await saveUserVault(repo, userId, payload);
      return { ok: true, ...saved };
    }
    if (current.version !== expectedVersion) {
      return {
        ok: false,
        conflict: true,
        current: { version: current.version, updatedAt: current.updatedAt },
      };
    }
    const now = Date.now();
    const changes = await repo.runCount(
      "UPDATE user_vault_sync SET payload = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND version = ?",
      [payload, now, userId, expectedVersion],
    );
    if (changes === 0) {
      const latest = await getUserVault(repo, userId);
      return {
        ok: false,
        conflict: true,
        current: latest ? { version: latest.version, updatedAt: latest.updatedAt } : null,
      };
    }
    return { ok: true, version: expectedVersion + 1, updatedAt: now };
  });
}

/* ============================================================================
 * 导入 E2EE 加密信封同步（commit 6 Step 4）
 *
 * 独立于 user_vault_sync 的第二张同步表：DIY 配置已占用 user_vault_sync 的
 * 单行槽位，导入信封（EncryptedVaultEnvelope v2 全量 JSON）另起一表，
 * 绝不互相覆盖（R6）。服务端只存密文 envelope，不解析、不解密。
 * ========================================================================== */

/** 删除墓碑保留期：30 天，过期由 purgeImportVaultTombstones 硬删。 */
export const IMPORT_VAULT_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function getImportVaultEnvelope(repo: Repository, userId: string): Promise<ImportVaultRecord | null> {
  const rows = await repo.raw(
    "SELECT user_id, envelope, envelope_version AS envelopeversion, revision, updated_at AS updatedat, deleted_at AS deletedat FROM user_import_vault_sync WHERE user_id = ? LIMIT 1",
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    userId: String(row.user_id),
    envelope: String(row.envelope),
    envelopeVersion: Number(row.envelopeversion ?? 2),
    revision: Number(row.revision ?? 1),
    updatedAt: Number(row.updatedat ?? 0),
    deletedAt: row.deletedat === null || row.deletedat === undefined ? null : Number(row.deletedat),
  };
}

export type ImportVaultSaveResult =
  | { ok: true; revision: number; updatedAt: number }
  | { ok: false; conflict: true; current: ImportVaultRecord | null };

/**
 * 按 revision 乐观并发保存导入信封（保存时后端强制 revision+1）。
 *
 *  - expectedRevision 未传：无条件覆盖（兼容旧客户端首推），新建为 revision 1；
 *  - expectedRevision = 0：只在云端无行时新建；有行（含墓碑行）即冲突；
 *  - expectedRevision = n：只在云端仍是第 n 版时覆盖，否则冲突。
 * 条件写在 UPDATE 的 WHERE 里而不是先读后写：读与写之间可能被另一设备插入一次写入。
 * 墓碑行可被「带正确 revision 的重推」复活（清 deletedAt、换新信封、revision+1），
 * 复活本身就是一次带版本号的同步裁决。
 */
export async function saveImportVaultEnvelope(
  repo: Repository,
  userId: string,
  envelope: string,
  envelopeVersion: number,
  expectedRevision?: number,
): Promise<ImportVaultSaveResult> {
  return repo.withTransaction(async () => {
    const current = await getImportVaultEnvelope(repo, userId);
    if (!current) {
      if (expectedRevision !== undefined && expectedRevision > 0) {
        return { ok: false, conflict: true, current: null };
      }
      const now = Date.now();
      await repo.run(
        `INSERT INTO user_import_vault_sync (user_id, envelope, envelope_version, revision, updated_at, deleted_at)
         VALUES (?,?, ?, 1, ?, NULL)`,
        [userId, envelope, envelopeVersion, now],
      );
      return { ok: true, revision: 1, updatedAt: now };
    }
    if (expectedRevision !== undefined && current.revision !== expectedRevision) {
      return { ok: false, conflict: true, current };
    }
    const now = Date.now();
    const changes = await repo.runCount(
      "UPDATE user_import_vault_sync SET envelope = ?, envelope_version = ?, revision = revision + 1, updated_at = ?, deleted_at = NULL WHERE user_id = ? AND revision = ?",
      [envelope, envelopeVersion, now, userId, current.revision],
    );
    if (changes === 0) {
      const latest = await getImportVaultEnvelope(repo, userId);
      return { ok: false, conflict: true, current: latest };
    }
    return { ok: true, revision: current.revision + 1, updatedAt: now };
  });
}

/**
 * 写删除墓碑（软删）：行保留 30 天供同步裁决，墓碑本身也占一个 revision
 * （revision+1），客户端凭 revision 识别「删」是一次更新而不是丢数据。
 * 行不存在或已是墓碑时不重复写墓碑，返回 tombstoned: false。
 */
export async function deleteImportVaultEnvelope(
  repo: Repository,
  userId: string,
): Promise<{ tombstoned: boolean; revision: number | null }> {
  const now = Date.now();
  const changes = await repo.runCount(
    "UPDATE user_import_vault_sync SET deleted_at = ?, revision = revision + 1, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL",
    [now, now, userId],
  );
  if (changes === 0) {
    const current = await getImportVaultEnvelope(repo, userId);
    return { tombstoned: false, revision: current ? current.revision : null };
  }
  const current = await getImportVaultEnvelope(repo, userId);
  return { tombstoned: true, revision: current ? current.revision : null };
}

/** 冲突快照：把冲突发生时服务端的现行信封原样存一份，供客户端合并/恢复。 */
export async function saveImportVaultConflictSnapshot(
  repo: Repository,
  userId: string,
  envelope: string,
  revision: number,
): Promise<{ id: string; createdAt: number }> {
  const id = randomUUID();
  const createdAt = Date.now();
  await repo.run(
    "INSERT INTO user_import_vault_conflict_snapshots (id, user_id, envelope, revision, created_at) VALUES (?,?,?,?,?)",
    [id, userId, envelope, revision, createdAt],
  );
  return { id, createdAt };
}

export async function getLatestImportVaultConflictSnapshot(
  repo: Repository,
  userId: string,
): Promise<ImportVaultConflictSnapshot | null> {
  const rows = await repo.raw(
    "SELECT id, user_id, envelope, revision, created_at AS createdat FROM user_import_vault_conflict_snapshots WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    userId: String(row.user_id),
    envelope: String(row.envelope),
    revision: Number(row.revision ?? 0),
    createdAt: Number(row.createdat ?? 0),
  };
}

/** 硬删过期墓碑：deletedAt 早于 now - 30 天的行。返回删除行数。 */
export async function purgeImportVaultTombstones(repo: Repository, now = Date.now()): Promise<number> {
  const cutoff = now - IMPORT_VAULT_TOMBSTONE_TTL_MS;
  return repo.runCount(
    "DELETE FROM user_import_vault_sync WHERE deleted_at IS NOT NULL AND deleted_at < ?",
    [cutoff],
  );
}
