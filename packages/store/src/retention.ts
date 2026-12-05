/**
 * 数据保留（TTL / 归档）：给 `events` 与 `audit_logs` 这两张只增不删的表做自动清理。
 *
 * 为什么单独抽一个模块：
 *   - 两张表的行为事件与管理审计日志会随时间线性增长，是磁盘增长的主要来源
 *     （运维手册 wiki/11 §6）；此前只能靠备份 + 人工归档。
 *   - driver 层已有 SQLite / PostgreSQL 两套方言，如果在这里写死 SQL 就要维护两份。
 *     改为由调用方注入 {@link RetentionAdapter}（占位符风格 + 执行方式），
 *     核心逻辑保持方言无关，也因此可以用假 adapter 做单测。
 *
 * 清理策略：
 *   - **先归档后删除**：每一行在被 DELETE 之前先交给 archive 回调落盘。
 *     归档抛错会中断整个流程，不会留下"已删未归档"的窗口。
 *   - **小批量删除**：每批 SELECT 出 N 行再按主键 `IN (...)` 删除。
 *     直接 `DELETE WHERE created_at < ?` 在百万行表上是一个长事务，SQLite 会锁库、
 *     PG 会让 autovacuum 追不上；分批把锁的粒度切碎。
 *   - **默认 dry-run**：不显式传 `dryRun: false` 只统计不删除，避免误操作删库。
 */

/**
 * 支持保留策略的表。白名单也是 SQL 拼接的安全边界（见 assertTable）。
 *
 * 入选条件：必须有 `id` 主键与毫秒时间戳列（分批与游标都依赖这两列）。
 * 时间列默认 `created_at`；列口径不同的表用 `timeColumn` 声明
 * （`health_checks` 是 `checked_at`），时间列名也走字面量联合类型，
 * 不接受运行时注入。
 */
export type RetentionTable =
  | "events"
  | "audit_logs"
  | "search_history"
  | "site_archives"
  | "health_checks";

const TABLES: readonly RetentionTable[] = [
  "events",
  "audit_logs",
  "search_history",
  "site_archives",
  "health_checks",
];

/** 允许进 SQL 的时间列（白名单内的表至少有其中一列） */
export type RetentionTimeColumn = "created_at" | "checked_at";

const TIME_COLUMNS: readonly RetentionTimeColumn[] = ["created_at", "checked_at"];

/** 行数据（列名 → 值），由 adapter 原样返回。 */
export type RetentionRow = Record<string, unknown>;

export interface RetentionAdapter {
  /**
   * 返回第 `i` 个（从 1 开始）参数的占位符。
   * SQLite 恒为 `?`，PostgreSQL 为 `$1` / `$2` ……
   */
  placeholder(i: number): string;
  /** 查询，返回行数组。 */
  select(sql: string, params: readonly unknown[]): RetentionRow[] | Promise<RetentionRow[]>;
  /** 执行写操作，返回受影响行数。 */
  execute(sql: string, params: readonly unknown[]): number | Promise<number>;
  /**
   * 可选事务：把回调内的读写放进同一事务。
   *
   * 目前只有 rollup 使用（"写聚合 + 删明细"按天原子化）。清理模式刻意不用 ——
   * 它靠小批量删除切碎锁粒度，包进一个大事务会适得其反。
   * PostgreSQL 实现必须用 SERIALIZABLE（或等价锁表），否则幻行可能在聚合后插入并被删除。
   */
  transaction?<T>(fn: () => Promise<T>): Promise<T>;
}

export interface RetentionTarget {
  table: RetentionTable;
  /** 保留天数：时间列早于 `now - keepDays` 的行才会被清理。 */
  keepDays: number;
  /**
   * 时间列，默认 `created_at`。
   * `health_checks` 的时间口径是 `checked_at`（巡检产物没有 created_at），
   * 硬补一列再回填百万行得不偿失，这里按列名参数化，列名仍是编译期字面量。
   */
  timeColumn?: RetentionTimeColumn;
}

export interface RetentionOptions {
  /** 要处理的表与保留天数。 */
  targets: RetentionTarget[];
  /** 基准时间（毫秒），默认 Date.now()。测试里注入固定值。 */
  now?: number;
  /** 每批取多少行，默认 1000。 */
  batchSize?: number;
  /**
   * 单表最多扫描多少行后停手（不含删除），默认无限制。
   * dry-run 时扫全表可能很慢，用它做探测上限。
   */
  maxScan?: number;
  /** 默认 true（只统计不删除）。传 false 才真正删除。 */
  dryRun?: boolean;
  /** 归档回调：在删除之前对该行调用一次。 */
  archive?: (table: RetentionTable, row: RetentionRow) => void;
  /** 每批结束回调，用于打日志。 */
  onBatch?: (info: { table: RetentionTable; batch: number; scanned: number; deleted: number }) => void;
}

export interface RetentionTableResult {
  table: RetentionTable;
  keepDays: number;
  /** 实际使用的截止时间（毫秒）；严格小于它的行才清理。 */
  cutoff: number;
  scanned: number;
  deleted: number;
  archived: number;
  batches: number;
  /** 是否因达到 maxScan 提前收尾（不表示表里已经没有更旧的数据了）。 */
  truncated: boolean;
}

export interface RetentionResult {
  startedAt: number;
  dryRun: boolean;
  batchSize: number;
  tables: RetentionTableResult[];
}

const DAY_MS = 86_400_000;

// 表名会拼进 SQL，必须是白名单常量；非法表名直接抛错
function assertTable(table: string): asserts table is RetentionTable {
  // 表名会拼进 SQL，必须是白名单里的常量，绝不接受外部输入的其他值。
  if (!TABLES.includes(table as RetentionTable)) {
    throw new Error(`不支持的保留目标表: ${table}（仅支持 ${TABLES.join(" / ")}）`);
  }
}

/**
 * 按保留期清理/归档过期数据。
 *
 * @returns 每张表的扫描/删除/归档统计。dryRun 时 deleted 恒为 0，
 *   scanned 是真实命中量、archived 是「真跑会归档多少行」的预计量 —— 预览阶段
 *   不会调用 archive 回调，因此不会在归档目录里留下没被删除的行。
 */
export async function runRetention(
  adapter: RetentionAdapter,
  options: RetentionOptions,
): Promise<RetentionResult> {
  const now = options.now ?? Date.now();
  const dryRun = options.dryRun ?? true;
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? 1000));
  const maxScan = options.maxScan ?? Number.POSITIVE_INFINITY;
  const tables: RetentionTableResult[] = [];

  for (const target of options.targets) {
    assertTable(target.table);
    if (!(target.keepDays > 0)) {
      throw new Error(`保留天数必须为正数，收到 keepDays=${target.keepDays}（table=${target.table}）`);
    }
    // 时间列名会拼进 SQL：只接受白名单字面量（运行时防线，类型层已约束）
    const timeColumn = target.timeColumn ?? "created_at";
    if (!TIME_COLUMNS.includes(timeColumn)) {
      throw new Error(`不支持的保留时间列: ${timeColumn}（仅支持 ${TIME_COLUMNS.join(" / ")}）`);
    }
    const cutoff = now - target.keepDays * DAY_MS;

    const result: RetentionTableResult = {
      table: target.table,
      keepDays: target.keepDays,
      cutoff,
      scanned: 0,
      deleted: 0,
      archived: 0,
      batches: 0,
      truncated: false,
    };

    // 先主键排序再取，保证同一批的 id 连续可读、重复执行时行为稳定
    // dry-run 用 id 游标推进：它不删行，而 SELECT 本身没有 offset，
    // 不加游标时每轮取到的是**同一批**——scanned/archived 按批次重复累加
    // （真实 5 行能报成几万，直到撞上 --max-scan 才停），
    // 更糟的是 archive 回调会把同一批行反复写进冷归档文件，
    // 下一次真删时再归档一遍 → 归档里出现重复行。
    // apply 模式不需要游标：DELETE 本身就是推进。
    let afterId: number | string | null = null;
    for (;;) {
      const remaining = maxScan - result.scanned;
      if (remaining <= 0) {
        result.truncated = true;
        break;
      }
      const take = Math.min(batchSize, remaining);
      const cursorOn = dryRun && afterId !== null;
      const rows = await adapter.select(
        `SELECT * FROM ${target.table} WHERE ${timeColumn} < ${adapter.placeholder(1)}` +
          (cursorOn ? ` AND id > ${adapter.placeholder(2)}` : "") +
          ` ORDER BY id LIMIT ${take}`,
        cursorOn ? [cutoff, afterId] : [cutoff],
      );
      if (!rows.length) break;
      if (dryRun) afterId = rows[rows.length - 1]!.id as number | string;

      result.batches++;
      result.scanned += rows.length;

      if (dryRun) {
        // 预览不产出任何文件：archived 记的是"真跑会归档多少行"
        result.archived += rows.length;
      } else {
        for (const row of rows) {
          options.archive?.(target.table, row);
          result.archived++;
        }
      }

      let deleted = 0;
      if (!dryRun) {
        const ids = rows.map((r) => r.id);
        deleted = await adapter.execute(
          `DELETE FROM ${target.table} WHERE id IN (${ids.map((_, i) => adapter.placeholder(i + 1)).join(", ")})`,
          ids,
        );
        result.deleted += deleted;
      }

      options.onBatch?.({ table: target.table, batch: result.batches, scanned: result.scanned, deleted });

      // 取不满一批说明已经没有更旧的行了（若只是刚好凑满 batchSize，下一轮返回空会终止）
      if (rows.length < take) break;
      // 归档回调不抛错、删除也没删掉任何行时立刻退出，避免在不变的数据上空转
      if (!dryRun && deleted === 0) break;
    }

    tables.push(result);
  }

  return { startedAt: now, dryRun, batchSize, tables };
}

/**
 * 默认保留策略：行为事件 180 天、审计日志 365 天（审计要留得比行为事件久）。
 *
 * 搜索历史同样是个人行为数据，按 180 天清理；离线归档是整页 HTML（单行最大），
 * 保留 365 天。健康巡检是巡检任务的原始产物（每站点 × 每轮巡检一行），
 * 是增长最快的附加型表，按 checked_at 保留 180 天 —— 巡检判定只回看
 * 最近连续失败计数（HEALTH_FAIL_THRESHOLD 轮），180 天远超判定窗口。
 * 以上都必须由人显式执行删除（任务侧 cleanup 只做 dry-run）。
 */
export const DEFAULT_RETENTION_TARGETS: RetentionTarget[] = [
  { table: "events", keepDays: 180 },
  { table: "audit_logs", keepDays: 365 },
  { table: "search_history", keepDays: 180 },
  { table: "site_archives", keepDays: 365 },
  { table: "health_checks", keepDays: 180, timeColumn: "checked_at" },
];
