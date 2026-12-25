import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractRoutes, render } from "./gen-hub-route-policy.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(REPO, "apps/web-overlay/src/lib/hub-route-policy.generated.ts");

/**
 * 网关路由策略表与生成物漂移守卫（W946）。
 * 约束：生成链与调用方 cwd 无关、输出逐字节确定、提取结果无静默漏项。
 * 保留 ADR-0014 口径：HEAD 孪生路由由判决层继承 GET scope，不写入 HUB_ROUTES。
 */
describe("gen-hub-route-policy：cwd 无关与生成物确定性", () => {
  it("--check 在任意 cwd（含 scripts/）下都能通过，不因相对路径崩在 ENOENT", () => {
    const out = execFileSync(process.execPath, [join(REPO, "scripts/gen-hub-route-policy.mjs"), "--check"], {
      cwd: join(REPO, "scripts"),
      encoding: "utf8",
    });
    expect(out).toMatch(/OK（\d+ 条路由）/);
  });

  it("render(extractRoutes()) 与已提交生成物逐字节一致（禁止静默漂移）", () => {
    expect(render(extractRoutes())).toBe(readFileSync(OUT, "utf8"));
  });

  it("提取结果按 method+path 去重、scope 全在允许集合、覆盖历史漏提取样本", () => {
    const routes = extractRoutes();
    expect(routes.length).toBeGreaterThan(400);
    const keys = routes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size, "出现重复 method+path 登记").toBe(keys.length);
    for (const r of routes) expect(["public", "read", "write", "admin"], r.path).toContain(r.scope);
    const has = (method: string, path: string) => keys.includes(`${method} ${path}`);
    // DS1204-B1：app.post( 与路径间夹 JSDoc / app.route 数组方法曾静默漏提取
    expect(has("POST", "/api/plugins/url-health/jobs")).toBe(true);
    expect(has("GET", "/api/plugins/url-health/metrics")).toBe(true);
    expect(has("GET", "/api/auth/*")).toBe(true);
  });
});
