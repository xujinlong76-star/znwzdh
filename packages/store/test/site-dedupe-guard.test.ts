import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SiteUrlConflictError } from "../src/repository/sites.ts";

/**
 * 站点去重守卫（2026-12-02 去重 v4）：
 * 入库路径必须按 siteDedupeKey 归一化拒绝变体重复（www/裸域、http/https、
 * 尾斜杠、跟踪参数），且不误杀合法的同域多站（不同子域/不同路径/github.io 租户）。
 * 用例取自实况盘点的真实重复对（cloudflare.com vs www.cloudflare.com）。
 */
describe("站点去重守卫", () => {
  let db: Db;
  let repo: Repository;
  let categoryId: string;
  let cloudflareId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    categoryId = (await repo.createCategory({ title: "守卫测试类目" })).id;
    cloudflareId = (
      await repo.createSite({ url: "https://cloudflare.com/", title: "Cloudflare", categoryId })
    ).id;
  });

  afterAll(async () => {
    await db.close();
  });

  it("www 变体被拒，错误带已存在站点 id", async () => {
    await expect(
      repo.createSite({ url: "https://www.cloudflare.com/", title: "Cloudflare", categoryId }),
    ).rejects.toMatchObject({ name: "SiteUrlConflictError", existingSiteId: cloudflareId });
  });

  it("http 变体与跟踪参数变体被拒", async () => {
    await expect(repo.createSite({ url: "http://cloudflare.com", title: "Cloudflare", categoryId })).rejects.toBeInstanceOf(
      SiteUrlConflictError,
    );
    await expect(
      repo.createSite({ url: "https://cloudflare.com/?utm_source=newsletter", title: "Cloudflare", categoryId }),
    ).rejects.toBeInstanceOf(SiteUrlConflictError);
  });

  it("合法同域多站不误杀：子域、不同路径、github.io 不同租户", async () => {
    await expect(repo.createSite({ url: "https://docs.cloudflare.com/", title: "Cloudflare Docs", categoryId })).resolves.toBeTruthy();
    await expect(repo.createSite({ url: "https://cloudflare.com/plans", title: "Cloudflare 套餐", categoryId })).resolves.toBeTruthy();
    await expect(repo.createSite({ url: "https://alice.github.io/tool/", title: "Alice Tool", categoryId })).resolves.toBeTruthy();
    await expect(repo.createSite({ url: "https://bob.github.io/tool/", title: "Bob Tool", categoryId })).resolves.toBeTruthy();
  });

  it("insertSitesBulk 跳过变体重复并报告 skipped，count 只算真插入", async () => {
    const result = await repo.insertSitesBulk(
      [
        { id: "bulk-dup", url: "https://www.cloudflare.com", title: "Cloudflare", categoryId },
        { id: "bulk-new", url: "https://example.org/", title: "Example", categoryId },
        { id: "bulk-new-variant", url: "http://example.org", title: "Example", categoryId },
      ],
      { hydrate: false },
    );
    expect(result.count).toBe(1);
    expect(result.skipped.map((s) => s.id).sort()).toEqual(["bulk-dup", "bulk-new-variant"]);
    expect(result.skipped.find((s) => s.id === "bulk-dup")?.existingSiteId).toBe(cloudflareId);
    expect(await repo.raw("SELECT id FROM sites WHERE id IN ('bulk-dup','bulk-new-variant')")).toHaveLength(0);
    expect(await repo.raw("SELECT id FROM sites WHERE id = 'bulk-new'")).toHaveLength(1);
  });

  it("updateSite 改 URL 撞到他人变体被拒，改成自身变体放行", async () => {
    const example = await repo.getSite("bulk-new");
    expect(example).toBeTruthy();
    await expect(repo.updateSite("bulk-new", { url: "https://www.cloudflare.com/" })).rejects.toBeInstanceOf(SiteUrlConflictError);
    await expect(repo.updateSite("bulk-new", { url: "https://www.example.org/" })).resolves.toMatchObject({
      url: "https://www.example.org/",
    });
  });

  it("findExistingSiteUrls 按去重键命中变体", async () => {
    const found = await repo.findExistingSiteUrls(["https://www.cloudflare.com/?utm_medium=x"]);
    expect(found.has("dedupe:cloudflare.com")).toBe(true);
  });

  it("写入的 url_key 列与归一化键一致", async () => {
    const rows = await repo.raw("SELECT url_key FROM sites WHERE id = ?", [cloudflareId]);
    expect(rows[0]?.url_key).toBe("cloudflare.com");
  });
});
