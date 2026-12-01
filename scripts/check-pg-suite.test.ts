import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listedE2e, onDiskE2e, staticProblems } from "./check-pg-suite.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * PG pre-push 门禁的判据测试。
 *
 * 这里只测"无 PG 也能确定复刻"的静态判据：这是本机没有 psql/docker/5432 时
 * 唯一能自证的部分。真 PG 套件（连接/DDL/事务语义）不在本测试覆盖内——
 * 它必须由 CI 的 test-postgres 作业判绿，这点在 check-pg-suite.mjs 的输出里显式声明。
 */
describe("PG pre-push 静态判据", () => {
  const entry = readFileSync(resolve(ROOT, "scripts/run-pg-suite.mjs"), "utf8");
  const task = readFileSync(resolve(ROOT, "apps/api/src/jobs/tasks/data-retention.task.ts"), "utf8");
  const runner = readFileSync(resolve(ROOT, "apps/api/src/jobs.ts"), "utf8");

  it("仓库现状：三处静态判据全绿（入口清单/方言/JobRunner 复用）", () => {
    expect(staticProblems(entry, task, runner, onDiskE2e())).toEqual([]);
  });

  it("入口登记的 e2e 清单与磁盘逐个相等（漏登记 = CI 连 skipped 信号都没有）", () => {
    expect(listedE2e(entry)).toEqual(onDiskE2e());
    expect(onDiskE2e()).toContain("pg-dialect.e2e.test.ts");
  });

  it("变异：入口清单删一个 e2e 文件 → 红（证明这条判据不是空跑）", () => {
    const mutated = entry.replace('"packages/store/test/rollup-pg.e2e.test.ts",\n', "");
    expect(mutated).not.toBe(entry);
    const problems = staticProblems(mutated, task, runner, onDiskE2e());
    expect(problems.some((p) => p.includes("e2e 套件登记与磁盘不一致"))).toBe(true);
  });

  it("变异：runRollup 调用点去掉 dialect → 红", () => {
    const mutated = task.replace('dialect: ctx.db.dialect === "pg" ? "postgres" : "sqlite",', "dialect: undefined,");
    expect(mutated).not.toBe(task);
    const problems = staticProblems(entry, mutated, runner, onDiskE2e());
    expect(problems.some((p) => p.includes("没有显式传 dialect"))).toBe(true);
  });

  it("变异：JobRunner 重新内联直连 adapter → 红", () => {
    const mutated = runner + "\nfunction createRetentionAdapter() {}\n";
    const problems = staticProblems(entry, task, mutated, onDiskE2e());
    expect(problems.some((p) => p.includes("JobRunner 仍维护另一套直连 adapter"))).toBe(true);
  });

  it("变异：磁盘为空 → 红（不能让空目录把'什么都没查'当通过）", () => {
    expect(staticProblems(entry, task, runner, []).some((p) => p.includes("没有 e2e PG 套件"))).toBe(true);
  });
});
