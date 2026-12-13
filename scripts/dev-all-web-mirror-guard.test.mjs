/**
 * dev-all Web 镜像缺失守卫（fix/local-dev-1208）。
 *
 * apps/web 是生成目录（vendor:web / mirror:web 产物）：全新检出只有 24 个已跟踪文件，
 * 缺少根布局时 Next 全站 500（"page.tsx doesn't have a root layout"），而 API 仍正常
 * 启动，极易误判为代码问题（2026-12-08 本地起站实测）。dev-all 必须在启动任何子进程
 * 前先行拦截，给出可执行修复命令。本守卫只认代码行（剥注释后断言），防回归删除。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEV_ALL = join(REPO_ROOT, "scripts/dev-all.mjs");

function codeLines(src) {
  return src
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, "").trim())
    .filter((l) => l.length > 0);
}

describe("dev-all 拦截缺失的 Web 镜像", () => {
  it("启动子进程前检查 apps/web/src/app/layout.tsx 是否存在", () => {
    const lines = codeLines(readFileSync(DEV_ALL, "utf8"));
    const pathLine = lines.find((l) => l.includes("apps/web/src/app/layout.tsx"));
    expect(pathLine, "dev-all.mjs 应引用 apps/web/src/app/layout.tsx").toBeTruthy();
    const checkLine = lines.find((l) => l.includes("existsSync(webLayout)"));
    expect(checkLine, "dev-all.mjs 应用 existsSync 检查该布局文件是否存在").toBeTruthy();
  });

  it("缺失时退出码 1 且提示 vendor:web / mirror:web", () => {
    const src = readFileSync(DEV_ALL, "utf8");
    expect(src).toContain("process.exit(1)");
    expect(src).toContain("pnpm vendor:web");
    expect(src).toContain("pnpm mirror:web");
  });

  it("守卫在 spawn API 子进程之前（fail fast，不起半截服务）", () => {
    const src = readFileSync(DEV_ALL, "utf8");
    const guardAt = src.indexOf("apps/web/src/app/layout.tsx");
    const spawnAt = src.indexOf('spawn(\n  process.execPath,\n  ["src/main.ts"]');
    expect(guardAt, "应找到镜像守卫").toBeGreaterThan(-1);
    expect(spawnAt, "应找到 API 子进程 spawn").toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(spawnAt);
  });
});
