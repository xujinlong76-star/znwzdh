/**
 * 事务执行簇（自 repository.ts 抽出，ARCH-07 冻结止血）。
 *
 * 语义与抽出前逐字一致：真嵌套（同一异步链、外层事务活跃）复用外层
 * 事务；写锁覆盖整个 BEGIN…COMMIT；SQLite 的 BUSY 只重试单条
 * BEGIN/COMMIT、绝不重跑 action（副作用只执行一次）；PG 死锁/
 * 序列化失败（40P01/40001）整体重试（上限 3 次、指数退避），
 * PG 事务在独占连接上跑 BEGIN/COMMIT。
 *
 * host 是 Repository 持有的三件套（db Proxy、共享 AsyncLocalStorage
 * 事务上下文、共享读写闸门）——必须传同一引用，另建一套会让事务
 * 隔离失效（见 db-access.ts 的共享 state 说明）。
 */
import type { AsyncLocalStorage } from "node:async_hooks";
import { isActiveTransaction, type DbAccessGate, type TransactionContext } from "../db-access.ts";
import type { Db } from "../driver.ts";

export interface TransactionHost {
  db: Db;
  txContext: AsyncLocalStorage<TransactionContext>;
  dbGate: DbAccessGate;
}

export async function withTransaction<T>(host: TransactionHost, action: () => Promise<T>): Promise<T> {
  // 真嵌套（同一异步调用链、外层事务仍活跃）：复用外层事务，不重复 BEGIN
  if (isActiveTransaction(host.txContext.getStore())) return action();

  // 写锁覆盖整个 BEGIN ... COMMIT，普通查询在此期间排队
  return host.dbGate.write(() => runTransaction(host, action));
}

/**
 * 只重试单条语句（BEGIN / COMMIT），绝不重跑整个 action。
 *
 * 历史缺陷：把 BEGIN + action + COMMIT 包在同一个循环里遇到 BUSY 就整体重试，
 * 导致 action 的副作用（外部写、发消息）被执行多次。BEGIN 失败时 action 还没跑，
 * 可以重试；COMMIT 失败时 action 已经产生副作用，只能重试 COMMIT 本身。
 */
async function execWithBusyRetry(exec: () => void): Promise<void> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      exec();
      return;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (!/BUSY|LOCKED/i.test(msg) || attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 50 * 2 ** (attempt - 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function runTransaction<T>(host: TransactionHost, action: () => Promise<T>): Promise<T> {
  if (host.db.dialect === "sqlite" && host.db.sqlite) {
    try { host.db.sqlite.exec("PRAGMA busy_timeout = 5000"); } catch { /* ignore */ }
    // BEGIN 可重试：此刻 action 尚未执行。
    await execWithBusyRetry(() => host.db.sqlite!.exec("BEGIN IMMEDIATE"));
    // 事务上下文对象按引用被子异步链捕获；事务结束必须翻转 active，
    // 否则延迟回调仍持有旧 context 绕过闸门，读到回滚掉的数据。
    const ctx = { inTx: true, active: true, pgClient: undefined as unknown };
    let result: T;
    try {
      result = await host.txContext.run(ctx, action);
    } catch (err) {
      try { host.db.sqlite.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    } finally {
      ctx.active = false;
    }
    // COMMIT 只重试 COMMIT 本身；BUSY 不回滚（事务已生效，回滚反而丢失提交）。
    await execWithBusyRetry(() => host.db.sqlite!.exec("COMMIT"));
    return result;
  } else if (host.db.dialect === "pg" && host.db.pg) {
    // PG 死锁（40P01）/序列化失败（40001）：受害事务已被 PG 整体
    // 回滚，DB 副作用未生效，按 PG 官方建议整体重试（上限 3 次、
    // 指数退避）。与 SQLite BUSY 的 COMMIT 只重试不同：死锁发生在
    // 事务中途，COMMIT 尚未发出，重放 action 不会重复已提交写。
    // round22 跨方言测试实证：mergeIdentity 并发下死锁偶发。
    for (let attempt = 1; ; attempt++) {
      try {
        return await runPgTransactionOnce(host, action);
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        if ((code !== "40P01" && code !== "40001") || attempt >= 3) throw err;
        await new Promise((r) => setTimeout(r, 50 * 2 ** (attempt - 1)));
      }
    }
  }
  const ctx = { inTx: true, active: true, pgClient: undefined as unknown };
  try {
    return await host.txContext.run(ctx, action);
  } finally {
    ctx.active = false;
  }
}

/** PG 单次事务尝试（死锁重试由 runTransaction 外层循环负责）。 */
async function runPgTransactionOnce<T>(host: TransactionHost, action: () => Promise<T>): Promise<T> {
  // 必须在独占连接上跑 BEGIN/COMMIT，否则 pool 会把语句打散到不同连接，原子性丢失。
  const poolAny = host.db.pg as unknown as {
    query(sql: string, params?: unknown[]): Promise<unknown>;
    connect(): Promise<{ query(sql: string, params?: unknown[]): Promise<unknown>; release(): void }>;
  };
  if (typeof poolAny.connect === "function") {
    const client = await poolAny.connect();
    const ctx = { inTx: true, active: true, pgClient: client as unknown };
    try {
      await client.query("BEGIN", []);
      const result = await host.txContext.run(ctx, action);
      await client.query("COMMIT", []);
      return result;
    } catch (err) {
      try { await client.query("ROLLBACK", []); } catch { /* ignore */ }
      throw err;
    } finally {
      ctx.active = false;
      client.release();
    }
  }
  const ctx = { inTx: true, active: true, pgClient: undefined as unknown };
  try {
    await host.db.pg!.query("BEGIN");
    const result = await host.txContext.run(ctx, action);
    await host.db.pg!.query("COMMIT");
    return result;
  } catch (err) {
    try { await host.db.pg!.query("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  } finally {
    ctx.active = false;
  }
}
