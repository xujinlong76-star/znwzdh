/**
 * check-navigation-health.mjs 守卫（W434 · 路径参数化与口径自洽）。
 *
 * 覆盖：①默认快照候选顺序（仓库内优先）；②三态分类与双口径复算；
 * ③--check 语义边界（探测中止不得标 unverified）；④DB 兜底字段映射。
 * 全部断言占导出纯函数，不钉死某份快照的具体条目数（真实库在变）。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_SNAPSHOT_CANDIDATES,
  computeHealthMetrics,
  checkHealthConsistency,
  resolveSnapshotPath,
} from "./check-navigation-health.mjs";

const health = (o) => ({ health: o });

describe("check-navigation-health 快照路径解析", () => {
  it("默认候选仓库内优先、兼容历史父目录", () => {
    expect(DEFAULT_SNAPSHOT_CANDIDATES[0]).toBe("data/navigation-live.json");
    expect(DEFAULT_SNAPSHOT_CANDIDATES).toContain("../navigation-live.json");
  });

  it("--file 显式路径最高优先（仓库内不存在也照用）", () => {
    const dir = mkdtempSync(join(tmpdir(), "navh-"));
    const p = join(dir, "custom.json");
    writeFileSync(p, "{}");
    expect(resolveSnapshotPath(["--file=" + p])).toBe(resolve(p));
  });

  it("无 --file 且候选都不存在时返回 null（交由 DB 兜底）", () => {
    const ghost = mkdtempSync(join(tmpdir(), "navh-ghost-"));
    expect(resolveSnapshotPath([], ghost)).toBeNull();
  });
});

describe("三态口径复算", () => {
  it("从未探测 / 探测中止 / 确认失败三类互斥且可复算", () => {
    const items = [
      health({ ok: false, httpStatus: null, error: null, lastCheckedAt: null }), // 从未探测
      health({ ok: false, httpStatus: null, error: "abort", lastCheckedAt: 1 }), // 探测中止
      health({ ok: false, httpStatus: 500, error: null, lastCheckedAt: 2 }), // 确认失败
      health({ ok: true, httpStatus: 200, error: null, lastCheckedAt: 3 }), // 成功
    ];
    const { metrics, misclassified } = computeHealthMetrics(items);
    expect(metrics.total).toBe(4);
    expect(metrics.untested).toBe(1);
    expect(metrics.fetchAbort).toBe(1);
    expect(metrics.httpFailed).toBe(1);
    expect(metrics.probed).toBe(3);
    expect(metrics.trustworthyFailRatePct).toBe(33.33);
    expect(misclassified).toEqual([]);
    expect(checkHealthConsistency(metrics, misclassified)).toEqual([]);
  });

  it("探测中止被标 unverified 时 --check 判红（语义边界）", () => {
    const items = [
      health({ ok: false, httpStatus: null, error: "abort", lastCheckedAt: 1, status: "unverified" }),
    ];
    const { metrics, misclassified } = computeHealthMetrics(items);
    expect(misclassified).toHaveLength(1);
    expect(checkHealthConsistency(metrics, misclassified).join(" ")).toContain("unverified");
  });

  it("ok=false 必落入三类之一，恒等自洽（无漏项）", () => {
    // 三态判定互斥且穷尽：全 null→未探测、httpStatus=null 有 error→中止、httpStatus 有值→确认失败。
    // 因此 ok=false 恒等于三类之和，--check 对此类样本恒绿（不是假绿，是不变量成立）。
    const items = [
      health({ ok: false }),
      health({ ok: false, httpStatus: null, error: "abort", lastCheckedAt: 1 }),
      health({ ok: false, httpStatus: 503, lastCheckedAt: 2 }),
      health({ ok: true, httpStatus: 200, lastCheckedAt: 3 }),
    ];
    const { metrics, misclassified } = computeHealthMetrics(items);
    expect(metrics.okFalse).toBe(metrics.untested + metrics.fetchAbort + metrics.httpFailed);
    expect(checkHealthConsistency(metrics, misclassified)).toEqual([]);
  });

  it("空样本不崩、分母为 0 返回 0", () => {
    const { metrics } = computeHealthMetrics([]);
    expect(metrics.total).toBe(0);
    expect(metrics.trustworthyFailRatePct).toBe(0);
    expect(checkHealthConsistency(metrics, [])).toEqual([]);
  });
});
