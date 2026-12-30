/**
 * 轻量搜索量测聚合器（进程内存滚动 7 日 UTC 桶，零 DB 迁移、零 IP 明细留存）。
 *
 * 隐私边界：
 *   - 访客标识（client IP 或可信匿名/登录 ID）在入口立即经「当日盐 HMAC-SHA256」截断为
 *     16 位十六进制摘要；原始 IP 绝不入桶、不写盘、不入日志、不进响应体。
 *   - 响应体只返回聚合计数（uvCount / searchCount / zeroResultCount / zeroResultRate）、
 *     热门词与零结果词，绝不暴露 UV 哈希值本身。
 *   - 单日桶带 UV 与词条容量上限，避免 2C/1.75G 服务器在爬虫洪峰下内存无界增长。
 *   - telemetryEnabled=false 的请求完全跳过记账（尊重用户遥测退出偏好）。
 *
 * 定位说明：本模块提供低开销、零写放大的即时量测读数（进程重启归零）；
 * 持久化历史趋势仍由 events 表与 `/api/admin/dashboard/search-ai` 承担。
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';

export const DEFAULT_RETENTION_DAYS = 7;
export const DEFAULT_MAX_UV_PER_DAY = 50_000;
export const DEFAULT_MAX_QUERIES_PER_DAY = 500;
const MAX_QUERY_LEN = 48;
const QUERY_SHAPE_REJECT_RE = /[<>{}[\]|\\`^"']|:\/\/|(?:^|\s)www\.|^[@#]|^(.)\1{2,}|不存在|测试词/i;
const PURE_SYMBOL_RE = /^[\p{P}\p{S}\s]+$/u;
const PURE_SHORT_DIGITS_RE = /^\d{1,3}$/;

export interface SearchMeasurementOptions {
  secret?: string;
  retentionDays?: number;
  maxUvPerDay?: number;
  maxQueriesPerDay?: number;
}

export interface SearchMeasurementRecordInput {
  query: string;
  exactZero: boolean;
  keywordZero: boolean;
  visitorKey?: string | undefined;
  telemetryEnabled?: boolean | undefined;
  now?: number | undefined;
}

interface QueryCounter {
  display: string;
  count: number;
  lastAt: number;
}

interface DayBucket {
  day: string;
  searchCount: number;
  exactZeroResultCount: number;
  keywordZeroResultCount: number;
  uvHashes: Set<string>;
  uvCapped: boolean;
  queries: Map<string, QueryCounter>;
  zeroQueries: Map<string, QueryCounter>;
  queriesCapped: boolean;
}

function utcDayOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function normalizeQueryForBoard(raw: string): string | null {
  const q = raw.trim().replace(/\s+/g, ' ');
  if (q.length < 2 || q.length > MAX_QUERY_LEN) return null;
  if (PURE_SYMBOL_RE.test(q) || PURE_SHORT_DIGITS_RE.test(q)) return null;
  if (QUERY_SHAPE_REJECT_RE.test(q)) return null;
  return q;
}

function bumpMap(
  map: Map<string, QueryCounter>,
  display: string,
  nowMs: number,
  cap: number,
): boolean {
  const key = display.toLowerCase();
  const prev = map.get(key);
  if (prev) {
    prev.count += 1;
    if (nowMs > prev.lastAt) prev.lastAt = nowMs;
    return false;
  }
  if (map.size >= cap) return true;
  map.set(key, { display, count: 1, lastAt: nowMs });
  return false;
}

export function createSearchMeasurement(options: SearchMeasurementOptions = {}) {
  const baseSecret =
    (options.secret && options.secret.length >= 8 ? options.secret : null) ??
    (process.env.NAVHUB_MEASUREMENT_SECRET?.trim() ||
      process.env.NAVHUB_SESSION_SECRET?.trim() ||
      randomBytes(32).toString('hex'));
  const retentionDays = Math.max(1, Math.min(31, Math.floor(options.retentionDays ?? DEFAULT_RETENTION_DAYS)));
  const maxUvPerDay = Math.max(1, Math.floor(options.maxUvPerDay ?? DEFAULT_MAX_UV_PER_DAY));
  const maxQueriesPerDay = Math.max(1, Math.floor(options.maxQueriesPerDay ?? DEFAULT_MAX_QUERIES_PER_DAY));

  const buckets = new Map<string, DayBucket>();
  const saltCache = new Map<string, Buffer>();

  function dailySalt(utcDay: string): Buffer {
    let salt = saltCache.get(utcDay);
    if (!salt) {
      salt = createHash('sha256').update(`${baseSecret}:${utcDay}`).digest();
      saltCache.set(utcDay, salt);
    }
    return salt;
  }

  function hashVisitorForDay(visitorKey: string, utcDay: string): string {
    return createHmac('sha256', dailySalt(utcDay))
      .update(visitorKey)
      .digest('hex')
      .slice(0, 16);
  }

  function pruneOldBuckets(nowMs: number): void {
    const cutoffMs = Date.parse(`${utcDayOf(nowMs)}T00:00:00Z`) - (retentionDays - 1) * 86_400_000;
    const cutoffDay = utcDayOf(cutoffMs);
    for (const day of buckets.keys()) {
      if (day < cutoffDay) {
        buckets.delete(day);
        saltCache.delete(day);
      }
    }
  }

  function getOrCreateBucket(day: string): DayBucket {
    let b = buckets.get(day);
    if (!b) {
      b = {
        day,
        searchCount: 0,
        exactZeroResultCount: 0,
        keywordZeroResultCount: 0,
        uvHashes: new Set(),
        uvCapped: false,
        queries: new Map(),
        zeroQueries: new Map(),
        queriesCapped: false,
      };
      buckets.set(day, b);
    }
    return b;
  }

  function record(input: SearchMeasurementRecordInput): void {
    if (input.telemetryEnabled === false) return;
    const nowMs = input.now ?? Date.now();
    pruneOldBuckets(nowMs);
    const day = utcDayOf(nowMs);
    const bucket = getOrCreateBucket(day);

    bucket.searchCount += 1;
    if (input.exactZero) bucket.exactZeroResultCount += 1;
    if (input.keywordZero) bucket.keywordZeroResultCount += 1;

    const rawVisitor = typeof input.visitorKey === 'string' ? input.visitorKey.trim() : '';
    if (rawVisitor) {
      const digest = hashVisitorForDay(rawVisitor, day);
      if (bucket.uvHashes.has(digest)) {
        // 已计入当日去重 UV
      } else if (bucket.uvHashes.size < maxUvPerDay) {
        bucket.uvHashes.add(digest);
      } else {
        bucket.uvCapped = true;
      }
    }

    const cleanQuery = normalizeQueryForBoard(input.query);
    if (cleanQuery) {
      if (bumpMap(bucket.queries, cleanQuery, nowMs, maxQueriesPerDay)) {
        bucket.queriesCapped = true;
      }
      if (input.exactZero || input.keywordZero) {
        if (bumpMap(bucket.zeroQueries, cleanQuery, nowMs, maxQueriesPerDay)) {
          bucket.queriesCapped = true;
        }
      }
    }
  }

  function summary(days = 1, nowMs = Date.now(), limit = 20) {
    pruneOldBuckets(nowMs);
    const winDays = Math.max(1, Math.min(retentionDays, Math.floor(days)));
    const topLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const cutoffMs = Date.parse(`${utcDayOf(nowMs)}T00:00:00Z`) - (winDays - 1) * 86_400_000;
    const cutoffDay = utcDayOf(cutoffMs);
    const today = utcDayOf(nowMs);

    const daily: Array<{
      day: string;
      searchCount: number;
      exactZeroResultCount: number;
      keywordZeroResultCount: number;
      zeroResultRate: number | null;
      uvCount: number;
      uvCapped: boolean;
      queriesCapped: boolean;
    }> = [];
    const mergedQueries = new Map<string, QueryCounter>();
    const mergedZero = new Map<string, QueryCounter>();
    let searchCount = 0;
    let exactZeroResultCount = 0;
    let keywordZeroResultCount = 0;
    let uvSumByDay = 0;

    const sortedDays = [...buckets.keys()]
      .filter((d) => d >= cutoffDay && d <= today)
      .sort()
      .reverse();

    for (const d of sortedDays) {
      const b = buckets.get(d)!;
      searchCount += b.searchCount;
      exactZeroResultCount += b.exactZeroResultCount;
      keywordZeroResultCount += b.keywordZeroResultCount;
      uvSumByDay += b.uvHashes.size;
      daily.push({
        day: d,
        searchCount: b.searchCount,
        exactZeroResultCount: b.exactZeroResultCount,
        keywordZeroResultCount: b.keywordZeroResultCount,
        zeroResultRate: b.searchCount > 0 ? Number((b.exactZeroResultCount / b.searchCount).toFixed(4)) : null,
        uvCount: b.uvHashes.size,
        uvCapped: b.uvCapped,
        queriesCapped: b.queriesCapped,
      });
      for (const [k, v] of b.queries.entries()) {
        const prev = mergedQueries.get(k);
        if (!prev) mergedQueries.set(k, { ...v });
        else {
          prev.count += v.count;
          if (v.lastAt > prev.lastAt) prev.lastAt = v.lastAt;
        }
      }
      for (const [k, v] of b.zeroQueries.entries()) {
        const prev = mergedZero.get(k);
        if (!prev) mergedZero.set(k, { ...v });
        else {
          prev.count += v.count;
          if (v.lastAt > prev.lastAt) prev.lastAt = v.lastAt;
        }
      }
    }

    const toBoard = (m: Map<string, QueryCounter>) =>
      [...m.values()]
        .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.display.localeCompare(b.display))
        .slice(0, topLimit)
        .map((x) => ({ query: x.display, count: x.count, lastAt: x.lastAt }));

    return {
      ok: true as const,
      storage: 'memory-rolling-utc' as const,
      days: winDays,
      retentionDays,
      privacy: {
        storesRawIp: false as const,
        uvMethod: 'daily-salted-hmac-sha256-16hex' as const,
      },
      totals: {
        searchCount,
        exactZeroResultCount,
        keywordZeroResultCount,
        zeroResultRate: searchCount > 0 ? Number((exactZeroResultCount / searchCount).toFixed(4)) : null,
        keywordZeroResultRate: searchCount > 0 ? Number((keywordZeroResultCount / searchCount).toFixed(4)) : null,
        uvSumByDay,
      },
      daily,
      topQueries: toBoard(mergedQueries),
      zeroResultQueries: toBoard(mergedZero),
    };
  }

  return { record, summary, hashVisitorForDay };
}

let singleton = createSearchMeasurement();

export function recordSearchMeasurement(input: SearchMeasurementRecordInput): void {
  singleton.record(input);
}

export function getSearchMeasurementSummary(days = 1, nowMs?: number, limit = 20) {
  return singleton.summary(days, nowMs, limit);
}

export function resetSearchMeasurementForTests(): void {
  singleton = createSearchMeasurement();
}
