/**
 * crawl_tasks 的索引迁移（自 migrate.ts 搬移，巨石棘轮 delta 归零）。
 *
 * 为什么单独成模块：migrate.ts 已贴行数棘轮基线（2245），P12-A 新增的
 * host 串行部分唯一索引若继续写在 migrate.ts 里会把基线顶穿。执行路径
 * 不变：仍由版本化迁移 20261206_crawl_tasks_running_host_idx 在
 * crawl_tasks 建表之后调用，SQL 文本与幂等性与搬移前一致。
 * migrate.ts 保留一处再导出，@navhub/store 的公开面不变。
 */
import type { Db } from "../driver.ts";

const CRAWL_TASKS_RUNNING_HOST_INDEX_DDL =
  "CREATE UNIQUE INDEX IF NOT EXISTS crawl_tasks_running_host_idx ON crawl_tasks(host) WHERE status = 'running'";

/**
 * 采集 host 串行部分唯一索引（P1-2 线A）：同 host 至多一条 running 任务。
 * claim 的快速路径已跳过有 running 的 host，本索引兜底双副本竞态。
 * 由版本化迁移 20261206_crawl_tasks_running_host_idx 调用（须在
 * crawl_tasks 建表之后执行，不能进主 DDL 语句表）。
 *
 * 无可用句柄直接抛错（与 events-replay 同口径）：静默跳过会让迁移误判
 * 「已建索引」并写 applied 台账，host 串行硬约束便永远缺席。
 */
export async function migrateCrawlTasksRunningHostIndex(db: Db): Promise<void> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[crawl-tasks-indexes] PG 方言缺少 pg 连接");
    await db.pg.query(CRAWL_TASKS_RUNNING_HOST_INDEX_DDL);
    return;
  }
  if (!db.sqlite) throw new Error("[crawl-tasks-indexes] SQLite 方言缺少 sqlite 连接");
  const raw: unknown = db.sqlite.exec(CRAWL_TASKS_RUNNING_HOST_INDEX_DDL);
  if (raw && typeof raw === "object" && typeof (raw as { then?: unknown }).then === "function") {
    await raw;
  }
}
