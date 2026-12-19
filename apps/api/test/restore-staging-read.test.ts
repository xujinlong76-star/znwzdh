/**
 * readRestoreStagingPlan：同句柄 fstat + 限长读（CodeQL file-system-race
 * 修复自 jobs.ts 抽出）。锁三条语义：正常解析、超限原样拒绝（不包装成
 * 「文件已被清理」）、文件缺失包装成明确失败（不谎报完成）。
 */
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readRestoreStagingPlan, RESTORE_STAGING_MAX_BYTES } from "../src/restore-staging.ts";

const dir = mkdtempSync(join(tmpdir(), "restore-staging-read-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("readRestoreStagingPlan", () => {
  it("正常文件解析为计划对象", async () => {
    const file = join(dir, "plan.json");
    writeFileSync(file, JSON.stringify({ mode: "merge", sites: [] }), "utf8");
    await expect(readRestoreStagingPlan(file)).resolves.toEqual({ mode: "merge", sites: [] });
  });

  it("超过上限原样拒绝，不包装成文件已被清理", async () => {
    const file = join(dir, "huge.json");
    writeFileSync(file, "{}", "utf8");
    truncateSync(file, RESTORE_STAGING_MAX_BYTES + 1);
    await expect(readRestoreStagingPlan(file)).rejects.toThrow(/超过上限/);
    await expect(readRestoreStagingPlan(file)).rejects.not.toThrow(/已被处理或过期/);
  });

  it("文件缺失包装成明确失败", async () => {
    await expect(readRestoreStagingPlan(join(dir, "missing.json"))).rejects.toThrow(
      /读取恢复 staging 失败（可能已被处理或过期）/,
    );
  });
});
