/**
 * 网关策略表 × 真实路由清单的覆盖闸门（DS1204-B1）。
 *
 * 背景：web 网关 `/api/hub/*` 的能力判决数据来自生成物
 * `hub-route-policy.generated.ts`，由 `scripts/gen-hub-route-policy.mjs`
 * 正则提取源码注册生成。提取器曾经静默漏掉三类注册：
 *   1. `app.post(` 与路径字符串之间夹 JSDoc 注释的两条 url-health 路由；
 *   2. `app.route({ method: [...], url })` 形态的 better-auth catch-all；
 *   3. `app.route({ method: "GET", url })` 形态的 auth-nh/session。
 * 漏项在网关侧一律 deny（功能走不通），而生成器自己的 `--check` 只比对
 * 「提取结果 vs 生成物」，提取器漏了它也看不出来。本文件把注册期快照
 * `app.routeInventory`（真实路由全集）与生成物逐条对账：任何提取盲区
 * 都会在这里变红，而不是等线上功能 403 才发现。
 *
 * 口径：HEAD/OPTIONS 不进对账——Fastify 自动生成的 HEAD 镜像 GET，
 * 网关判决对 HEAD 走同路径回退（见 hub-route-policy.ts 的 READ_METHODS
 * 分支），生成物只登记声明方法。多方法数组注册（method 逗号拼接）
 * 展开成逐方法条目再对账。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertAllowlistFresh, buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-hub-coverage-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "coverage.db"),
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubCoverageTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

function generatedEntries(): Map<string, string> {
  const text = readFileSync(
    join(process.cwd(), "apps/web-overlay/src/lib/hub-route-policy.generated.ts"),
    "utf8",
  );
  const map = new Map<string, string>();
  for (const m of text.matchAll(/\{ method: "([^"]+)", path: "([^"]+)", scope: "([^"]+)" \}/g)) {
    map.set(`${m[1]} ${m[2]}`, m[3]!);
  }
  return map;
}

function inventoryEntries(): Map<string, string> {
  const map = new Map<string, string>();
  for (const r of app.routeInventory) {
    for (const method of r.method.split(",").map((x) => x.trim().toUpperCase())) {
      if (method === "HEAD" || method === "OPTIONS") continue;
      map.set(`${method} ${r.url}`, r.scope);
    }
  }
  return map;
}

describe("网关策略表覆盖真实路由全集", () => {
  it("每条真实路由都在生成物里、且 scope 一致（提取器无盲区）", () => {
    const generated = generatedEntries();
    const missing: string[] = [];
    const mismatched: string[] = [];
    for (const [key, scope] of inventoryEntries()) {
      const declared = generated.get(key);
      if (declared === undefined) missing.push(key);
      else if (declared !== scope) mismatched.push(`${key}: 生成物 ${declared} ≠ 注册 ${scope}`);
    }
    expect(missing, "生成物漏项（先修提取器再重新生成，不要手改生成物）").toEqual([]);
    expect(mismatched, "生成物 scope 与注册不一致").toEqual([]);
  });

  it("生成物没有已删除路由的残留条目", () => {
    const inventory = inventoryEntries();
    const stale = [...generatedEntries().keys()].filter((key) => !inventory.has(key));
    expect(stale, "生成物残留（路由已删但策略表没重新生成）").toEqual([]);
  });

  it("SCOPE_DEFAULT_ALLOWLIST 没有过期残留（真实完整表对账）", () => {
    // 与 buildServer 启动闸门同一判据、独立入口再对账一遍：白名单每条
    // 必须仍对应一条未显式声明 scope 的真实路由（只减不增）。
    expect(() => assertAllowlistFresh(app.routeInventory)).not.toThrow();
  });
});
