/**
 * API bundle 配置守卫（2026-12-12 增量同步线实测两处缺陷）：
 * ① bundle 横幅 `import { createRequire }` 与源码 facet-backfill.ts 的同名
 *    顶层导入重复声明，产物启动即 SyntaxError（node --check 实测
 *    "Identifier 'createRequire' has already been declared"）。
 * ② bundle externals 含 nodemailer/pg 等纯 JS 包，服务器 node_modules
 *    没有这些包且 nodemailer 为顶层静态导入，启动 ERR_MODULE_NOT_FOUND。
 * 修复口径：横幅用别名导入 createRequire；externals 只留原生模块
 * better-sqlite3 / sqlite-vec（服务器仅备这两者），其余全部打包。
 * 本守卫钉住该口径：任一回退（裸 createRequire 横幅、新增非原生
 * external）即红。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(
  readFileSync(join(process.cwd(), "apps/api/package.json"), "utf8"),
) as { scripts?: Record<string, string> };
const bundle = pkg.scripts?.bundle ?? "";
const ciBuild = readFileSync(
  join(process.cwd(), "scripts/ci-build-release.mjs"),
  "utf8",
);

const NATIVE_EXTERNALS = new Set(["better-sqlite3", "sqlite-vec"]);

describe("apps/api bundle 配置守卫", () => {
  it("bundle 脚本存在且走 esbuild", () => {
    expect(bundle).toContain("esbuild");
  });

  it("横幅 createRequire 必须别名导入（防与源码重复声明）", () => {
    expect(bundle).not.toMatch(/import\s*\{\s*createRequire\s*\}/);
    expect(bundle).toMatch(/createRequire\s+as\s+\w+/);
  });

  it("externals 只允许原生模块 better-sqlite3 / sqlite-vec", () => {
    const externals = [...bundle.matchAll(/--external:([^\s"]+)/g)].map(
      (m) => m[1],
    );
    expect(externals.length).toBeGreaterThan(0);
    for (const ext of externals) {
      expect(NATIVE_EXTERNALS.has(ext), `非原生 external: ${ext}`).toBe(true);
    }
    expect(externals).toContain("better-sqlite3");
    expect(externals).toContain("sqlite-vec");
  });

  it("nodemailer 等纯 JS 包不得 external（服务器无此包会启动即崩）", () => {
    expect(bundle).not.toContain("--external:nodemailer");
    expect(bundle).not.toContain("--external:pg");
    expect(bundle).not.toContain("--external:@libsql/client");
  });

  // 2026-12-24 both 部署 #333 实测：CI 构建脚本 scripts/ci-build-release.mjs
  // 的 external 列表与本文件守卫的 bundle 脚本分叉，多出 onnxruntime-common
  // 与 @navhub/core。@huggingface/transformers 的 node 入口顶层静态 import
  // onnxruntime-common，esbuild 把 external 静态 import 提升到产物顶层，
  // 服务器 api 只有 main.mjs + 原生包 node_modules，启动即
  // ERR_MODULE_NOT_FOUND，wait_ready 超时回滚。守卫必须同时钉住 CI 构建
  // 脚本：external 只允许原生二进制包（onnxruntime-node 含 .node 原生库、
  // 经 requireFromHere 惰性加载，external 仅作声明；onnxruntime-common 是
  // 纯 JS 必须打包进 main.mjs）。
  it("ci-build-release externals 只允许原生包（防与 bundle 脚本分叉）", () => {
    const match = ciBuild.match(/external:\s*\[([\s\S]*?)\]/);
    expect(match, "ci-build-release.mjs 未找到 external 列表").not.toBeNull();
    const externals = [...match![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const allowed = new Set([
      "better-sqlite3",
      "sqlite-vec",
      "sqlite-vec-linux-x64",
      "onnxruntime-node",
    ]);
    for (const ext of externals) {
      expect(allowed.has(ext), `非原生 external: ${ext}`).toBe(true);
    }
    expect(externals).not.toContain("onnxruntime-common");
    expect(externals).not.toContain("@navhub/core");
  });

  it("ci-build-release 构建后须校验产物顶层 import（缺包在 CI 红、不上生产）", () => {
    expect(ciBuild).toContain("verifyBundleTopLevelImports");
  });
});
