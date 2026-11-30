#!/usr/bin/env node
/**
 * 类型检查门禁：只用 TypeScript 5.9.3 跑 @navhub/* 的 `tsc --noEmit`。
 *
 * 2026-11-30 裁决（W1-04 选 A 锁回 5.9.3，顺带解 W1-01）：
 *   - 此前门禁曾用 TS 7 别名（npm:typescript@7.0.2，native）提速
 *     约 7×，但 typescript-eslint 的 peer 仍要求 typescript <6.1，CI #1955
 *     九败同源；且别名包与根 `typescript` 同时提供 `tsc` bin，pnpm 提升时
 *     别名包赢了根 `.bin/tsc`，根下任何裸 `tsc` 实际跑的都是 TS 7。
 *   - 锁回后门禁与 lint / Next / 构建工具统一用 5.9.3，TS 7 别名
 *     已删除，根 `.bin/tsc` 即 5.9.3，不再有 bin 冲突。代价是门禁由约 8.5s
 *     回到约 60s（5.9.3 全量，旧机实测；本机高负载下实测约 224s，见 lane 笔记）；
 *     TS 7 迁移待 typescript-eslint 支持 TS 7 后再裁决，冻结任何
 *     Dependabot 的 TS 大组升级。
 *
 * 用法：
 *   node scripts/typecheck.mjs          # 逐包 typecheck
 *   node scripts/typecheck.mjs --list   # 只列出发现的 @navhub/* 包（供测试）
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TSC = join(ROOT, "node_modules/typescript/bin/tsc");

if (!existsSync(TSC)) {
  console.error("[typecheck] 未找到 typescript，请先 pnpm install");
  process.exit(1);
}

function discoverPackages(includeWeb = false) {
  const found = [];
  for (const parent of ["apps", "packages"]) {
    const base = join(ROOT, parent);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(base, entry.name);
      const pkgPath = join(dir, "package.json");
      const tsconfigPath = join(dir, "tsconfig.json");
      if (!existsSync(pkgPath) || !existsSync(tsconfigPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (entry.name === "web-overlay") continue;
      if (typeof pkg.name === "string" && (pkg.name.startsWith("@navhub/") || (includeWeb && pkg.name === "navsphere"))) {
        found.push({ dir, name: pkg.name });
      }
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

const includeWeb = process.argv.includes("--with-web") || process.argv.includes("--all");
const packages = discoverPackages(includeWeb);
if (packages.length === 0) {
  console.error("[typecheck] 未发现 @navhub/* 包");
  process.exit(1);
}

if (process.argv.includes("--list")) {
  for (const pkg of packages) console.log(`${pkg.name} ${relative(ROOT, pkg.dir)}`);
  process.exit(0);
}

const started = Date.now();
let failed = 0;
for (const pkg of packages) {
  console.log(`[typecheck] ${pkg.name}（${relative(ROOT, pkg.dir)}）`);
  try {
    execFileSync(process.execPath, [TSC, "--noEmit", "-p", join(pkg.dir, "tsconfig.json")], {
      cwd: ROOT,
      stdio: "inherit",
    });
  } catch {
    failed += 1;
  }
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
if (failed > 0) {
  console.error(`[typecheck] 失败：${failed}/${packages.length} 个包（${seconds}s）`);
  process.exit(1);
}
console.log(`[typecheck] 通过：${packages.length} 个包（${seconds}s，TypeScript 5.9.3）`);
