/**
 * 重复扫描瘦身取数（listSiteDuplicateInputs）与原 listSites 扫描口径等价守卫。
 *
 * /api/sites/duplicates 原先走 listSites({limit:1000, status:"active"}) 全量
 * 水合（标签+分面聚合 + metadata 解析），而重复比对只用四列。瘦身取数必须
 * 与原口径逐项等价，否则「省查询」会悄悄改变扫描集或配对顺序：
 *  - 只含 active 且未软删（pending/archived/软删都不进扫描）；
 *  - 顺序与 listSites 同一全序（popularity>sort>trend>id），因为
 *    analyzeDuplicates 的配对输出按输入下标定序；
 *  - limit 钳制 1..1000；
 *  - 四列与 listSites 行的 id/url/title/categoryId 一致。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

describe("listSiteDuplicateInputs 瘦身取数等价性", () => {
  let db: Db;
  let repo: Repository;
  let categoryId: string;
  let lowId: string;
  let highId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    categoryId = (await repo.createCategory({ title: "瘦身取数测试类目" })).id;

    const low = await repo.createSite({
      url: "https://dup-input-low.example/",
      title: "低热度站",
      categoryId,
      sort: 5,
    });
    lowId = low.id;
    const high = await repo.createSite({
      url: "https://dup-input-high.example/",
      title: "高热度站",
      categoryId,
      sort: 9,
    });
    highId = high.id;
    // popularity 是排序第一键：给 high 站写高分，验证顺序由分数而非插入序决定
    await repo.run("UPDATE sites SET popularity_score = 90 WHERE id = ?", [highId]);
    await repo.run("UPDATE sites SET popularity_score = 10 WHERE id = ?", [lowId]);

    await repo.createSite({
      url: "https://dup-input-pending.example/",
      title: "待审站",
      categoryId,
      status: "pending",
    });
    await repo.createSite({
      url: "https://dup-input-archived.example/",
      title: "归档站",
      categoryId,
      status: "archived",
    });
    const deleted = await repo.createSite({
      url: "https://dup-input-deleted.example/",
      title: "已删站",
      categoryId,
    });
    await repo.deleteSite(deleted.id);
  });

  afterAll(async () => {
    await db.close();
  });

  it("只含 active 未删站，且顺序与 listSites 全序一致", async () => {
    const inputs = await repo.listSiteDuplicateInputs(1000);
    expect(inputs.map((s) => s.id)).toEqual([highId, lowId]);

    const listed = await repo.listSites({ limit: 1000, status: "active" });
    expect(inputs.map((s) => s.id)).toEqual(listed.map((s) => s.id));
    for (let i = 0; i < inputs.length; i++) {
      expect(inputs[i]!.url).toBe(listed[i]!.url);
      expect(inputs[i]!.title).toBe(listed[i]!.title);
      expect(inputs[i]!.categoryId).toBe(listed[i]!.categoryId);
    }
  });

  it("limit 钳制到 1..1000", async () => {
    expect(await repo.listSiteDuplicateInputs(1)).toHaveLength(1);
    expect((await repo.listSiteDuplicateInputs(0)).length).toBe(1);
    expect((await repo.listSiteDuplicateInputs(5000)).length).toBe(2);
  });
});
