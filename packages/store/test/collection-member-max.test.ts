/**
 * collection 成员 max 聚合守卫（sitemap 单 S2-C，2026-12-24，115 缺陷 C）：
 * /api/collections 列表须带 memberMaxUpdatedAt = 成员站真实日期
 * （updated_at>0 取之、否则 created_at，与标签 latest / category S2-B
 * 同口径）的最大值，供 sitemap collection lastmod=max(集合行, 成员 max)。
 * 只算对外可见成员（enabled、未删、非 broken，与 site_count 同一 join
 * 口径）；全无真实日期为 null，不造假；只加字段，向后兼容。
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

let db: Db;
let repo: Repository;

beforeEach(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});

async function insertSite(opts: {
  createdAt: number;
  updatedAt: number;
  enabled?: number;
  status?: string;
  deletedAt?: number | null;
}): Promise<string> {
  const id = randomUUID();
  const cat = await repo.createCategory({ title: `类-${id.slice(0, 6)}` });
  await repo.run(
    "INSERT INTO sites (id, url, title, description, category_id, status, enabled, sort, weight, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    [
      id,
      `https://${id}.example.com`,
      `站-${id.slice(0, 6)}`,
      "描述",
      cat.id,
      opts.status ?? "active",
      opts.enabled ?? 1,
      0,
      0,
      opts.createdAt,
      opts.updatedAt,
      opts.deletedAt ?? null,
    ],
  );
  return id;
}

async function insertCollection(slug: string, updatedAt: number, siteIds: string[]): Promise<string> {
  const id = randomUUID();
  await repo.run(
    "INSERT INTO collections (id, slug, title, kind, sort, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
    [id, slug, `合集-${slug}`, "topic", 0, 1, updatedAt, updatedAt],
  );
  for (const [i, siteId] of siteIds.entries()) {
    await repo.run("INSERT INTO collection_items (collection_id, site_id, sort) VALUES (?,?,?)", [id, siteId, i]);
  }
  return id;
}

describe("collection memberMaxUpdatedAt 聚合（S2-C）", () => {
  it("集合行旧、成员新：memberMaxUpdatedAt=成员真实 max（updated_at=0 回退 created_at）", async () => {
    const seed = await insertSite({ createdAt: 1_650_000_000_000, updatedAt: 0 });
    const fresh = await insertSite({ createdAt: 1_600_000_000_000, updatedAt: 1_700_000_000_000 });
    await insertCollection("mixed", 1_600_000_000_000, [seed, fresh]);

    const list = await repo.listCollections(true);
    const col = list.find((c) => c.slug === "mixed");
    expect(col?.memberMaxUpdatedAt).toBe(1_700_000_000_000);
    expect(col?.siteCount).toBe(2);
    // by-slug / by-id 同口径
    expect((await repo.getCollectionBySlug("mixed"))?.memberMaxUpdatedAt).toBe(1_700_000_000_000);
    expect((await repo.getCollectionById(col!.id))?.memberMaxUpdatedAt).toBe(1_700_000_000_000);
  });

  it("只算可见成员：停用 / broken / 已删成员的新日期不顶 max，siteCount 口径不变", async () => {
    const visible = await insertSite({ createdAt: 1_600_000_000_000, updatedAt: 1_610_000_000_000 });
    const disabled = await insertSite({ createdAt: 1_600_000_000_000, updatedAt: 1_800_000_000_000, enabled: 0 });
    const broken = await insertSite({ createdAt: 1_600_000_000_000, updatedAt: 1_810_000_000_000, status: "broken" });
    const deleted = await insertSite({
      createdAt: 1_600_000_000_000,
      updatedAt: 1_820_000_000_000,
      deletedAt: 1_820_000_000_000,
    });
    await insertCollection("visible-only", 1_600_000_000_000, [visible, disabled, broken, deleted]);

    const col = (await repo.listCollections(true)).find((c) => c.slug === "visible-only");
    expect(col?.memberMaxUpdatedAt).toBe(1_610_000_000_000);
    expect(col?.siteCount).toBe(1);
  });

  it("成员全无真实日期 / 空合集：memberMaxUpdatedAt=null，不造假", async () => {
    const dateless = await insertSite({ createdAt: 0, updatedAt: 0 });
    await insertCollection("dateless", 0, [dateless]);
    await insertCollection("empty", 1_600_000_000_000, []);

    const list = await repo.listCollections(true);
    expect(list.find((c) => c.slug === "dateless")?.memberMaxUpdatedAt).toBeNull();
    expect(list.find((c) => c.slug === "empty")?.memberMaxUpdatedAt).toBeNull();
    expect(list.find((c) => c.slug === "empty")?.siteCount).toBe(0);
  });
});
