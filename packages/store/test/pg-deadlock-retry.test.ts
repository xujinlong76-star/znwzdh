/**
 * PG 事务死锁重试（round22 跨方言测试实证：mergeIdentity 并发下
 * 偶发 `deadlock detected`，整条用例红）。
 *
 * PG 对死锁受害事务的官方处置是整体回滚后由客户端重试：受害事务
 * 的 DB 写未生效，重放 action 不会重复已提交写。本套件用假连接池
 * 注入 40P01/40001，断言 withTransaction 重试后成功、非重试类
 * 错误不重试、重试上限 3 次。
 */
import { describe, expect, it } from "vitest";
import { Repository } from "../src/repository.ts";
import type { Db } from "../src/driver.ts";

function pgError(code: string): Error & { code: string } {
  const err = new Error(`pg error ${code}`) as Error & { code: string };
  err.code = code;
  return err;
}

function fakeRepo(failPlan: Array<string | null>) {
  let attempt = 0;
  const queries: string[] = [];
  const client = {
    async query(sql: string) {
      queries.push(sql);
      if (sql === "COMMIT") {
        const code = failPlan[attempt];
        attempt += 1;
        if (code) throw pgError(code);
      }
      return { rows: [] };
    },
    release() {},
  };
  const pool = {
    async connect() {
      return client;
    },
    async query(sql: string) {
      return client.query(sql);
    },
  };
  const db = { dialect: "pg", pg: pool, sqlite: null, orm: null } as unknown as Db;
  return { repo: new Repository(db), queries, attempts: () => attempt };
}

describe("PG 事务死锁重试", () => {
  it("40P01 死锁后整体重试并成功提交", async () => {
    const { repo, attempts } = fakeRepo(["40P01", null]);
    let runs = 0;
    const result = await repo.withTransaction(async () => {
      runs += 1;
      return "ok";
    });
    expect(result).toBe("ok");
    expect(runs).toBe(2);
    expect(attempts()).toBe(2);
  });

  it("40001 序列化失败同样重试", async () => {
    const { repo } = fakeRepo(["40001", "40001", null]);
    await expect(repo.withTransaction(async () => 42)).resolves.toBe(42);
  });

  it("重试上限 3 次，第三次仍死锁则抛错", async () => {
    const { repo, attempts } = fakeRepo(["40P01", "40P01", "40P01", null]);
    await expect(repo.withTransaction(async () => "x")).rejects.toMatchObject({ code: "40P01" });
    expect(attempts()).toBe(3);
  });

  it("非重试类错误不重试", async () => {
    const { repo, attempts } = fakeRepo(["23505", null]);
    await expect(repo.withTransaction(async () => "x")).rejects.toMatchObject({ code: "23505" });
    expect(attempts()).toBe(1);
  });
});
