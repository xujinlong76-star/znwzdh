/**
 * CTR 先验聚合的 API 真实路径（P1-1 1e 聚合层）。
 *
 * 锁三件事（全部走真实 HTTP + 真实库，不 mock 仓储）：
 *   1. POST /api/events 的 impression 事件带 position 落库（曝光分母的
 *      原始证据；改动前前端零发送、服务端无从计数）；
 *   2. search_ctr_aggregate 作业可入队且 handler 真跑：合成点击流经
 *      HTTP 落库后跑一轮聚合，query_site_ctr 计数与分数正确；
 *   3. 聚合审计事件 search_ctr_aggregate 落库（运维面可区分「跑了」
 *      与「没跑」）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { handleSearchCtrAggregate } from "../src/jobs/tasks/search-ctr-aggregate.task.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-ctr-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      sqlitePath: join(dir, "ctr.db"),
      embedding: {
        model: "m",
        endpoint: "https://hf-mirror.com",
        dtype: "q8" as const,
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      corsOrigins: ["*"],
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

async function postEvent(payload: Record<string, unknown>): Promise<void> {
  const res = await app.inject({ method: "POST", url: "/api/events", payload });
  expect(res.statusCode, res.body).toBe(200);
}

describe("search_ctr_aggregate 真实路径", () => {
  it("impression 带 position 经 HTTP 落库，聚合后计数与分数正确", async () => {
    // 合成流：搜索 5 次、site-a 曝光 5 次点击 4 次、site-b 曝光 5 次点击 1 次
    for (let i = 0; i < 5; i++) {
      await postEvent({ kind: "impression", siteId: "site-a", query: "镜像站", channel: "exact", position: 1 });
      await postEvent({ kind: "impression", siteId: "site-b", query: "镜像站", channel: "fts", position: 2 });
    }
    for (let i = 0; i < 4; i++) {
      await postEvent({ kind: "click", siteId: "site-a", query: "镜像站", channel: "exact", position: 1 });
    }
    await postEvent({ kind: "click", siteId: "site-b", query: "镜像站", channel: "fts", position: 2 });
    // search 事件由 /api/search 服务端记录，此处直接落库等价造数
    for (let i = 0; i < 5; i++) {
      await ctx.repo.recordEvent("search", { query: "镜像站" });
    }

    const metaRows = await ctx.repo.raw(
      "SELECT meta FROM events WHERE kind = 'impression' AND site_id = 'site-a' LIMIT 1",
    );
    expect(JSON.parse(String(metaRows[0]!.meta))).toMatchObject({ position: 1 });

    await handleSearchCtrAggregate(ctx);

    const a = await ctx.repo.getQuerySiteCtr("镜像站", "site-a");
    const b = await ctx.repo.getQuerySiteCtr("镜像站", "site-b");
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a!.clicks).toBeCloseTo(4, 6);
    expect(a!.impressions).toBeCloseTo(5, 6);
    expect(a!.searches).toBeCloseTo(5, 6);
    expect(a!.score).toBeCloseTo(4 / (5 + 20), 6);
    expect(b!.score).toBeNull();

    const audit = await ctx.repo.raw(
      "SELECT meta FROM events WHERE kind = 'search_ctr_aggregate' ORDER BY id DESC LIMIT 1",
    );
    expect(audit.length).toBe(1);
    expect(JSON.parse(String(audit[0]!.meta))).toMatchObject({ processed: 20 });
  });

  it("作业可经 POST /api/jobs 入队（kind 已注册）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { kind: "search_ctr_aggregate" },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().kind).toBe("search_ctr_aggregate");
  });
});
