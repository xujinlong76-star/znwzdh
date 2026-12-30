/**
 * `reorderSites` 的契约（PERF-NEW-06 批量写）。
 *
 * 旧实现是事务内逐条 `UPDATE sites SET sort ...`——N 个站点 = N 次往返。
 * 新实现是单条 `CASE WHEN id ... THEN ... END` 批量 UPDATE（与本文件批量重算
 * FTS 索引的 CASE 写法同口径），语义必须与逐条写一致：
 *   - 同一 id 出现多次时末次胜出（逐条写是后一条覆盖前一条）；
 *   - 空列表直接返回，不发 `IN ()` 空语句；
 *   - 纯排序不 bump updated_at（2026-12-29 与 category-sort 统一，守卫见
 *     site-updated-at-discipline.test.ts）；
 *   - 超过单条语句绑定参数上限时按 100 行切片（每行 3 个参数，301 < SQLite 999）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { getSite, reorderSites } from "../src/repository/sites.ts";

describe("reorderSites", () => {
  let db: Db;
  let repo: Repository;
  let categoryId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    const category = await repo.createCategory({ title: "重排" });
    categoryId = category.id;
  });

  afterAll(async () => {
    await db.close();
  });

  async function makeSite(n: number) {
    return repo.createSite({
      url: `https://reorder-${n}.example.com`,
      title: `重排站点 ${n}`,
      categoryId,
    });
  }

  it("一次调用改掉多条 sort（单条 CASE WHEN，与逐条 UPDATE 等价）", async () => {
    const a = await makeSite(1);
    const b = await makeSite(2);
    const c = await makeSite(3);
    await reorderSites(repo, [
      { id: a.id, sort: 30 },
      { id: b.id, sort: 10 },
      { id: c.id, sort: 20 },
    ]);
    expect((await getSite(repo, a.id))?.sort).toBe(30);
    expect((await getSite(repo, b.id))?.sort).toBe(10);
    expect((await getSite(repo, c.id))?.sort).toBe(20);
  });

  it("空列表直接返回，不发空 IN 语句", async () => {
    await expect(reorderSites(repo, [])).resolves.toBeUndefined();
  });

  it("同一 id 出现多次时末次胜出（与逐条 UPDATE 的覆盖语义一致）", async () => {
    const a = await makeSite(4);
    await reorderSites(repo, [
      { id: a.id, sort: 5 },
      { id: a.id, sort: 9 },
    ]);
    expect((await getSite(repo, a.id))?.sort).toBe(9);
  });

  it("超过单条语句切片仍全部写对（250 条跨 3 个 100 行片）", async () => {
    const sites = [];
    for (let i = 0; i < 250; i++) sites.push(await makeSite(100 + i));
    await reorderSites(
      repo,
      sites.map((s, i) => ({ id: s.id, sort: 1000 + i })),
    );
    for (let i = 0; i < 250; i += 50) {
      expect((await getSite(repo, sites[i]!.id))?.sort).toBe(1000 + i);
    }
  });
});
