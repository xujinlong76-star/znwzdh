/**
 * D-01：逐时流量采样（管理大盘 24h 曲线的数据源）。
 *
 * 此前中枢只有进程累计指标，前端只能按总量合成假曲线。逐时桶与既有
 * 秒级 QPS 桶同构：有界（24 桶）、进程内、重启即清零（与全部进程内
 * 指标同口径，前端须标注「进程启动以来」）。
 */
import { describe, expect, it } from "vitest";

import {
  buildHourlySeries,
  getHttpMetricsSummary,
  hourBucketStart,
  recordHttpMetric,
  type HourBucket,
} from "../src/metrics.ts";

describe("hourBucketStart", () => {
  it("对齐到整点（本地时区）", () => {
    const ts = new Date(2026, 11, 11, 13, 37, 42).getTime();
    const start = hourBucketStart(ts);
    const d = new Date(start);
    expect(d.getHours()).toBe(13);
    expect(d.getMinutes()).toBe(0);
    expect(d.getSeconds()).toBe(0);
    expect(start).toBeLessThanOrEqual(ts);
  });
});

describe("buildHourlySeries", () => {
  it("输出 24 个整点槽位、旧→新、缺失小时补真实 0", () => {
    const now = new Date(2026, 11, 11, 13, 37).getTime();
    const buckets = new Map<number, HourBucket>();
    const cur = hourBucketStart(now);
    buckets.set(cur, { count: 10, s5xx: 2, hist: { count: 10, sumMs: 500, buckets: [0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0] } });
    const series = buildHourlySeries(buckets, now);
    expect(series).toHaveLength(24);
    expect(series[23]!.hourStart).toBe(cur);
    expect(series[23]!.requests).toBe(10);
    expect(series[23]!.error5xx).toBe(2);
    expect(series[23]!.p50Ms).toBeGreaterThan(0);
    expect(series[0]!.requests).toBe(0);
    expect(series[0]!.error5xx).toBe(0);
    // 空小时延迟无样本记 null，不以 0ms 冒充实测
    expect(series[0]!.p95Ms).toBeNull();
    expect(series[0]!.p50Ms).toBeNull();
    expect(series[0]!.p99Ms).toBeNull();
    // 槽位严格递增 1 小时
    for (let i = 1; i < 24; i++) {
      expect(series[i]!.hourStart - series[i - 1]!.hourStart).toBe(3_600_000);
    }
  });

  it("窗口外（>24h 前）的桶不进序列", () => {
    const now = new Date(2026, 11, 11, 13, 37).getTime();
    const buckets = new Map<number, HourBucket>();
    const old = hourBucketStart(now) - 30 * 3_600_000;
    buckets.set(old, { count: 999, s5xx: 9, hist: { count: 999, sumMs: 1, buckets: new Array(12).fill(0) } });
    const series = buildHourlySeries(buckets, now);
    expect(series.every((p) => p.requests !== 999)).toBe(true);
  });
});

describe("getHttpMetricsSummary.hourly", () => {
  it("记录请求后当前小时桶计数与 5xx 同步增长", () => {
    const before = getHttpMetricsSummary().hourly;
    const curBefore = before[before.length - 1]!;
    recordHttpMetric("/api/probe-hourly", "GET", 200, 12);
    recordHttpMetric("/api/probe-hourly", "GET", 500, 30);
    const after = getHttpMetricsSummary().hourly;
    const curAfter = after[after.length - 1]!;
    expect(after).toHaveLength(24);
    expect(curAfter.hourStart).toBe(curBefore.hourStart);
    expect(curAfter.requests).toBe(curBefore.requests + 2);
    expect(curAfter.error5xx).toBe(curBefore.error5xx + 1);
    expect(curAfter.p50Ms).toBeGreaterThan(0);
  });

  it("零请求时延迟与错误率记 null，不报 0ms/0%", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    const fresh = await import("../src/metrics.ts");
    const summary = fresh.getHttpMetricsSummary();
    expect(summary.totalRequests).toBe(0);
    expect(summary.avgLatencyMs).toBeNull();
    expect(summary.p50LatencyMs).toBeNull();
    expect(summary.p95LatencyMs).toBeNull();
    expect(summary.p99LatencyMs).toBeNull();
    expect(summary.statusCodes.errorRate).toBeNull();
    expect(summary.hourly.every((h) => h.p95Ms === null)).toBe(true);
  });

  it("D-09：慢路由榜只收 avgLatencyMs >= 5ms，1ms 路由不进排障榜", () => {
    recordHttpMetric("/api/probe-fast-d09", "GET", 200, 1);
    recordHttpMetric("/api/probe-slow-d09", "GET", 200, 50);
    const slow = getHttpMetricsSummary().topSlowRoutes;
    expect(slow.every((r) => r.avgLatencyMs >= 5)).toBe(true);
    expect(slow.some((r) => r.route === "/api/probe-slow-d09")).toBe(true);
    expect(slow.some((r) => r.route === "/api/probe-fast-d09")).toBe(false);
  });
});
