import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

/**
 * 对照快照/分享仓储层安全解析：JSON 列损坏（外部脏数据/导入/手工改库）时
 * 单读回 null（走既有 404）、列表过滤坏行保其余、坏分享行可经 API 删除清理，
 * 不再裸 JSON.parse 抛错毒化公开页与 owner 列表。
 */
describe("对照快照/分享：坏 JSON 行安全解析", () => {
  let db: Db;
  let repo: Repository;
  const owner = "github:u-safe-parse";

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("快照：坏行单读回 null、列表只过滤坏行", async () => {
    const good = await repo.createComparisonSnapshot({
      ownerIdentity: owner,
      siteIds: ["site-a"],
      items: [{ siteId: "site-a", title: "A", url: "https://a.example" } as never],
    });
    // 直接落三类坏行：坏 JSON、合法 JSON 非数组、数组元素形状不对
    const badRows: Array<[string, string, string]> = [
      ["bad-json", "{oops", "[]"],
      ["bad-shape", "{}", "[]"],
      ["bad-item", '["site-b"]', "[123]"],
    ];
    for (const [id, siteIds, snapshotJson] of badRows) {
      await repo.run(
        "INSERT INTO comparison_snapshots (id, owner_identity, site_ids, snapshot_json, created_at) VALUES (?,?,?,?,?)",
        [id, owner, siteIds, snapshotJson, Date.now()],
      );
      expect(await repo.getComparisonSnapshotById(id)).toBeNull();
    }
    const list = await repo.listComparisonSnapshotsByOwner(owner);
    expect(list.map((s) => s.id)).toEqual([good.id]);
  });

  it("分享：坏行公开读回 null（404 纪律），且可删除清理", async () => {
    const snap = await repo.createComparisonSnapshot({
      ownerIdentity: owner,
      siteIds: ["site-c"],
      items: [{ siteId: "site-c", title: "C", url: "https://c.example" } as never],
    });
    await repo.run(
      "INSERT INTO comparison_snapshot_shares (id, snapshot_id, owner_identity, slug, published_fields, published_json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["bad-share", snap.id, owner, "bad-slug", "not-json", "[]", "published", Date.now(), Date.now()],
    );
    expect(await repo.getPublishedComparisonSnapshotShareBySlug("bad-slug")).toBeNull();
    expect(await repo.getComparisonSnapshotShareBySlug("bad-slug")).toBeNull();
    // 自愈：坏行能删，删后不存在再删回 false
    expect(await repo.deleteComparisonSnapshotShare("bad-share")).toBe(true);
    expect(await repo.deleteComparisonSnapshotShare("bad-share")).toBe(false);
  });

  it("分享：正常行不受影响", async () => {
    const snap = await repo.createComparisonSnapshot({
      ownerIdentity: owner,
      siteIds: ["site-d"],
      items: [{ siteId: "site-d", title: "D", url: "https://d.example" } as never],
    });
    const share = await repo.createComparisonSnapshotShare({
      snapshotId: snap.id,
      ownerIdentity: owner,
      slug: "good-slug",
      publishedFields: ["pricing"],
      publishedJson: [{ siteId: "site-d", title: "D", url: "https://d.example" }],
    });
    const read = await repo.getPublishedComparisonSnapshotShareBySlug("good-slug");
    expect(read?.id).toBe(share.id);
    expect(read?.publishedFields).toEqual(["pricing"]);
  });
});
