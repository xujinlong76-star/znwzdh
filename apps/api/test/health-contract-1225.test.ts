/**
 * /api/health API 层三态契约守卫（W919/W930 · 2026-12-25）。
 *
 * 依据：deliverables/backend/health-degraded根因核查-1225.md §四 R1 与 §五 H6–H9，
 * 以及同批交付的 deliverables/backend/health-api三态契约草案-1225.md。
 *
 * 关键事实（本单只读基线，禁改 apps/api/src/routes/health.ts 线上响应契约）：
 *   - health.ts:36-43 中 cachedSiteStats 失败只把 dbOk 置 false；
 *   - health.ts:72 硬编码 ok:true，且全响应无 status/degraded 字段；
 *   - Web 层 W898 已修（route.ts 读取 hub.db），但 API 层本身仍 fail-open。
 *
 * 因此本文件包含两类用例：
 *   1. 当前契约已满足的基线用例（健康态 /api/health、DB 故障时 /api/ready 503）；
 *   2. 明确标注为「待契约生效的 RED 守卫」的 H6 用例：db.ok:false 不得被匿名
 *      视为健康。激活条件：apps/api/src/routes/health.ts 实现三态契约
 *      （ok/degraded/unavailable，db.ok:false 时至少降级或拒绝），届时该用例
 *      自然转绿；在此之前保持 RED，不许改断言凑绿。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { resetStatsCacheForTest } from "../src/stats-cache.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-health-contract-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
      corsOrigins: ["*"],
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetStatsCacheForTest(ctx);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("/api/health 三态契约：当前基线", () => {
  it("DB 正常时 /api/health 200 且 ok:true、db.ok:true", async () => {
    resetStatsCacheForTest(ctx);
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; db?: { ok?: boolean } };
    expect(body.ok).toBe(true);
    expect(body.db?.ok).toBe(true);
  });

  it("H6 就绪面：DB ping 失败时 /api/ready 503 且 ok:false（fail-closed 已成立）", async () => {
    vi.spyOn(ctx.repo, "raw").mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT 1 AS ok")) throw new Error("db down");
      return [];
    });
    const res = await app.inject({ method: "GET", url: "/api/ready" });
    expect(res.statusCode).toBe(503);
    const body = res.json() as { ok: boolean; db?: { ok?: boolean } };
    expect(body.ok).toBe(false);
    expect(body.db?.ok).toBe(false);
  });
});

describe("/api/health 三态契约：待契约生效的 RED 守卫（H6/H7/H8）", () => {
  it("db.ok:false 不得被匿名视为健康：必须显式 degraded/unavailable 或 ok:false", async () => {
    // 激活条件：health.ts 实现 §五 H6 三态契约后本用例转绿。
    // 当前 health.ts:72 恒 ok:true、无 status 字段，故本用例保持 RED（已知 fail-open）。
    vi.spyOn(ctx.repo, "stats").mockRejectedValue(new Error("db stats unavailable"));
    resetStatsCacheForTest(ctx);
    const res = await app.inject({ method: "GET", url: "/api/health" });
    const body = res.json() as { ok?: boolean; status?: string; db?: { ok?: boolean } };
    expect(body.db?.ok).toBe(false);
    expect(body.ok === false || body.status === "degraded" || body.status === "unavailable").toBe(true);
  });
});
