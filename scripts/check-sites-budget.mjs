#!/usr/bin/env node
/**
 * /sites 首屏 JS 预算复核（prod 构建清单口径，未压缩字节）。
 *
 * 背景（2026-12-01 深扫性能验证线）：/sites 预算 978,944 B（scripts/bundle-budget.json）
 * 在 dev 栈上无法验证——dev 分包未压缩、解码后 5.8–6.3 MB，口径与 prod 预算不同。
 * 正确路径是 prod 构建后用 scripts/check-bundle-budget.mjs 的 Turbopack 口径
 * （build-manifest rootMainFiles + page_client-reference-manifest − 异步 chunk）
 * 静态复核。本脚本是该检查的 /sites 专属薄壳：只读、不改预算、不改产物。
 *
 * 用法：
 *   1) 构建前端：pnpm --filter navsphere build
 *   2) node scripts/check-sites-budget.mjs [--distDir=.next] [--max-bytes=N]
 *      --distDir   构建目录（默认 .next；也可用 NEXT_DIST_DIR 环境变量）
 *      --max-bytes 覆盖预算字节数（仅供测试超标路径；默认读 bundle-budget.json 的 /sites）
 *
 * 退出码：0 = /sites 与 /sites/p/[n] 均在预算内；1 = 有路由超标；2 = 用法错误或产物缺失。
 */
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const budgetPath = join(root, "scripts", "bundle-budget.json");
const checkerPath = join(root, "scripts", "check-bundle-budget.mjs");

const argv = process.argv.slice(2);
const flagValue = (name) => {
  const eq = argv.find((a) => a.startsWith(name + "="));
  if (eq !== undefined) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : "";
};
const distDir = flagValue("--distDir") || process.env.NEXT_DIST_DIR || ".next";
const maxBytesRaw = flagValue("--max-bytes");
for (const a of argv) {
  if (a.startsWith("--") && !a.startsWith("--distDir") && !a.startsWith("--max-bytes")) {
    console.error(`[sites-budget] 不认识的参数：${a}（可用：--distDir= / --max-bytes=）`);
    process.exit(2);
  }
}
if (!existsSync(checkerPath) || !existsSync(budgetPath)) {
  console.error("[sites-budget] 缺少 scripts/check-bundle-budget.mjs 或 scripts/bundle-budget.json");
  process.exit(2);
}
const budgets = JSON.parse(readFileSync(budgetPath, "utf8"));
const budget = maxBytesRaw ? Number(maxBytesRaw) : budgets?.routes?.["/sites"];
if (!Number.isFinite(budget) || budget <= 0) {
  console.error("[sites-budget] 预算不可读（bundle-budget.json 的 /sites 或 --max-bytes）");
  process.exit(2);
}
const run = spawnSync(process.execPath, [checkerPath, "--json"], {
  cwd: root,
  env: { ...process.env, NEXT_DIST_DIR: distDir },
  encoding: "utf8",
});
if (run.error || run.status === null) {
  console.error("[sites-budget] 预算检查器无法运行：", run.error?.message ?? "unknown");
  process.exit(2);
}
let measured;
try {
  measured = JSON.parse(run.stdout);
} catch {
  console.error(
    "[sites-budget] 预算检查器未输出合法 JSON（distDir 可能不存在或构建产物缺失）：",
    (run.stderr || "").trim().slice(-500),
  );
  process.exit(2);
}
const routes = new Map((measured.routes ?? []).map((r) => [r.route, r.bytes]));
const targets = ["/sites", "/sites/p/[n]"];
let fail = false;
for (const route of targets) {
  const bytes = routes.get(route);
  if (typeof bytes !== "number") {
    console.error(`[sites-budget] 产物中未找到路由 ${route}（distDir=${distDir}，bundler=${measured.bundler ?? "?"}）`);
    process.exit(2);
  }
  const ok = bytes <= budget;
  if (!ok) fail = true;
  console.log(
    `[sites-budget] ${ok ? "✓" : "✗"} ${route}: ${bytes} B / 预算 ${budget} B（${
      ok ? "余量 " + (budget - bytes) + " B" : "超 " + (bytes - budget) + " B"
    }）`,
  );
}
console.log(
  `[sites-budget] ${fail ? "超标" : "全部在预算内"}（distDir=${distDir}，bundler=${measured.bundler ?? "?"}，口径：未压缩首屏 JS）`,
);
process.exit(fail ? 1 : 0);
