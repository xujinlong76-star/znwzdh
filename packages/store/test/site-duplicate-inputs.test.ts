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

describe("listSiteSitemapRefs 瘦身取数等价性", () => {
  let db: Db;
  let repo: Repository;
  let categoryId: string;
  let subCategoryId: string;
  let activeId: string;
  let disabledId: string;
  let brokenId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    categoryId = (await repo.createCategory({ title: "sitemap 瘦身测试类目" })).id;
    subCategoryId = (await repo.createCategory({ title: "sitemap 瘦身测试子类目", parentId: categoryId })).id;
    const active = await repo.createSite({ url: "https://sitemap-ref-active.example/", title: "活跃站", categoryId, subCategoryId, sort: 1 });
    activeId = active.id;
    const disabled = await repo.createSite({ url: "https://sitemap-ref-disabled.example/", title: "禁用站", categoryId, enabled: false, sort: 2 });
    disabledId = disabled.id;
    const broken = await repo.createSite({ url: "https://sitemap-ref-broken.example/", title: "损坏站", categoryId, status: "broken", sort: 3 });
    brokenId = broken.id;
    await repo.createSite({ url: "https://sitemap-ref-pending.example/", title: "待审站", categoryId, status: "pending" });
    await repo.createSite({ url: "https://sitemap-ref-archived.example/", title: "归档站", categoryId, status: "archived" });
    const deleted = await repo.createSite({ url: "https://sitemap-ref-deleted.example/", title: "已删站", categoryId });
    await repo.deleteSite(deleted.id);
    // slug 为空的存量行：瘦身行须保持 null，与 rowToSite + 路由 map 口径一致
    await repo.run("UPDATE sites SET slug = NULL WHERE id = ?", [disabledId]);
  });

  afterAll(async () => {
    await db.close();
  });

  it("status=active 只回活跃未删行，字段集恰为 7 字段且与 listSites map 逐字段一致", async () => {
    const { refs, nextCursorValues } = await repo.listSiteSitemapRefs({ status: "active", limit: 1000, offset: 0 });
    expect(refs.map((r) => r.id)).toEqual([activeId, disabledId]);
    expect(nextCursorValues).toBeNull();
    for (const ref of refs) {
      expect(Object.keys(ref).sort()).toEqual(["categoryId", "createdAt", "enabled", "id", "slug", "subCategoryId", "updatedAt"]);
    }
    expect(refs[0]).toMatchObject({ categoryId, subCategoryId, enabled: true });
    expect(typeof refs[0]!.slug).toBe("string");
    expect(refs[1]).toMatchObject({ slug: null, subCategoryId: null, enabled: false });

    const listed = await repo.listSites({ status: "active", limit: 1000, offset: 0 });
    expect(refs).toEqual(listed.map((site) => ({
      id: site.id, slug: site.slug ?? null, updatedAt: site.updatedAt, createdAt: site.createdAt,
      categoryId: site.categoryId, subCategoryId: site.subCategoryId, enabled: site.enabled,
    })));
  });

  it("不传 status + excludeStatuses 时含 broken、不含 pending/archived/已删", async () => {
    const { refs } = await repo.listSiteSitemapRefs({ excludeStatuses: ["pending", "archived"], limit: 1000 });
    expect(refs.map((r) => r.id)).toEqual([activeId, disabledId, brokenId]);
  });

  it("分页：满页给 nextCursorValues，短页与空页为 null", async () => {
    const first = await repo.listSiteSitemapRefs({ status: "active", limit: 1, offset: 0 });
    expect(first.refs.map((r) => r.id)).toEqual([activeId]);
    expect(first.nextCursorValues).toHaveLength(4);
    expect(first.nextCursorValues![3]).toBe(activeId);

    const second = await repo.listSiteSitemapRefs({ status: "active", limit: 1, offset: 1 });
    expect(second.refs.map((r) => r.id)).toEqual([disabledId]);
    expect(second.nextCursorValues).toBeNull();

    const empty = await repo.listSiteSitemapRefs({ status: "active", limit: 10, offset: 100 });
    expect(empty.refs).toEqual([]);
    expect(empty.nextCursorValues).toBeNull();
  });
});
