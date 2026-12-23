/**
 * 回收站恢复的边界分支（覆盖率门禁 trash.ts branches 低于 floor 时补齐，
 * 不降阈值）：原类目已被物理删除时回退未分类、事务内站点已被并发永久
 * 删除时 404、事务抛错时 409 且不谎报成功。
 *
 * 用 stub ctx 直测路由插件，不起真实数据库：恢复逻辑的分支判定只依赖
 * repo 返回值，真实 DB 路径已由 api.test.ts 的回收站用例覆盖。
 */
import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { trashRoutes } from "../src/routes/trash.ts";

interface StubRepo {
  getDeletedSite: (id: string) => Promise<unknown>;
  findSiteByUrl: (url: string) => Promise<unknown>;
  getCategory: (id: string) => Promise<unknown>;
  ensureUncategorized: () => Promise<string>;
  withTransaction: <T>(fn: () => Promise<T>) => Promise<T>;
  restoreSite: (id: string) => Promise<unknown>;
  updateSite: (id: string, patch: Record<string, unknown>) => Promise<unknown>;
  audit: (entry: Record<string, unknown>) => Promise<void>;
}

let app: FastifyInstance | undefined;

async function buildApp(repo: StubRepo): Promise<FastifyInstance> {
  const instance = Fastify({ logger: false });
  instance.addHook("onRequest", async (req) => {
    (req as unknown as { auth: unknown }).auth = { actor: "test-admin", kind: "token" };
  });
  const ctx = { repo, embedding: null, vectors: { remove: async () => undefined } };
  await instance.register(trashRoutes, { ctx: ctx as never });
  await instance.ready();
  app = instance;
  return instance;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

const deletedSite = {
  id: "site-1",
  title: "待恢复站点",
  description: null,
  url: "https://restore-fallback.example.com",
  categoryId: "cat-gone",
};

describe("POST /api/trash/:id/restore 边界分支", () => {
  it("原类目已被物理删除时回退未分类，恢复与改类目同事务完成", async () => {
    const calls: string[] = [];
    const instance = await buildApp({
      getDeletedSite: async () => deletedSite,
      findSiteByUrl: async () => null,
      getCategory: async () => null,
      ensureUncategorized: async () => {
        calls.push("ensureUncategorized");
        return "cat-uncategorized";
      },
      withTransaction: async (fn) => fn(),
      restoreSite: async () => ({ ...deletedSite }),
      updateSite: async (id, patch) => {
        calls.push(`updateSite:${id}:${String(patch.categoryId)}`);
        return { ...deletedSite, categoryId: patch.categoryId };
      },
      audit: async (entry) => {
        calls.push(`audit:${String(entry.action)}`);
      },
    });
    const res = await instance.inject({ method: "POST", url: "/api/trash/site-1/restore" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: "site-1", categoryId: "cat-uncategorized" });
    expect(calls).toEqual([
      "ensureUncategorized",
      "updateSite:site-1:cat-uncategorized",
      "audit:site.restore",
    ]);
  });

  it("事务内站点已被并发永久删除（restoreSite 返回 null）时 404，不索引不审计", async () => {
    const calls: string[] = [];
    const instance = await buildApp({
      getDeletedSite: async () => ({ ...deletedSite, categoryId: null }),
      findSiteByUrl: async () => null,
      getCategory: async () => null,
      ensureUncategorized: async () => "cat-uncategorized",
      withTransaction: async (fn) => fn(),
      restoreSite: async () => null,
      updateSite: async () => null,
      audit: async () => {
        calls.push("audit");
      },
    });
    const res = await instance.inject({ method: "POST", url: "/api/trash/site-1/restore" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ message: expect.stringContaining("已被并发永久删除") });
    expect(calls).toEqual([]);
  });

  it("事务抛错时 409 提示刷新重试，不谎报成功", async () => {
    const instance = await buildApp({
      getDeletedSite: async () => ({ ...deletedSite, categoryId: null }),
      findSiteByUrl: async () => null,
      getCategory: async () => null,
      ensureUncategorized: async () => "cat-uncategorized",
      withTransaction: async () => {
        throw new Error("unique constraint conflict");
      },
      restoreSite: async () => ({ ...deletedSite }),
      updateSite: async () => null,
      audit: async () => undefined,
    });
    const res = await instance.inject({ method: "POST", url: "/api/trash/site-1/restore" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ message: expect.stringContaining("恢复失败") });
  });
});
