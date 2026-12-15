/**
 * `scripts/check-dead-modules.mjs` 的 CI 接线测试（2026-12-10 深扫轮二）。
 *
 * 背景：该门禁此前只存在于 scripts/，没有任何 CI 作业或测试运行它，于是
 * main 上长期红着 10 个新增 0 引用候选无人发现（growth-heatmap / growth-tasks /
 * admin/user-nav 等已被现行实现取代的死组件，另有 api 侧 vision.ts 不在扫描
 * 范围内）。本测试把门禁接进 vitest 阻塞作业：真实仓库跑一遍 --json，
 * overlay 与 api 两侧都必须无新增候选。基线条目的 keep/delete 结论在脚本
 * BASELINE_NOTES 里逐项登记，本测试不重复判定。
 */
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/check-dead-modules.mjs");

describe("死模块门禁（check-dead-modules）", () => {
  it(
    "真实仓库无新增 0 引用候选（overlay + api 两侧）",
    () => {
      const run = spawnSync(process.execPath, [SCRIPT, "--json"], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 240_000,
      });
      expect(run.error, run.error?.message).toBeUndefined();
      const result = JSON.parse(run.stdout) as {
        ok: boolean;
        brandNew: string[];
        apiBrandNew: string[];
        scanned: { overlayFiles: number; apiFiles: number };
      };
      expect(result.scanned.overlayFiles).toBeGreaterThan(0);
      expect(result.scanned.apiFiles).toBeGreaterThan(0);
      expect(result.brandNew, `overlay 新增死模块候选：${result.brandNew.join("、")}`).toEqual([]);
      expect(result.apiBrandNew, `api 新增死模块候选：${result.apiBrandNew.join("、")}`).toEqual([]);
      expect(result.ok).toBe(true);
      expect(run.status).toBe(0);
    },
    300_000,
  );
});
