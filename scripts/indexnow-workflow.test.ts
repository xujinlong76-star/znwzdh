/**
 * IndexNow 周任务「跳过可见性」守卫。
 *
 * 背景（2026-12-21 实测）：仓库 secrets 只有 CRON_SECRET，缺
 * NAVHUB_INDEXNOW_KEY；indexnow.yml 缺 key 时优雅跳过且整任务 success，
 * 连周绿灯实际 0 提交，掩盖收录回路未通。守卫锁死：跳过分支必须发
 * ::warning:: 并写 GITHUB_STEP_SUMMARY 显式标注 0 提交（不改退出码的
 * 优雅跳过口径不变），且回执步骤的 0 提交 notice 不得被删。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(
  join(REPO_ROOT, ".github/workflows/indexnow.yml"),
  "utf8",
);

describe("IndexNow workflow 跳过可见性", () => {
  it("缺配置跳过时发 warning 并写摘要标注 0 提交", () => {
    expect(source).toContain('echo "skip=true" >> "$GITHUB_OUTPUT"');
    expect(source).toContain("::warning title=IndexNow 未提交::");
    expect(source).toContain("secrets.NAVHUB_INDEXNOW_KEY");
    expect(source).toContain('>> "$GITHUB_STEP_SUMMARY"');
    expect(source).toContain("本次未提交（0 条）");
  });

  it("配置齐全时仍走真提交，0 提交回执 notice 保留", () => {
    expect(source).toContain('echo "skip=false" >> "$GITHUB_OUTPUT"');
    expect(source).toContain("node scripts/indexnow-submit.mjs");
    expect(source).toContain("::notice title=IndexNow 空转::");
  });
});
