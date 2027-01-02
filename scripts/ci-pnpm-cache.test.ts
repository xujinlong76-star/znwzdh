/** 缓存是加速依赖装配，不是替代门禁。预热、恢复、真实安装及汇总四面须一致。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseWorkflow, splitJobSteps, stripYamlCommentLines } from "./lib/ci-workflow.mjs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ci = read(".github/workflows/ci.yml");
const workflow = parseWorkflow(ci);
const jobs = workflow.jobs;
const warm = jobs.find((job) => job.name === "warm-pnpm-store")!;
const store = ".cache/pnpm-ci-store";
const key = "pnpm-store-v11-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json') }}";
const install = `pnpm install --frozen-lockfile --prefer-offline --store-dir=${store}`;
const readers = [
  "test-sqlite", "test-postgres", "test-web", "check-isr-live", "check-web-overlay",
  "test-e2e", "audit", "coverage", "test-responsive-pr", "mcp-http-smoke",
];

function assertRestoreAndInstall(block: string) {
  const steps = splitJobSteps(stripYamlCommentLines(block));
  const restoreIndex = steps.findIndex((step) => step.includes("uses: actions/cache/restore@"));
  const installIndex = steps.findIndex((step) => step.includes("run: " + install));
  expect(restoreIndex).toBeGreaterThanOrEqual(0);
  expect(installIndex).toBeGreaterThan(restoreIndex);
  const restore = steps[restoreIndex]!;
  expect(restore).toContain("path: " + store);
  expect(restore).toContain("key: " + key);
  expect(restore).not.toMatch(/restore-keys:|node_modules/);
  const installStep = steps[installIndex]!;
  // 缓存命中也不能跳过真实 frozen install，不能吞错、不能关闭 lifecycle。
  expect(installStep).not.toMatch(/\bif:|continue-on-error|--ignore-scripts|\|\|/);
}

describe("统一 CI pnpm store 预热与恢复", () => {
  it("hosted 官方源在冷缓存时预取锁定包，且不修改 lockfile", () => {
    expect(warm.block).toMatch(/^\s*runs-on:\s*ubuntu-latest\s*$/m);
    expect(warm.block).not.toContain("self-hosted");
    expect(warm.block).toContain("NPM_CONFIG_REGISTRY: https://registry.npmjs.org/");
    expect(warm.block).toContain("needs: [changes]");
    expect(warm.block).toContain("if: needs.changes.outputs.docs_only != 'true'");
    const steps = splitJobSteps(warm.block);
    const restore = steps.findIndex((step) => step.includes("uses: actions/cache/restore@"));
    const fetch = steps.findIndex((step) => step.includes("pnpm fetch --ignore-scripts"));
    const save = steps.findIndex((step) => step.includes("uses: actions/cache/save@"));
    expect(restore).toBeGreaterThanOrEqual(0);
    expect(fetch).toBeGreaterThan(restore);
    expect(save).toBeGreaterThan(fetch);
    expect(steps[fetch]).toContain("if: steps.pnpm-cache.outputs.cache-hit != 'true'");
    expect(steps[fetch]).toContain(`pnpm fetch --ignore-scripts --store-dir=${store}`);
    expect(steps[fetch]).toContain("git diff --exit-code -- pnpm-lock.yaml");
    for (const index of [restore, save]) {
      expect(steps[index]).toContain("path: " + store);
      expect(steps[index]).toContain("key: " + key);
    }
  });

  it("仅主分支 push 且未命中时由预热作业写入，PR 与其他读者禁止写缓存", () => {
    const writers = jobs.filter((job) => job.block.includes("uses: actions/cache/save@"));
    expect(writers.map((job) => job.name)).toEqual(["warm-pnpm-store"]);
    expect(ci.match(/uses: actions\/cache\/save@/g)).toHaveLength(1);
    const save = splitJobSteps(warm.block).find((step) => step.includes("uses: actions/cache/save@"))!;
    expect(save).toContain("if: github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master') && steps.pnpm-cache.outputs.cache-hit != 'true'");
    expect(save).not.toMatch(/always\(\)|continue-on-error/);
  });

  it("全部安装作业依赖预热且使用相同编址，docs-only 与原门禁保持不变", () => {
    expect(jobs.filter((job) => /run: pnpm install --frozen-lockfile/.test(job.block)).map((job) => job.name).sort()).toEqual([...readers].sort());
    for (const name of readers) {
      const block = jobs.find((job) => job.name === name)!.block;
      expect(block).toContain("needs: [changes, warm-pnpm-store]");
      expect(block).toContain("if: needs.changes.outputs.docs_only != 'true'");
      assertRestoreAndInstall(block);
    }
  });

  it.each(["diy-layout-e2e.yml", "responsive-nightly.yml"])("%s 复用新缓存，不写缓存", (file) => {
    const source = read(".github/workflows/" + file);
    assertRestoreAndInstall(source);
    expect(source).not.toMatch(/uses: actions\/cache\/save@|~\/\.local\/share\/pnpm\/store/);
  });

  it("预热失败、取消或非文档任务跳过均不能让 ci-passed 绿", () => {
    expect(workflow.needs).toContain("warm-pnpm-store");
    const aggregate = workflow.ciPassedBlock!;
    expect(aggregate).toContain("if: always()");
    // 聚合闸现行形态：结果经 env 注入，require() 逐项严格判定（失败/取消/缺失均 exit 1）；
    // 非文档路径 require warm-pnpm-store success，纯文档路径 require skipped，二者缺一不可。
    expect(aggregate).toContain("RESULT_WARM_PNPM_STORE: ${{ needs.warm-pnpm-store.result }}");
    expect(aggregate).toContain('require warm-pnpm-store success "${RESULT_WARM_PNPM_STORE-}"');
    expect(aggregate).toContain('require warm-pnpm-store skipped "${RESULT_WARM_PNPM_STORE-}"');
    expect(aggregate).toContain("exit 1");
    const gates = JSON.parse(read("scripts/gates.json"));
    expect(gates.gates).toContainEqual(expect.objectContaining({ job: "warm-pnpm-store", when: "ci", blocks: true }));
  });

  it("pnpm 11 下载参数在有效配置位置，缓存不入 Git/容器上下文", () => {
    const config = read("pnpm-workspace.yaml");
    expect(config).toMatch(/^fetchTimeout: 600000$/m);
    expect(config).toMatch(/^fetchRetries: 5$/m);
    expect(config).toMatch(/^fetchRetryMaxtimeout: 180000$/m);
    expect(ci).not.toMatch(/^  NPM_CONFIG_FETCH_(TIMEOUT|RETRIES):/m);
    expect(read(".gitignore")).toMatch(/^\.cache\/$/m);
    expect(read(".dockerignore")).toMatch(/^\.cache\/pnpm-ci-store$/m);
  });
});
