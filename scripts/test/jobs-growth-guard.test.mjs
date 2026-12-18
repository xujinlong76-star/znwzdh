/**
 * jobs 增长守卫最小补强（三件套）的结构守卫。
 *
 * 为什么用源码断言：三项改动分布在 .mjs 脚手架与两个后端源文件，
 * 行为面（真跑 CLI / 真渲染 metrics）另由 check-db-integrity 与 metrics-format
 * 的执行面覆盖；这里钉的是「口径与接线不漂移」，避免把门禁悄悄删掉后无人发现。
 * 断言占语义结构（锚点 + 关键字段），不钉整段字面量。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(process.cwd());
const read = (p) => readFileSync(resolve(ROOT, p), "utf8");

describe("jobs 增长守卫最小补强", () => {
  it("check-db-integrity 的 RETENTION_TARGETS 含 jobs（keep=7d / updated_at）", () => {
    const src = read("scripts/check-db-integrity.mjs");
    const a = src.indexOf("const RETENTION_TARGETS");
    expect(a, "RETENTION_TARGETS 锚点须在").toBeGreaterThan(-1);
    const end = src.indexOf("];", a);
    expect(end, "数组闭合锚点须在").toBeGreaterThan(a);
    const seg = src.slice(a, end);
    expect(seg, "需含 jobs 保留目标").toMatch(/table:\s*["']jobs["']/);
    expect(seg, "jobs 保留期须为 7 天").toMatch(/table:\s*["']jobs["'][\s\S]{0,80}keepDays:\s*7\b/);
    expect(seg, "jobs 时间列须为 updated_at").toMatch(/table:\s*["']jobs["'][\s\S]{0,80}timeColumn:\s*["']updated_at["']/);
  });

  it("pruneJobs 失败上抛交 job 框架重试，不再吞成 errors.jobs", () => {
    const src = read("apps/api/src/jobs/tasks/data-retention.task.ts");
    const a = src.indexOf("async function applyOperationalRetention");
    expect(a, "applyOperationalRetention 锚点须在").toBeGreaterThan(-1);
    const end = src.indexOf("\n}", a);
    expect(end, "函数闭合锚点须在").toBeGreaterThan(a);
    const seg = src.slice(a, end);
    expect(seg, "须保留 pruneJobs(JOBS_PRUNE_DAYS) 调用").toMatch(/pruneJobs\(JOBS_PRUNE_DAYS\)/);
    // 语义：pruneJobs 调用不得被 try/catch 包住吞掉（上抛交框架重试）；只看结构，不钉注释文字
    expect(seg, "pruneJobs 调用不得被 try 吞成静默失败").not.toMatch(/try[\s\S]{0,120}pruneJobs\(JOBS_PRUNE_DAYS\)/);
    expect(seg, "不得再有 catch 把 pruneJobs 失败写进 errors 对象").not.toMatch(/catch\s*\([^)]*\)[\s\S]{0,60}errors\s*=/);
  });

  it("metrics 导出 jobs 总量与可剪行数两个 gauge", () => {
    const src = read("apps/api/src/metrics.ts");
    expect(src, "须导出 jobs 总行数 gauge").toMatch(/navhub_jobs_count/);
    expect(src, "须导出可剪行数 gauge").toMatch(/navhub_jobs_prune_eligible/);
  });
});
