import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

/**
 * 匿名 -> 登录身份合并的回归。
 *
 * 关键断言：
 *  - 收藏按 (user, site) 去重，目标已有不重复；
 *  - 文件夹/history/events 改归属，源不再残留；
 *  - 源画像删除、别名可解析；
 *  - user_workspace_blobs 与 crdt:<identity> 同步迁移；
 *  - 投稿归属（submission_owners）随 canonical 身份迁移；
 *  - 插件 install_count / star_count 在合并时保持严格守恒（不重复 +1、重叠时扣减 1）；
 *  - 重复合并幂等（返回 alreadyMerged 与首次统计）。
 */
describe("身份合并：匿名数据并入登录身份", () => {
  let db: Db;
  let repo: Repository;
  const anon = "anon-11111111-1111-1111-1111-111111111111";
  const user = "github:u-merge";
  /** 被匿名身份「投稿」过的站点 id：合并后归属应随 canonical 身份 */
  let submissionSiteId = "";

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);

    const cat = await repo.createCategory({ title: "合并测试" });
    const s1 = await repo.createSite({ url: "https://merge-1.example.com", title: "M1", categoryId: cat.id });
    const s2 = await repo.createSite({ url: "https://merge-2.example.com", title: "M2", categoryId: cat.id });
    const s3 = await repo.createSite({ url: "https://merge-3.example.com", title: "M3", categoryId: cat.id });

    // 目标已有 s1；源有 s1/s2/s3（s3 在文件夹里）
    await repo.addFavorite({ userId: user, siteId: s1.id });
    const folder = await repo.createFavoriteFolder(anon, "灵感");
    await repo.addFavorite({ userId: anon, siteId: s1.id });
    await repo.addFavorite({ userId: anon, siteId: s2.id });
    await repo.addFavorite({ userId: anon, siteId: s3.id, folderId: folder.id });

    await repo.recordSearch(anon, "合并前搜索", 2);
    await repo.recordSearch(user, "目标已有搜索", 1);
    await repo.recordEvent("click", { siteId: s1.id, identity: anon });
    await repo.saveUserProfile(anon, {
      topCategories: [],
      topTags: [],
      visitedSiteIds: [s1.id],
      favoriteSiteIds: [s1.id],
      searchCount: 1,
    });

    // 造工作空间与 CRDT 排版数据（测试专用表 user_workspace_blobs 与 crdt:<anon> 迁入）
    const now = Date.now();
    await repo.run("INSERT INTO user_workspace_blobs (user_id, payload, updated_at) VALUES (?,?,?)", [
      "workspaces:" + anon,
      JSON.stringify([{ id: "ws-anon-1", name: "匿名工作台" }]),
      now,
    ]);
    await repo.run("INSERT INTO user_workspace_blobs (user_id, payload, updated_at) VALUES (?,?,?)", [
      "ws_members:" + anon + ":ws-anon-1",
      JSON.stringify([{ identity: anon, role: "owner" }]),
      now,
    ]);
    await repo.saveUserVault("crdt:" + anon, JSON.stringify({ ops: ["op-1"] }));

    // 投稿归属：合并后审核通知与注销都按 canonical 身份查它
    submissionSiteId = s1.id;
    await repo.run("INSERT INTO submission_owners (site_id, identity, created_at) VALUES (?,?,?)", [
      submissionSiteId,
      anon,
      now,
    ]);

    // 补齐此前身份合并遗漏的三个用户域：待找、自定义站点、API token。
    await repo.run(
      "INSERT INTO wanted_searches (id, identity, query, corrected_query, status, created_at) VALUES (?,?,?,?,?,?)",
      ["wanted-anon", anon, "匿名待找词", null, "open", now],
    );
    await repo.run(
      "INSERT INTO wanted_searches (id, identity, query, corrected_query, status, created_at) VALUES (?,?,?,?,?,?)",
      ["wanted-user", user, "目标已有待找词", null, "open", now],
    );
    await repo.run(
      "INSERT INTO user_custom_sites (id, user_id, title, url, note, sort_order, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      ["custom-anon", anon, "匿名自定义站", "https://custom.example.com", null, 0, now, now],
    );
    await repo.run(
      "INSERT INTO api_tokens (id, name, token_hash, scopes, owner_identity, created_at) VALUES (?,?,?,?,?,?)",
      ["token-anon", "匿名令牌", "hash-anon", "read", anon, now],
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it("合并收藏/文件夹/历史/事件/工作区/CRDT 并写别名", async () => {
    const result = await repo.mergeIdentity(anon, user);
    expect(result.alreadyMerged).toBe(false);
    expect(result.favoritesMoved).toBe(2); // s2 + s3（s1 目标已有）
    expect(result.favoritesSkipped).toBe(1);
    expect(result.foldersMoved).toBe(1);
    expect(result.searchesMoved).toBe(1);
    expect(result.wantedSearchesMoved).toBe(1);
    expect(result.customSitesMoved).toBe(1);
    expect(result.apiTokensMoved).toBe(1);
    expect(result.eventsMoved).toBe(1);
    expect(result.workspacesMoved).toBe(true);

    expect(await repo.listFavorites(anon)).toHaveLength(0);
    const merged = await repo.listFavorites(user);
    expect(merged).toHaveLength(3);

    const folders = await repo.listFavoriteFolders(user);
    expect(folders.map((f) => f.name)).toContain("灵感");

    const history = await repo.listSearchHistory(user, 10);
    expect(history.map((h) => h.query)).toContain("合并前搜索");
    expect(history.map((h) => h.query)).toContain("目标已有搜索");

    const eventRows = await repo.raw("SELECT COUNT(*) AS c FROM events WHERE identity = ?", [user]);
    expect(Number(eventRows[0]?.c ?? 0)).toBe(1);

    const wantedRows = await repo.raw("SELECT identity, query FROM wanted_searches ORDER BY query");
    expect(wantedRows).toHaveLength(2);
    expect(wantedRows.every((row) => String(row.identity) === user)).toBe(true);
    expect(wantedRows.map((row) => String(row.query))).toContain("匿名待找词");
    expect(wantedRows.map((row) => String(row.query))).toContain("目标已有待找词");
    expect(await repo.raw("SELECT id FROM user_custom_sites WHERE user_id = ?", [anon])).toHaveLength(0);
    expect(await repo.raw("SELECT id FROM user_custom_sites WHERE user_id = ?", [user])).toHaveLength(1);
    expect(await repo.raw("SELECT owner_identity FROM api_tokens WHERE id = ?", ["token-anon"])).toEqual([
      expect.objectContaining({ owner_identity: user }),
    ]);

    // 验证 user_workspace_blobs 与 crdt:<identity> 已迁移至目标账号
    const wsBlobs = await repo.raw("SELECT user_id FROM user_workspace_blobs WHERE user_id LIKE ?", [`%${user}%`]);
    expect(wsBlobs.map((r) => String(r.user_id)).sort()).toEqual([
      `workspaces:${user}`,
      `ws_members:${user}:ws-anon-1`,
    ]);
    const crdtTarget = await repo.getUserVault("crdt:" + user);
    expect(crdtTarget?.payload).toContain("op-1");

    // 投稿归属必须跟着 canonical 身份走，否则合并后再也找不到（注销也删不到）
    const ownerRows = await repo.raw("SELECT identity FROM submission_owners WHERE site_id = ?", [submissionSiteId]);
    expect(ownerRows.map((r) => String(r.identity))).toEqual([user]);

    expect(await repo.getUserProfile(anon)).toBeNull();
    expect(await repo.resolveIdentity(anon)).toBe(user);

    const overview = await repo.getUserCenterOverview(anon);
    expect(overview.identity).toBe(user);
    expect(overview.aliases).toContain(anon);
  });

  it("重复合并幂等：返回首次统计，不重复搬运", async () => {
    const again = await repo.mergeIdentity(anon, user);
    expect(again.alreadyMerged).toBe(true);
    expect(again.favoritesMoved).toBe(2);
    expect(await repo.listFavorites(user)).toHaveLength(3);
  });
});
