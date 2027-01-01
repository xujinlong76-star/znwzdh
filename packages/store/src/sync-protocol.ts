import { buildKeysetPredicate, encodeKeysetCursor, parseKeysetCursor, type KeysetKey, type KeysetValue } from "./keyset.ts";

/**
 * 两域同步（收藏/追剧）共享协议件（P1-3 线2：3c 钳制 + 3d 分页）。
 *
 * 3c 时间戳钳制：客户端 op 时间戳一律钳到 [now−30d, now+5min] 再参与 LWW。
 * 为什么钳制而不是拒绝：一条脏 op 若整批 400，客户端会无限重放同一批、
 * 水位永远推不动（与 favorites.ts 文件夹降级口径同理）。钳制后相对序可能
 * 与客户端意图微偏，但行不被毒化：未来 at 原样落库会让该行 updated_at
 * 顶到未来，LWW 永久拒绝一切真实后续 op，水位 MAX(updated_at) 同步被顶。
 * 下限同理兜底：远古/负值时间戳钳到 now−30d 后仍可对空行/更旧行生效
 * （离线长队列不丢数据），只是赢不了 30 天内的真实编辑——这是有意取舍。
 * 平局口径：钳制会把不同到达时刻的未来 at 压到同一 now+5min 值，两域
 * LWW 比较须按 (at, 到达序) 判——同 at 后到胜出（at < 存量才跳过），
 * 否则同毫秒到达的真实后续 op 会被误判旧而吞掉。
 *
 * 本模块是钳制口径的唯一事实源：CRDT op.timestamp 的同型钳制（线3）
 * 复用 clampOpTimestamp，不要在别处复制窗口常量。
 */
export const OP_TIME_PAST_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const OP_TIME_FUTURE_SKEW_MS = 5 * 60 * 1000;

/**
 * 把客户端断言的时间戳钳进 [now−30d, now+5min]。
 *
 * - 有限数：截断取整后钳制；被移动时 clamped=true（调用方计数申报，
 *   响应 clampedOps 让客户端据此校时）。
 * - 缺省/非有限数：按服务端 now（沿用既有「缺省为服务端 now」口径），
 *   不计 clamped——客户端没有断言时间，无从「钳制」。
 */
export function clampOpTimestamp(value: unknown, now: number): { value: number; clamped: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { value: now, clamped: false };
  }
  const t = Math.trunc(value);
  const lo = now - OP_TIME_PAST_WINDOW_MS;
  const hi = now + OP_TIME_FUTURE_SKEW_MS;
  if (t < lo) return { value: lo, clamped: true };
  if (t > hi) return { value: hi, clamped: true };
  return { value: t, clamped: false };
}

/**
 * 3d 增量分页：limit + (updated_at, id) 复合游标。
 *
 * 为什么复合游标：同 updated_at 多行时只用 updated_at 做游标会漏行
 * （下一页 `updated_at > 页尾` 跳过同毫秒的剩余行）。排序键
 * (updated_at ASC, id ASC) 与谓词逐项一致（keyset.ts 的硬性要求）。
 *
 * 兼容口径：调用方不传分页参数 = 旧协议全量返回（hasMore=false），
 * 行为与分页上线前一致；传了 limit 或 cursor 才进入分页模式。
 * 分页模式下 version 语义：hasMore 时为本页末行 updated_at（只是进度
 * 指示，客户端不得据此推进持久游标）；末页（hasMore=false）为全量
 * 水位 MAX(updated_at)，客户端只在末页回写 since。续拉只认 nextCursor。
 */
/**
 * 归一化客户端增量游标 since（两域 list*Since 入口共用）。
 *
 * 路由层 since 只过 z.number()：小数、超大值原样进 SQL 与 bigint 列
 * updated_at 比较，PG 侧可抛 22P02/22003 整请求 500，客户端重试永远
 * 撞同一个游标、同步永久卡死。未来 since 更毒：version 取
 * Math.max(MAX(updated_at), since) 会把水位顶到未来，客户端回写后
 * 永久漏拉真实更新，且无自愈路径。
 *
 * 口径（归一化不拒绝，同 3c 钳制理由）：
 * - 非有限数 / ≤0：0（全量拉取）。
 * - 有限数：截断取整（updated_at 为整数毫秒，小数无语义）。
 * - 超过 now+5min（与 op 钳制同一未来窗，合法水位不可能超过它）：
 *   判定游标已毒化，重置 0 全量重拉自愈；不能钳到 now+5min——
 *   version 仍停在未来，毒化续存。合法时钟偏移内的水位不受影响。
 */
export function normalizeSyncSince(value: unknown, now: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  const t = Math.trunc(value);
  return t > now + OP_TIME_FUTURE_SKEW_MS ? 0 : t;
}

export interface SyncPageRequest {
  limit?: number;
  cursor?: string;
}

export interface SyncPageMeta {
  hasMore: boolean;
  nextCursor: string | null;
}

export const SYNC_PAGE_DEFAULT_LIMIT = 1000;
export const SYNC_PAGE_MAX_LIMIT = 5000;

const SYNC_PAGE_KEYS: ReadonlyArray<KeysetKey> = [
  { column: "updated_at", direction: "ASC" },
  { column: "id", direction: "ASC" },
];

interface NormalizedSyncPage {
  limit: number;
  cursorValues?: KeysetValue[];
}

/**
 * 归一化分页请求：undefined（旧协议）返回 null；
 * cursor 解不出/键数不对时 parseKeysetCursor 抛 InvalidKeysetCursorError，
 * 路由层据此回 400（不要冒泡成 500）。
 */
function normalizeSyncPage(page?: SyncPageRequest): NormalizedSyncPage | null {
  if (page === undefined) return null;
  const rawLimit = typeof page.limit === "number" && Number.isFinite(page.limit) ? Math.trunc(page.limit) : SYNC_PAGE_DEFAULT_LIMIT;
  const limit = Math.min(Math.max(rawLimit, 1), SYNC_PAGE_MAX_LIMIT);
  const cursorValues = parseKeysetCursor(page.cursor, SYNC_PAGE_KEYS.length);
  return { limit, cursorValues };
}

export interface SyncPageRows {
  rows: Array<Record<string, unknown>>;
  meta: SyncPageMeta;
  /** 本页末行 updated_at（空页为 null）；分页模式 hasMore 时即 version */
  pageEndUpdatedAt: number | null;
}

/**
 * 两域共用的增量拉取查询：updated_at > since（含墓碑），
 * 按 (updated_at, id) 升序。table 只允许两域模块传入的字面量表名。
 *
 * 分页模式多取一行（limit+1）判 hasMore，不做 COUNT 全表扫描。
 */
export async function fetchSyncPageRows(
  raw: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>,
  table: "favorites" | "watch_entries",
  userId: string,
  since: number,
  page?: SyncPageRequest,
): Promise<SyncPageRows> {
  const normalized = normalizeSyncPage(page);
  let sql = `SELECT * FROM ${table} WHERE user_id = ? AND updated_at > ?`;
  const params: unknown[] = [userId, since];
  if (normalized?.cursorValues) {
    const predicate = buildKeysetPredicate(SYNC_PAGE_KEYS, normalized.cursorValues);
    if (!predicate) throw new Error("同步分页游标谓词生成失败");
    sql += ` AND ${predicate.sql}`;
    params.push(...predicate.params);
  }
  sql += " ORDER BY updated_at ASC, id ASC";
  if (normalized) {
    sql += " LIMIT ?";
    params.push(normalized.limit + 1);
  }
  const fetched = await raw(sql, params);
  if (!normalized) {
    return { rows: fetched, meta: { hasMore: false, nextCursor: null }, pageEndUpdatedAt: null };
  }
  const hasMore = fetched.length > normalized.limit;
  const rows = hasMore ? fetched.slice(0, normalized.limit) : fetched;
  const last = rows[rows.length - 1];
  const pageEndUpdatedAt = last ? Number(last.updated_at ?? 0) : null;
  return {
    rows,
    meta: {
      hasMore,
      nextCursor: hasMore && last ? encodeKeysetCursor([Number(last.updated_at ?? 0), String(last.id ?? "")]) : null,
    },
    pageEndUpdatedAt,
  };
}
