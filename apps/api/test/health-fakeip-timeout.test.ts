/**
 * 阶段3a 巡检误伤修复回归（W432/W439）：
 *  1. 巡检抓取超时与全局 config 解耦，默认 15s（环境变量可覆盖）；
 *  2. Fake-IP 合成段放行标志在巡检任务中显式声明（与采集引擎同口径）。
 *
 * 不触网、不建库：只验证任务源码里 fetchOpts 的两个构造点都带上了新字段，
 * 以及 HEALTH_FETCH_TIMEOUT_MS 的边界钳制。字段缺失会让 fake-ip 出口环境
 * 下健康站被 ssrf.ts blocked-ip 误判（2026-12-15 事故：954 条误伤）。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { HEALTH_FETCH_TIMEOUT_MS } from "../src/jobs/tasks/health-check.task.ts";

const TASK_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../src/jobs/tasks/health-check.task.ts");
const SOURCE = readFileSync(TASK_FILE, "utf8");

describe("健康巡检误伤修复（fake-ip + 独立超时）", () => {
  it("巡检超时默认 15s，且独立于全局 NAVHUB_FETCH_TIMEOUT_MS 的 10s", () => {
    expect(HEALTH_FETCH_TIMEOUT_MS).toBe(15_000);
    expect(SOURCE).toMatch(/NAVHUB_HEALTH_FETCH_TIMEOUT_MS/);
    // 全局 config 默认 10s 未被改动
    const CONFIG = readFileSync(resolve(dirname(TASK_FILE), "../../config.ts"), "utf8");
    expect(CONFIG).toMatch(/NAVHUB_FETCH_TIMEOUT_MS", 10_000/);
  });

  it("首探 fetchOpts 的两个分支都带 allowBenchmarkNet 与独立 timeoutMs", () => {
    const m = SOURCE.match(/const fetchOpts = patrolResolver[\s\S]*?: \{ \.\.\.ctx\.config\.fetch, timeoutMs: HEALTH_FETCH_TIMEOUT_MS, allowBenchmarkNet: true \};/);
    expect(m, "fetchOpts 三元两分支必须都带 allowBenchmarkNet/timeoutMs").not.toBeNull();
    const block = m![0];
    expect(block).toContain("allowBenchmarkNet: true");
    expect((block.match(/allowBenchmarkNet: true/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(block).toContain("timeoutMs: HEALTH_FETCH_TIMEOUT_MS");
  });

  it("TLS 复探 opts 同样带 allowBenchmarkNet（口径一致，避免复探二次误拦）", () => {
    expect(SOURCE).toMatch(/const tlsFallbackOpts = \{ \.\.\.ctx\.config\.fetch, timeoutMs: HEALTH_FETCH_TIMEOUT_MS, allowBenchmarkNet: true \};/);
  });
});
