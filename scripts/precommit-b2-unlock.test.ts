/**
 * 方案 B2 全闭环守卫（单37：解除 metrics/docs-index 与 PR 禁带生成物的死锁）：
 *
 * 根因：#1019 已在 CI 侧实施「PR 禁带三件套 + PR 豁免三件套 --check + main 合并后
 * regen-generated-docs 统一重出」，但本地 pre-commit（install-git-hooks.mjs）仍
 * 无条件执行 gen-docs-index/gen-docs-metrics --check，迫使 PR 分支在「本地拦死」
 * 与「CI 拦死」之间二选一、反复依赖 NAVHUB_SKIP_PRECOMMIT=1。
 *
 * 锁定：
 * 1. pre-commit 仅在 main/master 执行三件套 --check；非 main/master（PR/特性分支）
 *    改跑 check-generated-not-in-pr.mjs --staged + 源侧 check-generated-consistency.mjs --source-only；
 * 2. scripts/gates.json 双向登记完整且不再谎称「CI 的 check-web-overlay 作业无条件复跑」；
 * 3. gen-docs-metrics.mjs / gen-docs-index.mjs --check 失败提示指向方案 B2（regen-generated-docs），
 *    不再诱导开发者在 PR 分支提交生成物；
 * 4. 真在临时 Git 仓库用 sh 执行提取出的分支分流逻辑，实证特性分支不死锁、暂存生成物必拦、
 *    main 分支守卫仍严。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractTemplate } from "./lib/gates-registry.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_PATH = join(REPO_ROOT, "scripts/install-git-hooks.mjs");
const GATES_PATH = join(REPO_ROOT, "scripts/gates.json");
const METRICS_GEN_PATH = join(REPO_ROOT, "scripts/gen-docs-metrics.mjs");
const INDEX_GEN_PATH = join(REPO_ROOT, "scripts/gen-docs-index.mjs");

function findSh(): string {
  for (const candidate of [
    "C:/Program Files/Git/bin/sh.exe",
    "C:/Program Files/Git/usr/bin/sh.exe",
    "sh",
  ]) {
    if (candidate === "sh" || existsSync(candidate)) return candidate;
  }
  return "sh";
}

function extractB2Block(precommitTemplate: string): string {
  const start = precommitTemplate.indexOf("_navhub_branch=");
  if (start < 0) return "";
  const end = precommitTemplate.indexOf("\n# 解析级快速门禁", start);
  return precommitTemplate.slice(start, end > start ? end : precommitTemplate.length).trim();
}

let tmpDir: string;

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "navhub-b2-unlock-"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("单37 方案 B2 闭环：解除 pre-commit 与 PR 禁生成物死锁", () => {
  it("install-git-hooks.mjs 按分支分流，且移除过时 check-web-overlay 注释", () => {
    const hooksSrc = readFileSync(HOOKS_PATH, "utf8");
    const tpl = extractTemplate(hooksSrc, "script");
    expect(tpl).not.toBeNull();
    expect(tpl!).toContain("_navhub_branch=");
    expect(tpl!).toContain('if [ "$_navhub_branch" = "main" ] || [ "$_navhub_branch" = "master" ]; then');
    expect(tpl!).toContain("node scripts/check-generated-not-in-pr.mjs --staged || exit 1");
    expect(tpl!).toContain("node scripts/check-generated-consistency.mjs --source-only || exit 1");
    expect(hooksSrc).not.toContain("CI 的 check-web-overlay 作业无条件复跑");
    // 两道 --check 必须位于 main/master 分支内，而非 else（特性分支）或分支外
    const block = extractB2Block(tpl!);
    const elseAt = block.indexOf("\nelse\n");
    expect(elseAt).toBeGreaterThan(-1);
    const trunkPart = block.slice(0, elseAt);
    const prPart = block.slice(elseAt);
    expect(trunkPart).toContain("gen-docs-index.mjs --check");
    expect(trunkPart).toContain("gen-docs-metrics.mjs --check");
    expect(prPart).not.toContain("gen-docs-index.mjs --check");
    expect(prPart).not.toContain("gen-docs-metrics.mjs --check");
    expect(prPart).toContain("check-generated-not-in-pr.mjs --staged");
    expect(prPart).toContain("check-generated-consistency.mjs --source-only");
  });

  it("gates.json 双向登记新 staged 门禁并修正过时说明", () => {
    const gates = JSON.parse(readFileSync(GATES_PATH, "utf8")) as {
      gates: Array<{ name: string; when: string; script?: string; args?: string; why: string }>;
    };
    const staged = gates.gates.filter((g) => g.when === "staged");
    expect(staged.some((g) => g.script === "scripts/check-generated-not-in-pr.mjs" && g.args === "--staged")).toBe(true);
    expect(
      staged.some((g) => g.script === "scripts/check-generated-consistency.mjs" && g.args === "--source-only"),
    ).toBe(true);
    const di = staged.find((g) => g.name === "docs-index-check");
    const dm = staged.find((g) => g.name === "docs-metrics-check");
    expect(di?.why).not.toContain("check-web-overlay 作业无条件复跑");
    expect(dm?.why).not.toContain("check-web-overlay 作业无条件复跑");
    expect(di?.why).toContain("regen-generated-docs");
    expect(dm?.why).toContain("regen-generated-docs");
  });

  it("gen-docs-metrics.mjs 与 gen-docs-index.mjs 失败提示指向方案 B2，不诱导 PR 提交生成物", () => {
    const metricsSrc = readFileSync(METRICS_GEN_PATH, "utf8");
    const indexSrc = readFileSync(INDEX_GEN_PATH, "utf8");
    expect(metricsSrc).not.toContain("连同文档引用一起提交");
    expect(metricsSrc).toContain("regen-generated-docs");
    expect(indexSrc).not.toContain("连同新增文档一起提交");
    expect(indexSrc).toContain("regen-generated-docs");
  });

  it("临时 Git 仓库实跑分流块：特性分支放行正常提交、拦暂存生成物；main 照常拦漂移", () => {
    const tpl = extractTemplate(readFileSync(HOOKS_PATH, "utf8"), "script")!;
    const block = extractB2Block(tpl);
    expect(block.length).toBeGreaterThan(0);

    const repo = join(tmpDir, "repo-sim");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    mkdirSync(join(repo, "apps/web-overlay/src/app"), { recursive: true });
    mkdirSync(join(repo, "docs"), { recursive: true });

    // 模拟：metrics.json / docs-index.json 在当前树已过期（exit 1），
    // source-only 通过（exit 0），check-generated-not-in-pr 复用真实脚本。
    writeFileSync(join(repo, "scripts/gen-docs-index.mjs"), 'console.error("STALE_INDEX"); process.exit(1);\n');
    writeFileSync(join(repo, "scripts/gen-docs-metrics.mjs"), 'console.error("STALE_METRICS"); process.exit(1);\n');
    writeFileSync(
      join(repo, "scripts/check-generated-consistency.mjs"),
      'console.log("SOURCE_ONLY_OK"); process.exit(0);\n',
    );
    writeFileSync(
      join(repo, "scripts/check-generated-not-in-pr.mjs"),
      readFileSync(join(REPO_ROOT, "scripts/check-generated-not-in-pr.mjs"), "utf8"),
    );
    writeFileSync(join(repo, "apps/web-overlay/src/app/foo.tsx"), "export default () => null;\n");
    writeFileSync(join(repo, "docs/metrics.json"), "{}\n");

    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    git("add", "scripts", "docs/metrics.json");
    git("commit", "-q", "-m", "init");

    const sh = findSh();
    const runBlock = () => {
      try {
        const out = execFileSync(sh, ["-c", block], {
          cwd: repo,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        return { status: 0, out };
      } catch (e) {
        const err = e as { status?: number; stdout?: string; stderr?: string };
        return { status: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
      }
    };

    // 1. main 分支暂存 app 路由文件 → 必须触发 docs-index/metrics 拦截
    git("add", "apps/web-overlay/src/app/foo.tsx");
    const onMain = runBlock();
    expect(onMain.status).toBe(1);
    expect(onMain.out).toContain("STALE_INDEX");

    // 2. 切到特性分支，同样暂存 app 路由文件 → 解除死锁，放行（exit 0）
    git("checkout", "-q", "-b", "feat/demo");
    const onFeat = runBlock();
    expect(onFeat.status, onFeat.out).toBe(0);

    // 3. 特性分支误暂存 docs/metrics.json → check-generated-not-in-pr --staged 必拦（exit 1）
    writeFileSync(join(repo, "docs/metrics.json"), '{"dirty":true}\n');
    git("add", "docs/metrics.json");
    const onFeatGen = runBlock();
    expect(onFeatGen.status).toBe(1);
    expect(onFeatGen.out).toContain("docs/metrics.json");
  });
});
