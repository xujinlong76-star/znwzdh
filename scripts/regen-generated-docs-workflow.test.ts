/**
 * regen-generated-docs workflow 接线守卫。
 *
 * 真实旧错：main@fb588b6ee 的 regen job 跑全量 check-generated-consistency，
 * 被源侧 packages/store/migration-source-manifest.json（driver.ts 未重签）
 * 堵死，三件套已重出却拒绝回推（job 161825735706），导致 docs-index 581→582、
 * docs-metrics bffRoutes 71→73、FILE_INDEX 长期漂移且无告警。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const yml = readFileSync(
  resolve(".github/workflows/regen-generated-docs.yml"),
  "utf8",
);

describe("regen-generated-docs workflow 接线（B2 解耦）", () => {
  it("触发只剩 main 且 dispatch 限 main", () => {
    expect(yml).toContain("branches: [main]");
    expect(yml).not.toContain("master");
    expect(yml).toContain("if: github.ref == 'refs/heads/main'");
    expect(yml).toContain("timeout-minutes: 15");
  });

  it("最新 main 重生成 + non-ff 有界重试", () => {
    expect(yml).toContain("ref: main");
    expect(yml).toContain("git fetch origin main");
    expect(yml).toContain("git reset --hard origin/main");
    expect(yml).toContain("git clean -fd");
    expect(yml).toContain("for attempt in 1 2 3");
    expect(yml).toContain("git push origin HEAD:main");
    expect(yml).not.toContain("HEAD:${{ github.ref_name }}");
    expect(yml).not.toContain("--force");
  });

  it("回推门槛解耦：generated-only 阻断、source-only 只出声", () => {
    expect(yml).toContain(
      "node scripts/check-generated-consistency.mjs --generated-only",
    );
    expect(yml).toContain(
      "if node scripts/check-generated-consistency.mjs --source-only; then",
    );
    expect(yml).toContain("::warning::");
    expect(yml).toContain("source_drift");
    // bot 永不自动接受 manifest 漂移（审阅闸不可取消）。
    expect(yml).not.toContain("--write-migration-manifest");
  });

  it("失败/漂移去重告警 issue", () => {
    expect(yml).toContain("issues: write");
    expect(yml).toContain(
      "if: failure() || steps.regen.outputs.source_drift == 'true'",
    );
    expect(yml).toContain("gh issue list");
    expect(yml).toContain("in:title regen-generated-docs");
    expect(yml).toContain("GITHUB_STEP_SUMMARY");
  });

  it("既有防线保留：paths-ignore/concurrency/deploy key/other 判红", () => {
    expect(yml).toContain("- docs/CODEBASE_FILE_INDEX.md");
    expect(yml).toContain("- docs/docs-index.json");
    expect(yml).toContain("- docs/metrics.json");
    expect(yml).toContain("cancel-in-progress: false");
    expect(yml).toContain("ssh-key: ${{ secrets.REGEN_DEPLOY_KEY }}");
    expect(yml).toContain(":(exclude)docs/CODEBASE_FILE_INDEX.md");
    expect(yml).toContain(":(exclude)docs/docs-index.json");
    expect(yml).toContain(":(exclude)docs/metrics.json");
  });
});
