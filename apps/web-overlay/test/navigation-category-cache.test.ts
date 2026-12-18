/**
 * ?category= 分片分支缓存守卫（2026-12-17）：
 * 分片命中走共享缓存（s-maxage），回落整包且 degraded 时必须 no-store，
 * 与整包分支口径一致——降级基线不能被 CDN 缓存 60 秒污染首页导航。
 * 用源码结构断言钉住该语义（route 无单测基建，改的是控制流分支）。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("home/navigation ?category= 分支的降级缓存纪律", () => {
  it("回落整包时用 whole.degraded 决定 no-store，不硬编码共享缓存", () => {
    const src = readFileSync(resolve(__dirname, "../src/app/api/home/navigation/route.ts"), "utf8");
    // 取 ?category= 分支片段（从 categoryId 判定到 summary 分支之前）
    const start = src.indexOf("if (categoryId)");
    const end = src.indexOf("if (searchParams.get('summary')", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const branch = src.slice(start, end);
    // 必须存在 degraded → no-store 的决策（结构锚点，不钉具体变量拼写）
    expect(branch).toMatch(/degraded/);
    expect(branch).toMatch(/no-store/);
    // Cache-Control 的值必须受 degraded 条件控制：找到 Cache-Control 声明处，
    // 它附近（三元/条件分支）必须同时出现 degraded 与 no-store，
    // 而不接受无条件写死 s-maxage 的旧形态。
    const ccAt = branch.indexOf("'Cache-Control'");
    expect(ccAt).toBeGreaterThan(-1);
    const around = branch.slice(ccAt, ccAt + 220);
    expect(around).toMatch(/degraded/);
    expect(around).toMatch(/no-store/);
  });
});
