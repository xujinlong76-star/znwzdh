/**
 * 方案 B2「主干后置生成」对齐守卫（拆分 pre-commit 与 PR 闸死锁）。
 *
 * 真实旧错（main@fb588b6ee）：
 *   1. PR 侧 CI（check-generated-not-in-pr.mjs）禁带文档生成物三件套，
 *      而本地 pre-commit（scripts/install-git-hooks.mjs）仍跑
 *      gen-docs-index/metrics --check 阻断并提示「重跑后同批提交」，
 *      形成死锁（不带过不了本地提交、带了红 CI，如 PR #1828/#1829）；
 *   2. 三份生成器（gen-docs-index / gen-docs-metrics / gen-file-index）
 *      失败文案仍引导同批提交，gen-docs-metrics 写入 node: process.version
 *      引入生成机环境 churn；
 *   3. gates.json 仍登记已失效的 docs-index-check / docs-metrics-check staged。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_TEMPLATE = readFileSync(join(REPO_ROOT, "scripts/install-git-hooks.mjs"), "utf8");
const GATES_JSON = JSON.parse(readFileSync(join(REPO_ROOT, "scripts/gates.json"), "utf8")) as {
  gates: Array<{ name: string; when: string; script?: string }>;
};
const METRICS_GEN_SRC = readFileSync(join(REPO_ROOT, "scripts/gen-docs-metrics.mjs"), "utf8");
const INDEX_GEN_SRC = readFileSync(join(REPO_ROOT, "scripts/gen-docs-index.mjs"), "utf8");
const FILE_INDEX_GEN_SRC = readFileSync(join(REPO_ROOT, "scripts/gen-file-index.mjs"), "utf8");

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "precommit-b2-test-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "docs"), { recursive: true });
  copyFileSync(join(REPO_ROOT, "scripts/gen-docs-metrics.mjs"), join(dir, "scripts/gen-docs-metrics.mjs"));
  writeFileSync(join(dir, "vitest.config.ts"), "// fixture\n", "utf8");
  execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("pre-commit 与三份生成器方案 B2 口径（旧死锁回放）", () => {
  it("钩子模板移除旧三件套 --check 阻断行", () => {
    expect(HOOKS_TEMPLATE).not.toContain("gen-docs-index.mjs --check || exit 1");
    expect(HOOKS_TEMPLATE).not.toContain("gen-docs-metrics.mjs --check || exit 1");
  });

  it("钩子模板复用 check-generated-not-in-pr.mjs 拦暂存区三件套并给出恢复命令", () => {
    expect(HOOKS_TEMPLATE).toContain('NAVHUB_PR_FILES="$(git diff --cached --name-only');
    expect(HOOKS_TEMPLATE).toContain("node scripts/check-generated-not-in-pr.mjs");
    expect(HOOKS_TEMPLATE).toContain(
      "git restore --staged docs/metrics.json docs/docs-index.json docs/CODEBASE_FILE_INDEX.md",
    );
  });

  it("gates.json 撤下旧 staged 两枚并登记 generated-not-in-staged", () => {
    const names = GATES_JSON.gates.map((g) => g.name);
    expect(names).not.toContain("docs-index-check");
    expect(names).not.toContain("docs-metrics-check");
    const entry = GATES_JSON.gates.find((g) => g.name === "generated-not-in-staged");
    expect(entry).toMatchObject({
      when: "staged",
      script: "scripts/check-generated-not-in-pr.mjs",
    });
  });

  it("gen-docs-metrics 输出无 node 字段（去 process.version 环境 churn）", () => {
    execFileSync(process.execPath, [join(dir, "scripts/gen-docs-metrics.mjs")], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const metrics = JSON.parse(readFileSync(join(dir, "docs/metrics.json"), "utf8"));
    expect(metrics).not.toHaveProperty("node");
    expect(METRICS_GEN_SRC).not.toContain("node: process.version");
  });

  it("三份生成器失败/增长提示均为 B2 口径，不指示 PR 同批提交三件套", () => {
    expect(METRICS_GEN_SRC).not.toContain("连同文档引用一起提交");
    expect(METRICS_GEN_SRC).not.toContain("重跑生成即可刷新基线");
    expect(METRICS_GEN_SRC).toContain("regen");
    expect(INDEX_GEN_SRC).not.toContain("连同新增文档一起提交");
    expect(INDEX_GEN_SRC).toContain("regen");
    expect(FILE_INDEX_GEN_SRC).not.toContain("并同批提交");
    expect(FILE_INDEX_GEN_SRC).toContain("regen");
  });

  it("钩子复用的 check-generated-not-in-pr.mjs 与 B2 一致：纯文档放行、任一生成物阻断", () => {
    const gate = join(REPO_ROOT, "scripts/check-generated-not-in-pr.mjs");
    const runGate = (files: string[]) => {
      try {
        execFileSync(process.execPath, [gate], {
          cwd: REPO_ROOT,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, NAVHUB_PR_FILES: files.join("\n"), GITHUB_EVENT_PATH: "" },
        });
        return 0;
      } catch (err) {
        return (err as { status?: number }).status ?? 1;
      }
    };
    expect(runGate(["docs/specs/SPEC-foo.md"])).toBe(0);
    for (const gen of ["docs/docs-index.json", "docs/metrics.json", "docs/CODEBASE_FILE_INDEX.md"]) {
      expect(runGate(["docs/specs/SPEC-foo.md", gen]), gen).toBe(1);
    }
  });
});
