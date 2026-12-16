/**
 * 发布检查 / 健康探活 / 备份新鲜度三个运维脚本的纯函数守卫
 * （2026-12-14 成熟度评估 E 线：发布无锚点、无监控告警、备份无新鲜度告警）。
 * 只测判定逻辑，不打真实网络、不碰真实备份目录。
 */
import { describe, expect, it } from "vitest";
import { changelogSections, isSemver } from "./release-check.mjs";
import { evaluateHealth, parseArgs } from "./health-probe.mjs";
import { evaluateFreshness } from "./backup-freshness.mjs";

describe("release-check：版本与 CHANGELOG 结构", () => {
  it("SemVer 判定：正式版与预发布通过，日期式/残缺版本拒绝", () => {
    expect(isSemver("0.1.0")).toBe(true);
    expect(isSemver("1.2.3-rc.1")).toBe(true);
    expect(isSemver("2026.12.14.1")).toBe(false);
    expect(isSemver("0.1")).toBe(false);
    expect(isSemver("v0.1.0")).toBe(false);
  });

  it("CHANGELOG 必须同时有 [未发布] 与当前版本节", () => {
    const text = "# 变更记录\n\n## [未发布]\n\n## [0.1.0] - 待发布\n";
    expect(changelogSections(text, "0.1.0")).toEqual({ unreleased: true, version: true });
    expect(changelogSections("## [未发布]\n", "0.1.0").version).toBe(false);
    expect(changelogSections("## [0.1.0]\n", "0.1.0").unreleased).toBe(false);
  });
});

describe("health-probe：匿名面判定", () => {
  it("探活参数拒绝缺失、非法、越界值，接受有效配置", () => {
    expect(parseArgs(["node", "health-probe.mjs", "--retries", "5", "--timeout-ms", "15000", "--interval-ms", "0", "--expect-build-sha", "abcdef1"])).toMatchObject({ retries: 5, timeoutMs: 15000, intervalMs: 0, expectedBuildSha: "abcdef1" });
    expect(() => parseArgs(["node", "health-probe.mjs", "--retries", "0"])).toThrow("--retries");
    expect(() => parseArgs(["node", "health-probe.mjs", "--timeout-ms", "NaN"])).toThrow("--timeout-ms");
    expect(() => parseArgs(["node", "health-probe.mjs", "--interval-ms", "60001"])).toThrow("--interval-ms");
    expect(() => parseArgs(["node", "health-probe.mjs", "--url"])).toThrow("--url");
    expect(() => parseArgs(["node", "health-probe.mjs", "--url", "file:///etc/passwd"])).toThrow("HTTP(S)");
    expect(() => parseArgs(["node", "health-probe.mjs", "--expect-build-sha", "xyz"])).toThrow("--expect-build-sha");
  });

  it("200 + ok + status ok 才健康；degraded 默认判失败", () => {
    expect(evaluateHealth({ httpStatus: 200, body: { ok: true, status: "ok" } }).ok).toBe(true);
    expect(evaluateHealth({ httpStatus: 200, body: { ok: true, status: "degraded" } })).toEqual({
      ok: false,
      reason: "status_degraded",
    });
    expect(
      evaluateHealth({ httpStatus: 200, body: { ok: true, status: "degraded" } }, { allowDegraded: true }).ok,
    ).toBe(true);
  });

  it("可选的部署 SHA 校验能识别缺失、错版与正确版本", () => {
    const response = { httpStatus: 200, body: { ok: true, status: "ok", build: { sha: "abcdef1234567890" } } };
    expect(evaluateHealth(response, { expectedBuildSha: "abcdef1234567890" }).ok).toBe(true);
    expect(evaluateHealth(response, { expectedBuildSha: "abcdef1" }).ok).toBe(true);
    expect(evaluateHealth(response, { expectedBuildSha: "1234567890abcdef" })).toEqual({ ok: false, reason: "build_sha_mismatch" });
    expect(evaluateHealth({ ...response, body: { ...response.body, build: { sha: null } } }, { expectedBuildSha: "abcdef1234567" })).toEqual({ ok: false, reason: "build_sha_missing" });
    expect(evaluateHealth(response).ok).toBe(true);
  });

  it("非 200 / 非 JSON / ok 不为 true 一律失败，不冒充健康", () => {
    expect(evaluateHealth({ httpStatus: 503, body: { ok: true, status: "ok" } }).ok).toBe(false);
    expect(evaluateHealth({ httpStatus: 200, body: null }).ok).toBe(false);
    expect(evaluateHealth({ httpStatus: 200, body: { ok: false, status: "ok" } }).ok).toBe(false);
    expect(evaluateHealth({ httpStatus: 0, body: null }).ok).toBe(false);
  });
});

describe("backup-freshness：静默失败判定", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  const hour = 3_600_000;

  it("最新备份在时限内且清单齐全才通过", () => {
    const entries = [
      { name: "navhub-2026-12-14_03-17-00.db", mtimeMs: now - 9 * hour },
      { name: "navhub-2026-12-14_03-17-00.db.sha256", mtimeMs: now - 9 * hour },
      { name: "navhub-2026-12-13_03-17-00.db", mtimeMs: now - 33 * hour },
    ];
    expect(evaluateFreshness(entries, { nowMs: now, maxAgeHours: 48, requireManifest: true }).ok).toBe(true);
  });

  it("超龄 / 无备份 / 缺清单分别判失败并给出原因", () => {
    const stale = [{ name: "navhub-old.db", mtimeMs: now - 72 * hour }];
    expect(evaluateFreshness(stale, { nowMs: now, maxAgeHours: 48 }).reason).toBe("backup_stale");
    expect(evaluateFreshness([], { nowMs: now, maxAgeHours: 48 }).reason).toBe("no_backup_found");
    const noManifest = [{ name: "navhub-new.db", mtimeMs: now - hour }];
    expect(
      evaluateFreshness(noManifest, { nowMs: now, maxAgeHours: 48, requireManifest: true }).reason,
    ).toBe("manifest_missing");
  });
});
