#!/usr/bin/env node
/**
 * W964 · 网关 HEAD 孪生路由回归只读核验脚本（纯只读，不改仓库任何文件）。
 *
 * 从指定 git ref 读取 apps/web-overlay/src/lib/hub-route-policy.ts 与
 * hub-route-policy.generated.ts，在 OS 临时目录构造最小 ESM 副本后调用真实
 * decideHubRequest，对 W895 审计中 19 条曾被误拦的 public HEAD 路径逐条判定。
 *
 * 用法：
 *   node --experimental-strip-types scripts/verify-head-twin-scope.mjs --ref=898b606c4
 *   node --experimental-strip-types scripts/verify-head-twin-scope.mjs --ref=6609b1122
 * 退出码：19 条全部 public → 0；任一条非 public → 1；读取/执行异常 → 2。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REF_ARG = process.argv.find((a) => a.startsWith("--ref="));
const REF = REF_ARG ? REF_ARG.slice(6) : "HEAD";

/** W895 审计实证：898b606c4 上被「同路径最严 scope」误拦为 admin 的 19 条 public HEAD 路由 */
export const REGRESSION_PATHS = Object.freeze([
  "/api/sites/:id",
  "/api/categories",
  "/api/categories/page",
  "/api/categories/counts",
  "/api/categories/skos",
  "/api/categories/:id",
  "/api/tags/resolve",
  "/api/sites/:id/facets",
  "/api/sites/:id/relations",
  "/api/collections",
  "/api/collections/:slug",
  "/api/submissions/feedback",
  "/api/plugins/mine",
  "/api/plugins/search",
  "/api/plugins/installed",
  "/api/plugins/:slug",
  "/api/plugins/taps/public",
  "/api/plugins/:slug/audit",
  "/api/sites/duplicates",
]);

function readBlob(ref, path) {
  return execFileSync("git", ["-C", ROOT, "show", `${ref}:${path}`], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function concrete(path) {
  return path.replace(/^\/api\/?/, "").split("/").filter(Boolean).map((s) => (s.startsWith(":") ? "sample" : s));
}

let tmp = "";
try {
  const impl = readBlob(REF, "apps/web-overlay/src/lib/hub-route-policy.ts");
  const generated = readBlob(REF, "apps/web-overlay/src/lib/hub-route-policy.generated.ts");
  tmp = mkdtempSync(join(tmpdir(), "navhub-head-twin-"));
  // Node ESM 需显式 .ts 扩展名；仅改写临时副本的 import 说明符，不触碰仓库文件
  const patched = impl.replace("./hub-route-policy.generated'", "./hub-route-policy.generated.ts'");
  if (patched === impl) throw new Error("找不到 hub-route-policy.generated 的 import 说明符");
  writeFileSync(join(tmp, "hub-route-policy.ts"), patched, "utf8");
  writeFileSync(join(tmp, "hub-route-policy.generated.ts"), generated, "utf8");
  const { decideHubRequest } = await import(pathToFileURL(join(tmp, "hub-route-policy.ts")).href);
  console.log(`# REF=${REF} PATHS=${REGRESSION_PATHS.length} METHOD=HEAD EXPECTED=public`);
  let pass = 0;
  const failed = [];
  for (const path of REGRESSION_PATHS) {
    const d = decideHubRequest(concrete(path), "HEAD");
    const ok = d.access === "public";
    if (ok) pass += 1; else failed.push(path);
    console.log(`${ok ? "PASS" : "FAIL"} | HEAD ${path} | actual=${d.access} | ${d.reason}`);
  }
  console.log(`# SUMMARY REF=${REF} TOTAL=${REGRESSION_PATHS.length} PASS=${pass} MISBLOCKED=${failed.length}`);
  process.exitCode = failed.length === 0 ? 0 : 1;
} catch (error) {
  console.error("[verify-head-twin-scope] ERROR:", error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}
