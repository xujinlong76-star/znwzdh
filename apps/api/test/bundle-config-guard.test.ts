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
});
