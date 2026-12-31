/**
 * 语句类型判定：写语句必须走写队列串行化，只读语句走零阻塞读路径。
 *
 * 为什么不能靠方法名区分读写：`runCount`（返回影响行数）与 `raw`（返回行集）
 * 都被写路径复用——例如 `repository/jobs.ts` 用 `raw` 跑
 * `INSERT/UPDATE ... RETURNING`。此前 `runCount`/`raw` 一律走 `read()`
 * （空实现、不加锁），这些写在 SQLite 单连接下会落到他人事务的连接上，
 * 事务回滚即静默丢写；写锁保护对此路径不成立。
 * 这里按 SQL 首关键字路由，杜绝「方法名与闸门语义不符」。
 */
const WRITE_SQL_RE = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|VACUUM|REINDEX|ANALYZE|TRUNCATE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|PRAGMA)\b/i;
// WITH 不进只读集：CTE 后可跟 UPDATE/DELETE/INSERT（如 jobs.ts claimNextJob 的
// WITH...UPDATE...RETURNING），首关键字判不出主语句类型，按保守原则一律走写队列；
// 现行唯一 WITH 语句本就是写，零性能回退。
const READ_SQL_RE = /^\s*(SELECT|VALUES)\b/i;
// EXPLAIN 本身只读，但 EXPLAIN ANALYZE 会真执行被解释语句（PG），按写处理。
const EXPLAIN_WRITE_SQL_RE = /^\s*EXPLAIN\s+(?:ANALYZE\b|\([^)]*\bANALYZE\b)/i;
const EXPLAIN_SQL_RE = /^\s*EXPLAIN\b/i;

/**
 * 是否为写语句。
 *
 * 保守判定：既不是已知写、也不是已知读的一律按**写**处理（串行化，宁慢勿丢）——
 * 漏判一条写的代价是静默数据丢失，误判一条读的代价只是多排一次队。
 */
export function isWriteStatement(sqlText: string): boolean {
  if (WRITE_SQL_RE.test(sqlText)) return true;
  if (EXPLAIN_WRITE_SQL_RE.test(sqlText)) return true;
  if (EXPLAIN_SQL_RE.test(sqlText)) return false;
  return !READ_SQL_RE.test(sqlText);
}

