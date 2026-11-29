/**
 * B6/B7 R12 缺口复现（scratch）：跑在基底 d52a0a72 上，复现后删除、转为正式契约测试。
 * (a) 驳回版本后无任何服务端撤销操作；(b) 两次评价恒为 201、无新建/修改区分、无 409。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const sitePack = (name: string, sites: Array<{ url: string; title: string }>) => ({
  manifestVersion: 1,
  kind: "site-pack",
  name,
  description: "B6/B7 复现用网址包",
  version: "1.0.0",
  tags: ["测试"],
  payload: { categories: [{ title: "插件测试类目" }], sites },
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-b6b7-repro-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
});

describe("B6/B7 R12 缺口复现", () => {
  it("B6(a): 驳回已上架插件的待审新版本后，无服务端操作可撤销/恢复该驳回", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=b6-owner",
      payload: sitePack("B6 复现包", [{ url: "https://b6.example.com", title: "V1" }]),
    });
    expect(created.statusCode).toBe(201);
    const slug = created.json().slug as string;
    const approved = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug)}/review`,
      payload: { action: "approve" },
    });
    expect(approved.statusCode).toBe(200);

    const v11 = { ...sitePack("B6 复现包", [
      { url: "https://b6.example.com", title: "V1" },
      { url: "https://b6-v2.example.com", title: "V2" },
    ]), version: "1.1.0" };
    const submitted = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug)}/versions?anonId=b6-owner`,
      payload: { manifest: v11, changelog: "新增 V2 站点" },
    });
    expect(submitted.statusCode).toBe(202);
    expect(submitted.json().pendingVersion).toBe("1.1.0");

    const rejected = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug)}/review`,
      payload: { action: "reject", note: "清单有问题" },
    });
    expect(rejected.statusCode).toBe(200);
    // 驳回后：pendingVersion 被清空（待审版本数据已丢），状态仍 published
    const afterReject = await ctx.repo.getPluginBySlug(slug);
    expect(afterReject?.status).toBe("published");
    expect(afterReject?.pendingVersion).toBeNull();
    // 仓库层无撤销方法
    expect((ctx.repo as unknown as Record<string, unknown>).undoPluginReject).toBeUndefined();

    // 尝试调用“撤销驳回”端点：基底上根本不存在该路由
    const undo = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug)}/review/undo-reject`,
      payload: {},
    });
    console.log("[R12 B6] undo-reject status:", undo.statusCode, "body:", undo.body.slice(0, 200));
    expect(undo.statusCode).toBe(404);
  });

  it("B7(b): 同一插件两次评价恒为 201 + 同一成功体，不区分新建/修改、无 409", async () => {
    const imported = await app.inject({
      method: "POST",
      url: "/api/plugins/import",
      payload: sitePack("B7 复现包", [{ url: "https://b7.example.com", title: "B7" }]),
    });
    const slug = imported.json().slug as string;
    await app.inject({
      method: "POST",
      url: `/api/plugins/${slug}/install`,
      payload: { identity: "b7-buyer" },
    });

    const first = await app.inject({
      method: "POST",
      url: `/api/plugins/${slug}/reviews`,
      payload: { rating: 5, title: "很好", content: "推荐", identity: "b7-buyer" },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json();
    console.log("[R12 B7] first:", JSON.stringify({ status: first.statusCode, success: firstBody.success, ok: firstBody.ok, created: firstBody.created, reviewId: firstBody.review?.id }));
    expect(firstBody.success).toBe(true);
    expect(firstBody.created).toBeUndefined();

    const second = await app.inject({
      method: "POST",
      url: `/api/plugins/${slug}/reviews`,
      payload: { rating: 4, title: "改一下", content: "还是推荐", identity: "b7-buyer" },
    });
    const secondBody = second.json();
    console.log("[R12 B7] second:", JSON.stringify({ status: second.statusCode, success: secondBody.success, ok: secondBody.ok, created: secondBody.created, reviewId: secondBody.review?.id, rating: secondBody.review?.rating }));
    // 缺口：第二次仍是 201（不是 200），无 created/updated 区分，同一 review id 被静默覆盖
    expect(second.statusCode).toBe(201);
    expect(secondBody.created).toBeUndefined();
    expect(secondBody.review.id).toBe(firstBody.review.id);
    expect(secondBody.review.rating).toBe(4);
  });
});
