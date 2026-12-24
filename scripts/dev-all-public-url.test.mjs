/**
 * dev-all publicUrl 对齐守卫（fix/admin-seed-e2e-1205）。
 *
 * better-auth 以 NAVHUB_PUBLIC_URL 为 baseURL 做 Origin 校验。浏览器 Origin 是
 * Web 源（localhost:WEB_PORT），API 默认 publicUrl=localhost:8787 时登录恒
 * Invalid origin（E2E 实测：播种与 A0 均修复后旁路仍被拒，日志
 * "Invalid origin: http://localhost:3000"）。dev-all 起 API 时必须把
 * NAVHUB_PUBLIC_URL 默认对齐 Web 源；部署 env 显式给出时以 env 为准。
 * 本守卫只认代码行（剥注释后断言），防回归删除。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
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

describe("dev-all 给 API 对齐 publicUrl", () => {
  it("API 子进程 env 含 NAVHUB_PUBLIC_URL 且默认取 webUrl", () => {
    const lines = codeLines(readFileSync(DEV_ALL, "utf8"));
    const hit = lines.find((l) => l.includes("NAVHUB_PUBLIC_URL"));
    expect(hit, "dev-all.mjs 应给 API 子进程设置 NAVHUB_PUBLIC_URL").toBeTruthy();
    expect(hit).toContain("webUrl");
    // env 显式给出时优先（部署口径不被本地默认覆盖）
    expect(hit).toContain("process.env.NAVHUB_PUBLIC_URL");
  });

  it("webUrl 由 WEB_PORT 构成（与浏览器 Origin 同源）", () => {
    // 原始行断言：模板串含 //localhost，注释剥离会误切，故不走 codeLines
    const hit = readFileSync(DEV_ALL, "utf8").split("\n").find((l) => l.includes("const webUrl"));
    expect(hit).toBeTruthy();
    expect(hit).toContain("WEB_PORT");
  });
});
