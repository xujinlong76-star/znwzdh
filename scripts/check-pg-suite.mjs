#!/usr/bin/env node
/**
 * pre-push 门禁：PG 跨方言套件的"可复刻"左移。
 *
 * 背景（2026-11-29 W101）：PG 跨方言是唯一"不随 next build 修复消失"的稳定红——
 * CI 上 test-postgres 长期卡在 `pnpm test:pg:suite`，而本地一直全绿，因为
 * vitest/esbuild 不做类型检查、且 PG 套件在没有 NAVHUB_TEST_DATABASE_URL 时整体 skip。
 * 这道门禁把能在本机无 PG 环境**确定复刻**的那部分先左移，避免每次都等 CI 排队 30 分钟。
 *
 * 两档，绝不把"没跑"伪装成"通过"：
 *   1) 静态接线检查（不需要 PG，恒跑、恒阻塞）：
 *      - 三个 e2e 套件都登记在 scripts/run-pg-suite.mjs 的清单里（漏登记 = CI 上连
 *        skipped 信号都没有）；
 *      - data-retention 任务唯一的 runRollup 调用点显式传 dialect（PG 建聚合表却
 *        按 SQLite 方言会静默错）；
 *      - JobRunner 复用模块实现，不再维护另一套直连 adapter。
 *      这三条与 apps/api/test 里对应的守卫同判据，但只在这里读源码/目录，不 import
 *      被测模块（避免被 vitest 的 esbuild 去重掩盖）。
 *   2) 真 PG 套件（仅当 NAVHUB_TEST_DATABASE_URL 已设置）：
 *      直接跑 `pnpm test:pg:suite`（= run-pg-suite.mjs，它自带 pg_trgm 预装、冷启动
 *      DDL 预建与"无 URL 即报错"的守卫），CI 与该入口完全同构。
 *
 * 没有 URL 时：静态三条照跑，然后**显式打印**一句 SKIP + 覆盖了什么/没覆盖什么，
 * 并以退出码 0 结束（这是"静态部分通过 + 真 PG 显式跳过"，不是"PG 套件通过"）。
 * 绝不静默跳过——输出必须以 `[pg-prepush] 真 PG 未跑` 开头说清楚。
 *
 * 覆盖不到什么（必须在回执里如实交代）：没有真 PG 时，任何需要连接、真实 DDL、
 * 方言 SQL 语义、事务隔离级别实际行为的回归都覆盖不到——这正是 CI test-postgres
 * 仍不可取消的原因；本门禁只抢在 push 前抓"接线/清单/调用点"这三类静态漂移。
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const P = "[pg-prepush] ";

const ENTRY = "scripts/run-pg-suite.mjs";
const TASK = "apps/api/src/jobs/tasks/data-retention.task.ts";
const RUNNER = "apps/api/src/jobs.ts";
const STORE_TEST_DIR = resolve(ROOT, "packages/store/test");

/** 从入口源码里取出字面量登记的 e2e 文件名（注释里的不算）。 */
export function listedE2e(entrySource) {
  return [...entrySource.matchAll(/"([^"]*\.e2e\.test\.ts)"/g)]
    .map((m) => m[1].split("/").pop())
    .sort();
}

/** 磁盘上真实存在的 e2e 文件名。 */
export function onDiskE2e() {
  return readdirSync(STORE_TEST_DIR).filter((f) => f.endsWith(".e2e.test.ts")).sort();
}

/**
 * 静态契约检查。返回问题数组（空 = 通过）；纯函数式判据便于单测与变异证明。
 * 判据与 apps/api/test/data-retention-rollup-dialect.test.ts、pg-suite-entry.test.ts 同源。
 */
export function staticProblems(entrySource, taskSource, runnerSource, diskNames) {
  const problems = [];
  const listed = listedE2e(entrySource);
  const disk = [...diskNames].sort();
  if (disk.length === 0) problems.push("packages/store/test 下没有 e2e PG 套件（目录读错或被删空）");
  if (JSON.stringify(listed) !== JSON.stringify(disk)) {
    problems.push(
      "e2e 套件登记与磁盘不一致：入口登记=[" + listed.join(",") + "] 磁盘=[" + disk.join(",") + "]",
    );
  }
  const callAt = taskSource.indexOf("await runRollup(adapter,");
  const callCount = taskSource.split("runRollup(").length - 1;
  if (callAt < 0 || callCount !== 1) {
    problems.push("data-retention 任务的 runRollup 调用点必须恰好一处且形如 await runRollup(adapter,（实际 " + callCount + " 处）");
  } else {
    const call = taskSource.slice(callAt, callAt + 700);
    if (!/dialect:\s*ctx\.db\.dialect\s*===\s*"pg"\s*\?\s*"postgres"\s*:\s*"sqlite"/.test(call)) {
      problems.push("runRollup 调用点没有显式传 dialect（PG 聚合表会按 SQLite 方言建）");
    }
  }
  if (!runnerSource.includes("runRetentionMainPhase,") || !runnerSource.includes("previewDataRetention,")) {
    problems.push("JobRunner 未复用模块的 runRetentionMainPhase / previewDataRetention");
  }
  if (runnerSource.includes("function createRetentionAdapter") || runnerSource.includes("await runRollup(")) {
    problems.push("JobRunner 仍维护另一套直连 adapter / runRollup 调用（与模块实现重复）");
  }
  return problems;
}

// 读仓库内指定相对路径的文件内容
function read(rel) {
  return readFileSync(resolve(ROOT, rel), "utf8");
}

/**
 * 入口：先做 PG 套件静态接线检查，未通过返回 1；再按是否配置真库决定跑真 PG 套件或跳过说明。
 * 只读检查 + 可选跑测试套件。
 */
function main() {
  const problems = staticProblems(read(ENTRY), read(TASK), read(RUNNER), onDiskE2e());
  if (problems.length > 0) {
    console.error(P + "❌ 静态接线检查未通过：");
    for (const p of problems) console.error(P + "  - " + p);
    console.error(P + "修复：新增 PG e2e 套件时登记进 " + ENTRY + "；rollup 调用点显式传 dialect；JobRunner 复用模块实现。");
    return 1;
  }
  console.log(P + "✓ 静态接线检查通过（e2e 清单 / runRollup dialect / JobRunner 复用）");

  const url = process.env.NAVHUB_TEST_DATABASE_URL;
  if (!url) {
    console.log(
      [
        P + "⚠️ 真 PG 未跑（SKIP）：未设置 NAVHUB_TEST_DATABASE_URL，本机不具备真 PG 连接条件。",
        P + "  已覆盖：e2e 登记清单、runRollup dialect 调用点、JobRunner 复用（上三条静态检查）。",
        P + "  覆盖不到：真实连接、DDL/迁移、方言 SQL 语义、事务隔离级别等只有跑真库才暴露的回归。",
        P + "  这不是" + '"PG 套件通过"' + "；CI 的 test-postgres 作业仍必须保留并判绿。",
      ].join("\n"),
    );
    return 0;
  }

  console.log(P + "已设置 NAVHUB_TEST_DATABASE_URL，运行真 PG 套件（与 CI 同入口）…");
  const res = spawnSync(process.execPath, ["scripts/run-pg-suite.mjs"], {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (res.status !== 0) {
    console.error(P + "❌ 真 PG 套件失败（exit " + res.status + "）");
    return 1;
  }
  console.log(P + "✓ 真 PG 套件通过");
  return 0;
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    process.exit(main());
  } catch (error) {
    console.error(P + (error instanceof Error ? error.message : String(error)));
    process.exit(2);
  }
}
