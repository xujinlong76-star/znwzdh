/**
 * 轻量搜索量测核心模块（零迁移、复用既有 events 表）：
 * - 日盐 HMAC-SHA256 匿名 UV 哈希（UTC 日桶轮换；原始 IP 仅在调用栈内参与一次 HMAC 后即丢弃，绝不落库/入日志/出响应）
 * - 聚合统计：总搜索次数、零结果次数、零结果率、日均/分日 UV（daily-sum 口径）、Top 零结果词、Top 搜索词
 * - 隐私约束：绝不返回 IP、identity 或 uvHash 原值；meta 仅保留白名单字段。
 */
import { createHmac, randomBytes } from "node:crypto";

const MAX_QUERY_LEN = 80;
export const MAX_SEARCH_TELEMETRY_ROWS = 20_000;

/** 若既未配 NAVHUB_SEARCH_TELEMETRY_SALT 也未配 identitySecret，使用进程级随机密钥（重启轮换，绝不用硬编码常量） */
const EPHEMERAL_SECRET = randomBytes(32);

export interface SearchTelemetryRow {
  kind: string;
  query: string | null;
  meta: string | Record<string, unknown> | null;
  created_at: number;
}

export interface SearchTelemetryMeta {
  uvDay: string;
  uvHash?: string;
  zeroResult: boolean;
}

export interface DailySearchTelemetry {
  day: string;
  searches: number;
  zeroResults: number;
  zeroResultRate: number;
  uv: number;
}

export interface SearchTelemetrySummary {
  days: number;
  since: number;
  totalSearches: number;
  zeroResultCount: number;
  zeroResultRate: number;
  uvCount: number;
  uvCoveredSearches: number;
  truncated: boolean;
  daily: DailySearchTelemetry[];
  topZeroResults: Array<{ query: string; count: number; uv: number; lastAt: number }>;
  topQueries: Array<{ query: string; count: number; uv: number }>;
  privacy: {
    uvMethod: "daily-salted-hmac-sha256";
    uvScope: "daily-sum";
    storesIp: false;
    exposesHashes: false;
    exposesIdentity: false;
  };
}

/** 取 UTC 日桶键 `YYYY-MM-DD`。 */
export function utcDayKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * 解析搜索量测密钥：优先专用环境变量，其次实例身份签名密钥，最后进程级 CSPRNG 随机值。
 * 绝不使用硬编码常量盐，防止低熵 IPv4 被彩虹表反查。
 */
export function resolveSearchTelemetrySecret(
  identitySecret?: string | null,
  env: Record<string, string | undefined> = process.env,
): string | Buffer {
  const dedicated = env.NAVHUB_SEARCH_TELEMETRY_SALT?.trim();
  if (dedicated) return dedicated;
  const fallback = identitySecret?.trim();
  if (fallback) return fallback;
  return EPHEMERAL_SECRET;
}

/** 按日桶派生独立盐：跨天哈希不可关联，昨日哈希无法跨天追踪同一访客。 */
export function deriveDailySalt(dayKey: string, baseSecret: string | Buffer): Buffer {
  return createHmac("sha256", baseSecret)
    .update(`navhub:search-uv-salt:v1:${dayKey}`)
    .digest();
}

/**
 * 计算日盐 UV 哈希（24 位小写十六进制 / 96 bit）。
 * 输入 `rawVisitorKey` 为临时内存值（优先已授权 identity，否则 req.ip），函数只返回不可逆截断 HMAC。
 */
export function hashDailyUv(
  dayKey: string,
  rawVisitorKey: string | null | undefined,
  baseSecret: string | Buffer,
): string | null {
  if (typeof rawVisitorKey !== "string") return null;
  const trimmed = rawVisitorKey.trim();
  if (!trimmed) return null;
  const salt = deriveDailySalt(dayKey, baseSecret);
  return createHmac("sha256", salt).update(trimmed).digest("hex").slice(0, 24);
}

/** 严格白名单构造写入 events.meta 的搜索量测字段：永不写入 ip / clientIp / remoteAddress / identity。 */
export function buildSearchTelemetryMeta(input: {
  dayKey: string;
  uvHash: string | null;
  zeroResult: boolean;
}): SearchTelemetryMeta {
  const meta: SearchTelemetryMeta = {
    uvDay: input.dayKey,
    zeroResult: Boolean(input.zeroResult),
  };
  if (input.uvHash && /^[0-9a-f]{24}$/.test(input.uvHash)) {
    meta.uvHash = input.uvHash;
  }
  return meta;
}

function parseMeta(raw: SearchTelemetryRow["meta"]): { uvDay?: string; uvHash?: string } {
  if (!raw) return {};
  const obj = typeof raw === "string"
    ? (() => { try { return JSON.parse(raw) as unknown; } catch { return null; } })()
    : raw;
  if (!obj || typeof obj !== "object") return {};
  const rec = obj as Record<string, unknown>;
  const uvDay = typeof rec.uvDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rec.uvDay) ? rec.uvDay : undefined;
  const uvHash = typeof rec.uvHash === "string" && /^[0-9a-f]{24}$/.test(rec.uvHash) ? rec.uvHash : undefined;
  return { uvDay, uvHash };
}

function normalizeQueryLabel(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/\s+/g, " ").slice(0, MAX_QUERY_LEN);
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * 纯函数聚合搜索量测行（只统计 `search` 与 `zero_result` 两种事件）。
 * - `uvCount` 采用 `daily-sum` 口径（按日桶内唯一 `uvHash` 计数再跨日相加），
 *   绝不在日盐轮换语义下冒充跨日去重自然人 UV。
 * - `uvCoveredSearches` 如实披露携带 `uvHash` 的历史/新增检索占比。
 */
export function aggregateSearchTelemetry(
  rows: readonly SearchTelemetryRow[],
  options: { days: number; limit: number; nowMs?: number; truncated?: boolean },
): SearchTelemetrySummary {
  const days = Math.max(1, Math.min(90, Math.trunc(options.days)));
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit)));
  const nowMs = options.nowMs ?? Date.now();
  const since = nowMs - days * 86_400_000;

  const dailyBuckets = new Map<string, { searches: number; zeroResults: number; uvs: Set<string> }>();
  for (let i = days - 1; i >= 0; i--) {
    dailyBuckets.set(utcDayKey(nowMs - i * 86_400_000), { searches: 0, zeroResults: 0, uvs: new Set() });
  }

  const queryAgg = new Map<string, { query: string; count: number; uvs: Set<string> }>();
  const zeroAgg = new Map<string, { query: string; count: number; uvs: Set<string>; lastAt: number }>();
  let totalSearches = 0;
  let zeroResultCount = 0;
  let uvCoveredSearches = 0;

  for (const row of rows) {
    if (row.created_at < since) continue;
    const label = normalizeQueryLabel(row.query);
    if (!label) continue;
    const meta = parseMeta(row.meta);
    const day = meta.uvDay ?? utcDayKey(row.created_at);
    const bucket = dailyBuckets.get(day);
    const key = label.toLowerCase();

    if (row.kind === "search") {
      totalSearches++;
      if (bucket) {
        bucket.searches++;
        if (meta.uvHash) bucket.uvs.add(meta.uvHash);
      }
      if (meta.uvHash) uvCoveredSearches++;
      let entry = queryAgg.get(key);
      if (!entry) {
        entry = { query: label, count: 0, uvs: new Set() };
        queryAgg.set(key, entry);
      }
      entry.count++;
      if (meta.uvHash) entry.uvs.add(`${day}:${meta.uvHash}`);
    } else if (row.kind === "zero_result") {
      zeroResultCount++;
      if (bucket) {
        bucket.zeroResults++;
        if (meta.uvHash) bucket.uvs.add(meta.uvHash);
      }
      let entry = zeroAgg.get(key);
      if (!entry) {
        entry = { query: label, count: 0, uvs: new Set(), lastAt: row.created_at };
        zeroAgg.set(key, entry);
      }
      entry.count++;
      if (row.created_at > entry.lastAt) entry.lastAt = row.created_at;
      if (meta.uvHash) entry.uvs.add(`${day}:${meta.uvHash}`);
    }
  }

  const daily: DailySearchTelemetry[] = [...dailyBuckets.entries()].map(([day, b]) => ({
    day,
    searches: b.searches,
    zeroResults: b.zeroResults,
    zeroResultRate: b.searches > 0 ? round4(b.zeroResults / b.searches) : 0,
    uv: b.uvs.size,
  }));

  const uvCount = daily.reduce((sum, d) => sum + d.uv, 0);

  const topZeroResults = [...zeroAgg.values()]
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.query.localeCompare(b.query))
    .slice(0, limit)
    .map((e) => ({ query: e.query, count: e.count, uv: e.uvs.size, lastAt: e.lastAt }));

  const topQueries = [...queryAgg.values()]
    .sort((a, b) => b.count - a.count || a.query.localeCompare(b.query))
    .slice(0, limit)
    .map((e) => ({ query: e.query, count: e.count, uv: e.uvs.size }));

  return {
    days,
    since,
    totalSearches,
    zeroResultCount,
    zeroResultRate: totalSearches > 0 ? round4(zeroResultCount / totalSearches) : 0,
    uvCount,
    uvCoveredSearches,
    truncated: Boolean(options.truncated),
    daily,
    topZeroResults,
    topQueries,
    privacy: {
      uvMethod: "daily-salted-hmac-sha256",
      uvScope: "daily-sum",
      storesIp: false,
      exposesHashes: false,
      exposesIdentity: false,
    },
  };
}
