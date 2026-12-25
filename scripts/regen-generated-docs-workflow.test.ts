/**
 * regen-generated-docs workflow 接线守卫（线48/91/5311/5317）。
 *
 * 真实旧错：2026-12-24 合并爆发期 regen 先竞态 non-fast-forward 连败
 * （run 478/479），后被 manifest 源侧漂移永久堵死（run 485-491），
 * 三件套滞后 7.5h 且无告警。本守卫钉住 PR-2 五处接线，防回退到旧形态：
 *   1. 回推门槛解耦为 --generated-only；源侧 --source-only 只 warning+告警；
 *   2. 每轮以最新 main 重生成（checkout ref: main + fetch/reset/clean）；
 *   3. non-ff 有界重试、回推写死 HEAD:main、禁 force；
 *   4. 失败/漂移去重告警 issue（issues: write，照 health-probe 先例）；
 *   5. workflow_dispatch 限 main（job if），触发 branches 只剩 main。
 * 同时钉住既有防线不被修法误删：paths-ignore 三件套、concurrency
 * 不取消、deploy key 回推、other 文件判红、bot 永不自动写 manifest。
 * 命名避开 check-*.mjs，不触发 check 脚本登记漂移。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const yml = readFileSync(
  resolve(".github/workflows/regen-generated-docs.yml"),
  "utf8",
);

describe("regen-generated-docs workflow 接线（PR-2）", () => {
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
