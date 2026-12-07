import type { Repository } from "../repository.ts";
import type { DbRow } from "../driver.ts";
import {
  bindSqlite,
  toPgSql,
} from "./dialect.ts";

// 「启用中」的 SQL 字面量：sqlite 用 1，pg 用 TRUE
export function getEnabledLiteral(repo: Repository): string {
  return repo.db.dialect === "sqlite" ? "1" : "TRUE";
}

/**
 * 行级悲观锁子句（供「先锁行、再读改写」的流程拼接在 SELECT 之后）。
 *
 * PostgreSQL 需要显式 ` FOR UPDATE` 才能锁住将要更新的行；SQLite 是单写者，
 * 事务在 `BEGIN IMMEDIATE` 时已持写锁，加 ` FOR UPDATE` 反而是语法错误。
 * 把方言判断留在存储层，路由/应用层不再出现 `dialect === "pg"`。
 */
export function getRowLockClause(repo: Repository): string {
  return repo.db.dialect === "pg" ? " FOR UPDATE" : "";
}

/**
 * PostgreSQL 事务级 advisory lock（跨进程串行化同名资源）。
 *
 * - SQLite 直接返回：事务在 `BEGIN IMMEDIATE` 时已持写锁，无需额外加锁。
 * - PG 必须在事务内调用（xact 级锁随提交/回滚释放）。事务作用域内 `repo.db.pg`
 *   由 Proxy 路由到独占连接（见 repository.ts 的 db 代理），因此锁落在事务连接上。
 */
export async function acquireAdvisoryXactLock(repo: Repository, key: string): Promise<void> {
  if (repo.db.dialect !== "pg") return;
  await repo.db.pg!.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
}

/**
 * SQLite prepared statement 缓存。
 *
 * better-sqlite3 的 `prepare()` 每次都会编译 SQL：仓储层一次请求可能走到
 * 十几个 `raw/run`，热路径上重复编译同一句 SQL 是纯开销。这里按「数据库实例 +
 * SQL 文本」缓存已编译语句，LRU 上限 200 条（超过就丢最久未用的，靠 GC 回收）。
 *
 * 为什么用 WeakMap 而不是全局 Map：测试与多租户场景会同时存在多个数据库实例，
 * 用 db 对象做键可以避免 A 库的语句被 B 库复用；db 被回收时整张缓存随之消失。
 *
 * 为什么 PG 不做同样的缓存：node-postgres 的命名预处理语句会绑定在连接上，
 * 迁移/重启后容易出现 "prepared statement already exists"，而收益远小于风险。
 * PG 侧交给服务端自身的 plan cache。
 */
interface SqliteStatementLike {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes?: number };
}

const STATEMENT_CACHE_LIMIT = 200;
const statementCaches = new WeakMap<object, Map<string, SqliteStatementLike>>();

// SQLite prepared statement 缓存：按库实例 + SQL 文本缓存已编译语句，LRU 上限 200
function prepareCached(db: object, sqlText: string): SqliteStatementLike {
  let cache = statementCaches.get(db);
  if (!cache) {
    cache = new Map();
    statementCaches.set(db, cache);
  }
  const cached = cache.get(sqlText);
  if (cached) {
    // LRU：命中后移到队尾（Map 保持插入顺序）
    cache.delete(sqlText);
    cache.set(sqlText, cached);
    return cached;
  }
  const stmt = (db as { prepare(sql: string): SqliteStatementLike }).prepare(sqlText);
  cache.set(sqlText, stmt);
  if (cache.size > STATEMENT_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return stmt;
}

// 执行写语句并返回影响行数：sqlite 走缓存语句 + 布尔转 0/1，pg 走连接池

export interface SlowSqlEvent {
  dialect: string;
  op: "raw" | "run" | "runCount";
  durationMs: number;
  sqlPreview: string;
}

export type SlowSqlObserver = (event: SlowSqlEvent) => void;

let slowSqlObserver: SlowSqlObserver | null = null;
let slowSqlThresholdMs = (() => {
  const n = Number(process.env.NAVHUB_SLOW_SQL_MS ?? 200);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 200;
})();

export function setSlowSqlObserver(observer: SlowSqlObserver | null, thresholdMs?: number): void {
  slowSqlObserver = observer;
  if (typeof thresholdMs === "number" && Number.isFinite(thresholdMs) && thresholdMs >= 0) {
    slowSqlThresholdMs = thresholdMs;
  }
}

function reportSlowSqlIfNeeded(dialect: string, op: "raw" | "run" | "runCount", sqlText: string, startedAt: number): void {
  if (!slowSqlObserver) return;
  const durationMs = performance.now() - startedAt;
  if (durationMs < slowSqlThresholdMs) return;
  const sqlPreview = sqlText.replace(/\s+/g, " ").trim().slice(0, 120);
  try {
    slowSqlObserver({ dialect, op, durationMs, sqlPreview });
  } catch {
    // 慢查询观测器绝不阻断业务 SQL
  }
}

export async function runCount(repo: Repository, sqlText: string, params: unknown[]): Promise<number> {
  const startedAt = slowSqlObserver ? performance.now() : 0;
  try {
    if (repo.db.dialect === "sqlite") {
      const info = prepareCached(repo.db.sqlite!, sqlText).run(...bindSqlite(params)) as { changes?: number };
      return Number(info?.changes ?? 0);
    }
    const res = await repo.db.pg!.query(toPgSql(sqlText), params);
    return Number(res.rowCount ?? 0);
  } finally {
    if (slowSqlObserver) reportSlowSqlIfNeeded(repo.db.dialect, "runCount", sqlText, startedAt);
  }
}

/** 事务外只读 SQLite 快照查询：直接走 db.sqliteRead（WAL 并发读，不争抢写锁）。 */
export async function rawOnSqliteRead(
  repo: Repository,
  sqlText: string,
  params: unknown[] = [],
): Promise<Record<string, unknown>[]> {
  const startedAt = slowSqlObserver ? performance.now() : 0;
  try {
    return prepareCached(repo.db.sqliteRead!, sqlText).all(...bindSqlite(params)) as Record<string, unknown>[];
  } finally {
    if (slowSqlObserver) reportSlowSqlIfNeeded("sqlite", "raw", sqlText, startedAt);
  }
}

/** 查行：sqlite 走缓存语句，pg 走连接池；PG 的列名统一归一化成小写。 */
export async function raw(repo: Repository, sqlText: string, params: unknown[] = []): Promise<DbRow[]> {
  const startedAt = slowSqlObserver ? performance.now() : 0;
  try {
    if (repo.db.dialect === "sqlite") {
      return prepareCached(repo.db.sqlite!, sqlText).all(...bindSqlite(params)) as DbRow[];
    }
    const res = await repo.db.pg!.query(toPgSql(sqlText), params);
    // PostgreSQL 折叠未加引号的别名为小写，这里统一归一化，读取侧用小写键
    return (res.rows as Record<string, unknown>[]).map((r) => {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(r)) out[k.toLowerCase()] = r[k];
      return out;
    });
  } finally {
    if (slowSqlObserver) reportSlowSqlIfNeeded(repo.db.dialect, "raw", sqlText, startedAt);
  }
}

// 执行一条写语句（不返回行数）：sqlite 走缓存语句，pg 走连接池
export async function run(repo: Repository, sqlText: string, params: unknown[] = []): Promise<void> {
  const startedAt = slowSqlObserver ? performance.now() : 0;
  try {
    if (repo.db.dialect === "sqlite") {
      prepareCached(repo.db.sqlite!, sqlText).run(...bindSqlite(params));
      return;
    }
    await repo.db.pg!.query(toPgSql(sqlText), params);
  } finally {
    if (slowSqlObserver) reportSlowSqlIfNeeded(repo.db.dialect, "run", sqlText, startedAt);
  }
}
