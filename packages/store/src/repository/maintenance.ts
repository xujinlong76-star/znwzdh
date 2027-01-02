import type { Repository } from "../repository.ts";
import type { DbRow } from "../driver.ts";
import { readWithDbGate, writeWithDbGate } from "../db-access.ts";
import type {
  MaintenanceStatus,
} from "./records.ts";

function asDbRow(value: unknown): DbRow | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as DbRow
    : undefined;
}

/** 维护体检：sqlite 跑 integrity_check + 页统计，pg 只做连通探针；失败时 integrity 带 error 前缀。 */
export async function maintenanceCheck(repo: Repository): Promise<MaintenanceStatus> {
  let integrity = "ok";
  let pageCount: number | undefined;
  let pageSize: number | undefined;
  let freePages: number | undefined;

  if (repo.db.dialect === "sqlite" && repo.db.sqlite) {
    const sqlite = repo.db.sqlite;
    try {
      const metrics = await readWithDbGate(repo.db, () => {
        const check = sqlite.prepare("PRAGMA integrity_check(1)").get() as DbRow | undefined;
        return {
          integrity: String(check?.["integrity_check"] ?? "ok"),
          pageCount: Number((sqlite.prepare("PRAGMA page_count").get() as DbRow | undefined)?.["page_count"] ?? 0),
          pageSize: Number((sqlite.prepare("PRAGMA page_size").get() as DbRow | undefined)?.["page_size"] ?? 4096),
          freePages: Number((sqlite.prepare("PRAGMA freelist_count").get() as DbRow | undefined)?.["freelist_count"] ?? 0),
        };
      });
      integrity = metrics.integrity;
      pageCount = metrics.pageCount;
      pageSize = metrics.pageSize;
      freePages = metrics.freePages;
    } catch (err) {
      integrity = "error: " + (err instanceof Error ? err.message : String(err));
    }
  } else if (repo.db.dialect === "pg" && repo.db.pg) {
    try {
      const res = await repo.raw("SELECT 1 AS ok", []);
      integrity = res[0]?.ok === 1 ? "ok" : "unknown";
    } catch (err) {
      integrity = "error: " + (err instanceof Error ? err.message : String(err));
    }
  }

  const storage = await repo.dbStorageMetrics();

  return {
    ok: integrity === "ok",
    dialect: repo.db.dialect,
    integrity,
    dbSizeBytes: storage.dbSizeBytes,
    pageCount,
    pageSize,
    freePages,
    tableCounts: storage.tableCounts,
  };
}

// 执行一条 sqlite 语句：兼容同步与异步两种 exec 形态
async function execSqlite(sqlite: NonNullable<Repository["db"]["sqlite"]>, sql: string): Promise<void> {
  const maybe = sqlite.exec(sql);
  if (maybe && typeof (maybe as Promise<unknown>).then === "function") await maybe;
}

/** 在共享写门禁内执行维护；FTS optimize 再包一层独立事务。 */
async function withSqliteMaintenance<T>(
  repo: Repository,
  action: () => T | Promise<T>,
  independentTransaction = false,
): Promise<T> {
  const sqlite = repo.db.sqlite!;
  return writeWithDbGate(repo.db, async () => {
    // txContext 只覆盖 Repository 开启的事务；直接 BEGIN 的连接同样必须 fail-closed。
    if ((sqlite as unknown as { inTransaction?: boolean }).inTransaction === true) {
      throw new Error("SQLite 维护写操作不能在其他事务内执行");
    }
    if (!independentTransaction) return action();

    await execSqlite(sqlite, "BEGIN IMMEDIATE");
    try {
      const result = await action();
      await execSqlite(sqlite, "COMMIT");
      return result;
    } catch (err) {
      try { await execSqlite(sqlite, "ROLLBACK"); } catch { /* preserve maintenance error */ }
      throw err;
    }
  });
}

/** 整理数据库：sqlite 跑 VACUUM，pg 跑 ANALYZE；失败返回 ok:false 而不抛错。 */
export async function vacuumDatabase(repo: Repository): Promise<{ ok: boolean; tookMs: number; message: string }> {
  const t0 = Date.now();
  try {
    if (repo.db.dialect === "sqlite" && repo.db.sqlite) {
      await withSqliteMaintenance(repo, () => execSqlite(repo.db.sqlite!, "VACUUM"));
      return { ok: true, tookMs: Date.now() - t0, message: "SQLite VACUUM 整理完毕，已回收物理碎片" };
    } else if (repo.db.dialect === "pg" && repo.db.pg) {
      await repo.db.pg.query("ANALYZE");
      return { ok: true, tookMs: Date.now() - t0, message: "PostgreSQL ANALYZE 完成" };
    }
    return { ok: true, tookMs: Date.now() - t0, message: "无需整理" };
  } catch (err) {
    return { ok: false, tookMs: Date.now() - t0, message: err instanceof Error ? err.message : String(err) };
  }
}

/** 优化 FTS5 索引：无 sites_fts 表时跳过（skipped:true）；失败返回 ok:false。 */
export async function optimizeFts(repo: Repository): Promise<{ ok: boolean; tookMs: number; skipped?: boolean }> {
  const t0 = Date.now();
  if (repo.db.dialect === "sqlite" && repo.db.sqlite) {
    const sqlite = repo.db.sqlite;
    try {
      return await withSqliteMaintenance(repo, async () => {
        const hasFts = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sites_fts'").get();
        if (!hasFts) return { ok: true, tookMs: Date.now() - t0, skipped: true };
        await execSqlite(sqlite, "INSERT INTO sites_fts(sites_fts) VALUES('optimize')");
        return { ok: true, tookMs: Date.now() - t0 };
      }, true);
    } catch {
      return { ok: false, tookMs: Date.now() - t0 };
    }
  }
  return { ok: true, tookMs: Date.now() - t0 };
}

// WAL 检查点（默认 passive 模式）；非 sqlite 库直接返回 ok
export async function checkpointWal(repo: Repository, mode: "passive" | "full" | "restart" | "truncate" = "passive"): Promise<{ ok: boolean; tookMs: number; logSize?: number }> {
  const t0 = Date.now();
  if (repo.db.dialect === "sqlite" && repo.db.sqlite) {
    const sqlite = repo.db.sqlite;
    try {
      const upper = mode.toUpperCase();
      const res = await withSqliteMaintenance(repo, () =>
        sqlite.prepare("PRAGMA wal_checkpoint(" + upper + ")").get() as DbRow | undefined,
      );
      return {
        ok: true,
        tookMs: Date.now() - t0,
        logSize: Number(res?.["log"] ?? 0),
      };
    } catch {
      return { ok: false, tookMs: Date.now() - t0 };
    }
  }
  return { ok: true, tookMs: Date.now() - t0 };
}

/**
 * 物理一致性快照（VACUUM INTO）：把当前库的已提交状态写成一个独立 .db 文件。
 *
 * 为什么走写门禁：VACUUM INTO 不能在事务内执行，而 Repository 的事务与本连接
 * 共用同一 better-sqlite3 连接——不进写门禁就可能撞上在途事务直接报错。
 * WAL 下 VACUUM INTO 只需短暂读锁，门禁串行化的代价是快照期间写请求排队
 * （本站库体积下为秒级），换来的是快照必然对应某个已提交边界。
 *
 * 失败不吞：抛错由调用方（备份任务）落成真实失败，绝不返回假 ok。
 */
export async function createSqliteSnapshot(
  repo: Repository,
  targetPath: string,
): Promise<{ tookMs: number }> {
  const t0 = Date.now();
  if (repo.db.dialect !== "sqlite" || !repo.db.sqlite) {
    throw new Error(`createSqliteSnapshot 只支持 sqlite 方言，当前 dialect=${repo.db.dialect}`);
  }
  // VACUUM INTO 的目标是字符串字面量：单引号双写转义，杜绝路径注入。
  const literal = "'" + targetPath.replace(/'/g, "''") + "'";
  await withSqliteMaintenance(repo, () => execSqlite(repo.db.sqlite!, `VACUUM INTO ${literal}`));
  return { tookMs: Date.now() - t0 };
}

export interface SqliteSnapshotInspection {
  /** PRAGMA integrity_check 全量结果（"ok" 或首条错误描述） */
  integrity: string;
  /** 各表行数（sqlite_master 中的用户表） */
  tableCounts: Record<string, number>;
  /** sites 表行数（无 sites 表时为 0） */
  sites: number;
}

/**
 * 只读打开一份快照文件并体检：完整性 + 表计数。
 *
 * 备份任务用它在登记 manifest 前证明「这份快照真的能打开、内容对得上」；
 * 恢复演练也用它核对。打开失败直接抛错（调用方据此判备份失败）。
 */
export async function inspectSqliteSnapshot(snapshotPath: string): Promise<SqliteSnapshotInspection> {
  const Database = (await import("better-sqlite3")).default;
  const db = new Database(snapshotPath, { readonly: true, fileMustExist: true });
  try {
    const check = asDbRow(db.prepare("PRAGMA integrity_check").get());
    const integrity = String(check?.["integrity_check"] ?? "unknown");
    // 虚拟表（vec0/FTS5）是派生索引：无扩展时 COUNT 直接抛 no such module，
    // 且其内容可由持久表重建，不计入备份体检的表计数（影子表仍照常计数）。
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' " +
          "AND (sql IS NULL OR sql NOT LIKE 'CREATE VIRTUAL TABLE%') ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    const tableCounts: Record<string, number> = {};
    for (const t of tables) {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM "${t.name.replace(/"/g, '""')}"`).get() as { n: number };
      tableCounts[t.name] = Number(row?.n ?? 0);
    }
    return { integrity, tableCounts, sites: tableCounts["sites"] ?? 0 };
  } finally {
    db.close();
  }
}
