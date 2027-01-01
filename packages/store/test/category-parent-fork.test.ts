/**
 * 父级分叉可观测守卫（2026-12-29，news-sitemap 根因线 B）：
 * 复刻真实旧错——生产库 12 新闻叶人工挂在 content-creation 根下、注册表
 * 说属 news-and-media，播种既不自动搬回（人工父级归人管）也不报告，
 * 致 sitemap news 子片只剩 general-search、三轮重复排查。
 * 守卫：seedCategoryRegistry 返回 parentForks 恰报分叉叶、moved=0
 * 不自动搬；无分叉时 parentForks=[]。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registryId } from "@navhub/core";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

describe("分类父级分叉可观测（parentForks）", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("无分叉时 parentForks 为空数组", async () => {
    const result = await repo.seedCategoryRegistry();
    expect(result.parentForks).toEqual([]);
    expect(result.failed).toEqual([]);
  });

  it("人工把新闻叶挂到内容创作根下：只报告不自动搬回", async () => {
    // 复刻生产实况：tech-news / official-releases 注册表属 news-and-media，
    // 库内被人工 move 到 content-creation（两根都在注册表里，收敛不动）。
    await repo.moveCategory(registryId("tech-news"), registryId("content-creation"));
    await repo.moveCategory(registryId("official-releases"), registryId("content-creation"));

    const result = await repo.seedCategoryRegistry();
    expect(result.moved).toBe(0);
    expect([...result.parentForks].sort((a, b) => a.slug.localeCompare(b.slug))).toEqual([
      { slug: "official-releases", registryParent: "news-and-media", dbParent: "content-creation" },
      { slug: "tech-news", registryParent: "news-and-media", dbParent: "content-creation" },
    ]);
    // 不自动搬回：库内父级仍是 content-creation
    expect((await repo.getCategory(registryId("tech-news")))?.parentId).toBe(registryId("content-creation"));
    expect((await repo.getCategory(registryId("official-releases")))?.parentId).toBe(registryId("content-creation"));
  });

  it("人工搬回注册表父级后 parentForks 回到空（线 A 机器验收判据）", async () => {
    await repo.moveCategory(registryId("tech-news"), registryId("news-and-media"));
    await repo.moveCategory(registryId("official-releases"), registryId("news-and-media"));
    const result = await repo.seedCategoryRegistry();
    expect(result.parentForks).toEqual([]);
  });
});
