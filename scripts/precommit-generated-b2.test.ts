/**
 * 方案 B2 补完守卫（2026-12-25 线16 定性、线34 实施）：
 * pre-commit 钩子旧口径跑三件套 --check 阻断，与 CI 的
 * check-generated-not-in-pr（PR 禁带三件套）互斥成死锁——分支继承
 * regen 滞后窗的过期基线即被钩子判红，文案指示 regen 同批提交，
 * 三件套进 PR 又被 CI 判红。真实旧错：home-cache 分支与重力单13/14/15
 * 均中此链。
 *
 * 断言（模板文本口径：沙箱 hooksPath=/dev/null 本地钩子不跑，
 * 以 install-git-hooks.mjs 模板原文为准，CI 为准）：
 *   1. 钩子模板无 gen-docs-index/metrics --check 阻断行；
 *   2. 钩子模板含暂存区三件套拦截（与 PR 闸同口径）及移除提示；
 *   3. 生成器实际输出无 node 字段（process.version 是环境 churn，
 *      本机与 CI Node 版本不同，进 diff 与 bot regen 互覆）；
 *   4. 生成器 --check 失败文案是 B2 口径，不再指示本地 regen 同批提交。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_TEMPLATE = readFileSync(join(REPO_ROOT, "scripts/install-git-hooks.mjs"), "utf8");
const GENERATOR_SRC = readFileSync(join(REPO_ROOT, "scripts/gen-docs-metrics.mjs"), "utf8");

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

describe("pre-commit 三件套 B2 口径（死锁旧错回放）", () => {
  it("钩子模板无三件套 --check 阻断行", () => {
    expect(HOOKS_TEMPLATE).not.toContain("gen-docs-index.mjs --check || exit 1");
    expect(HOOKS_TEMPLATE).not.toContain("gen-docs-metrics.mjs --check || exit 1");
  });

  it("钩子模板拦暂存区三件套并给出移除命令（本地镜像 PR 闸）", () => {
    // 复用 PR 闸脚本判暂存清单，三件套路径清单单一源
    expect(HOOKS_TEMPLATE).toContain('NAVHUB_PR_FILES="$(git diff --cached --name-only');
    expect(HOOKS_TEMPLATE).toContain("node scripts/check-generated-not-in-pr.mjs");
    expect(HOOKS_TEMPLATE).toContain("git restore --staged docs/metrics.json docs/docs-index.json docs/CODEBASE_FILE_INDEX.md");
  });

  it("生成器输出无 node 字段（去 process.version 环境 churn）", () => {
    execFileSync(process.execPath, [join(dir, "scripts/gen-docs-metrics.mjs")], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const metrics = JSON.parse(readFileSync(join(dir, "docs/metrics.json"), "utf8"));
    expect(metrics).not.toHaveProperty("node");
    expect(GENERATOR_SRC).not.toContain("node: process.version");
  });

  it("生成器 --check 失败文案为 B2 口径，不指示本地 regen 同批提交", () => {
    expect(GENERATOR_SRC).not.toContain("连同文档引用一起提交");
    expect(GENERATOR_SRC).toContain("regen");
  });
});
