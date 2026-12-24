/**
 * 无用功能整删（2026-12-11，William 批准）：删表与删种子合集。
 *
 * 范围：
 * - news_items（快讯栏目 #37）：表与索引一并删除。部署前须先跑
 *   scripts/export-news-items.mjs 导出存档，本迁移不做数据搬迁——
 *   快讯内容随功能一并退役，导出文件即回滚凭据。
 * - exam_follows（考试关注 #34）：表与索引一并删除。考试关注是同步型轻数据
 *   （客户端本机仍有 localStorage 副本），服务端行随功能退役删除；
 *   用户数据导出包里已不再包含 examFollows 域。
 * - exam-sprint 合集（考试专区配套种子合集）：删除合集行与其站位行。
 *   合集站位只是指向站点的引用，站点本身不受影响。
 *
 * 删表守卫（2026-12-14 部署断层拆雷）：此前本迁移随新 main 部署、服务
 * 一启动即无条件删表，导出工具又不存在，部署被单点阻塞且有无声丢数据
 * 风险。现在：表里有行时，只有拿到显式放行才删——
 *   1. 环境变量 NAVHUB_ALLOW_DROP_USELESS_20261211=1（明确接受删表），或
 *   2. NAVHUB_NEWS_ITEMS_EXPORT_RECORD 指向 export-news-items.mjs 落盘的
 *      导出记录，且记录行数覆盖当前行数（导出后又写入的行不会被误放行）。
 * 无放行时跳过删表并大声告警，迁移以 deferred 返回、台账不记账
 * （见 schema-migrations.ts），下次启动带放行条件即自动完成；服务照常
 * 启动，部署不再被删表决策卡死，数据也不会无声消失。
 * 空表与不存在的表无需放行直接删/no-op，新库开库即记账不受影响。
 * exam-sprint 种子合集删除不设守卫（种子引用，无用户数据）。
 *
 * 双方言同口径：DROP TABLE IF EXISTS 对不存在的表是 no-op，
 * 重复执行（force 重跑）同样无害。
 * 顺序：先删合集站位再删合集（collection_items 引用 collections），
 * 删表无外键依赖（两表均无入站 FK）。
 */
import { readFileSync } from "node:fs";
import type { Db } from "../driver.ts";

export const ALLOW_DROP_ENV = "NAVHUB_ALLOW_DROP_USELESS_20261211";
export const EXPORT_RECORD_ENV = "NAVHUB_NEWS_ITEMS_EXPORT_RECORD";

async function execSql(db: Db, sql: string): Promise<void> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[drop-useless-20261211] PG 方言缺少 pg 连接");
    await db.pg.query(sql);
    return;
  }
  if (!db.sqlite) throw new Error("[drop-useless-20261211] SQLite 方言缺少 sqlite 连接");
  db.sqlite.exec(sql);
}

/** 表存在性探测（删表前留痕用：迁移日志可据此区分「真删了表」与「本就没有」）。 */
async function tableExists(db: Db, table: string): Promise<boolean> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[drop-useless-20261211] PG 方言缺少 pg 连接");
    const res = await db.pg.query("SELECT to_regclass($1) AS t", [`public.${table}`]);
    const row = res.rows[0] as { t: string | null } | undefined;
    return Boolean(row?.t);
  }
  if (!db.sqlite) throw new Error("[drop-useless-20261211] SQLite 方言缺少 sqlite 连接");
  const row = db.sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name?: string } | undefined;
  return Boolean(row?.name);
}

async function tableRowCount(db: Db, table: string): Promise<number> {
  if (db.dialect === "pg") {
    const res = await db.pg!.query(`SELECT COUNT(*) AS c FROM ${table}`);
    const row = res.rows[0] as { c: string | number } | undefined;
    return Number(row?.c ?? 0);
  }
  const row = db.sqlite!.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as
    | { c: number }
    | undefined;
  return Number(row?.c ?? 0);
}

export interface DropUseless20261211Options {
  /** 显式放行删表（测试/运维脚本用）；缺省读环境变量与导出记录。 */
  allowDrop?: boolean;
  /** 导出记录路径；缺省读 NAVHUB_NEWS_ITEMS_EXPORT_RECORD。 */
  exportRecordPath?: string;
  env?: Record<string, string | undefined>;
  warn?: (message: string) => void;
}

interface ExportRecord {
  kind?: unknown;
  tables?: Record<string, { exists?: unknown; rowCount?: unknown } | undefined>;
}

/**
 * 导出记录是否覆盖当前行数：记录必须由 export-news-items.mjs 生成
 * （kind 校验），且每张待删表的记录行数 >= 当前行数——导出后又写入
 * 的行不在导出文件里，放行即丢，必须拒绝并要求重新导出。
 */
function exportRecordCovers(
  recordPath: string,
  currentRows: Record<string, number>,
  warn: (message: string) => void,
): boolean {
  let record: ExportRecord;
  try {
    record = JSON.parse(readFileSync(recordPath, "utf8")) as ExportRecord;
  } catch (err) {
    warn(
      `[drop-useless-20261211] 导出记录不可读（${recordPath}）：${err instanceof Error ? err.message : String(err)}，不放行删表`,
    );
    return false;
  }
  if (record.kind !== "news-items-export-record") {
    warn(`[drop-useless-20261211] 导出记录 kind 不符（${recordPath}），不放行删表`);
    return false;
  }
  for (const [table, rows] of Object.entries(currentRows)) {
    const recorded = record.tables?.[table]?.rowCount;
    if (typeof recorded !== "number" || recorded < rows) {
      warn(
        `[drop-useless-20261211] 导出记录未覆盖 ${table} 当前行数（记录 ${String(recorded)} < 当前 ${rows}），请重跑 scripts/export-news-items.mjs 后再部署`,
      );
      return false;
    }
  }
  return true;
}

export interface DropUseless20261211Result {
  newsItemsDropped: boolean;
  examFollowsDropped: boolean;
  examSprintCollectionDeleted: boolean;
  /** true = 有行待删但无放行，删表已跳过，迁移台账不得记账。 */
  dropDeferred: boolean;
  /** 删表前行数；表不存在为 null。 */
  newsItemsRows: number | null;
  examFollowsRows: number | null;
}

/**
 * 执行 20261211 无用功能删表迁移。幂等：表/合集不存在时对应项为 false、
 * 不抛错。有行无放行时 dropDeferred=true 且表原样保留。
 */
export async function dropUseless20261211(
  db: Db,
  options: DropUseless20261211Options = {},
): Promise<DropUseless20261211Result> {
  const env = options.env ?? process.env;
  const warn = options.warn ?? ((message: string) => console.warn(message));

  const newsExists = await tableExists(db, "news_items");
  const examExists = await tableExists(db, "exam_follows");
  const newsItemsRows = newsExists ? await tableRowCount(db, "news_items") : null;
  const examFollowsRows = examExists ? await tableRowCount(db, "exam_follows") : null;

  const rowsAtRisk: Record<string, number> = {};
  if (newsItemsRows !== null && newsItemsRows > 0) rowsAtRisk.news_items = newsItemsRows;
  if (examFollowsRows !== null && examFollowsRows > 0) rowsAtRisk.exam_follows = examFollowsRows;

  let allowed = options.allowDrop === true;
  if (!allowed && Object.keys(rowsAtRisk).length > 0) {
    const flag = (env[ALLOW_DROP_ENV] ?? "").trim().toLowerCase();
    allowed = flag === "1" || flag === "true" || flag === "yes";
    if (!allowed) {
      const recordPath = options.exportRecordPath ?? env[EXPORT_RECORD_ENV];
      if (recordPath) allowed = exportRecordCovers(recordPath, rowsAtRisk, warn);
    }
  }

  const dropDeferred = Object.keys(rowsAtRisk).length > 0 && !allowed;
  if (dropDeferred) {
    warn(
      `[drop-useless-20261211] 守卫拦截删表：${Object.entries(rowsAtRisk)
        .map(([t, n]) => `${t} 有 ${n} 行`)
        .join("、")}，且无导出记录/显式开关。表已保留，迁移未记账。` +
        `放行二选一：先跑 node scripts/export-news-items.mjs 并设 ${EXPORT_RECORD_ENV}=<导出记录路径>，` +
        `或明确接受删表设 ${ALLOW_DROP_ENV}=1，然后重启服务。`,
    );
  }

  let newsItemsDropped = false;
  let examFollowsDropped = false;
  if (!dropDeferred) {
    newsItemsDropped = newsExists;
    await execSql(db, "DROP TABLE IF EXISTS news_items");
    examFollowsDropped = examExists;
    await execSql(db, "DROP TABLE IF EXISTS exam_follows");
  }

  // exam-sprint 合集：先删站位行再删合集行。collections 表在所有部署都存在
  // （driver DDL 建），但仍按存在性守卫，避免极端裸库下整迁移失败。
  let examSprintCollectionDeleted = false;
  if (await tableExists(db, "collections")) {
    if (await tableExists(db, "collection_items")) {
      await execSql(
        db,
        "DELETE FROM collection_items WHERE collection_id IN (SELECT id FROM collections WHERE slug = 'exam-sprint')",
      );
    }
    if (db.dialect === "pg") {
      const res = await db.pg!.query("DELETE FROM collections WHERE slug = 'exam-sprint'");
      examSprintCollectionDeleted = Number(res.rowCount ?? 0) > 0;
    } else {
      const info = db.sqlite!.prepare("DELETE FROM collections WHERE slug = 'exam-sprint'").run() as { changes?: number };
      examSprintCollectionDeleted = (info.changes ?? 0) > 0;
    }
  }

  return {
    newsItemsDropped,
    examFollowsDropped,
    examSprintCollectionDeleted,
    dropDeferred,
    newsItemsRows,
    examFollowsRows,
  };
}
