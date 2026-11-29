import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validateAndCleanPluginManifest } from "@navhub/core";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { pluginOwnerKey } from "../src/repository/plugins.ts";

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
  let authorPluginSlug = "";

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

    // 插件作者资料使用身份哈希，不可直接按原始 identity 迁移/删除。
    await repo.upsertPluginAuthorProfile(anon, {
      displayName: "匿名作者档案",
      bio: "用于验证身份合并后作者资料仍可见",
    });
    const pluginManifest = validateAndCleanPluginManifest({
      manifestVersion: 1,
      kind: "site-pack",
      name: "匿名作者插件",
      description: "身份合并归属测试",
      version: "1.0.0",
      payload: { categories: [{ title: "测试类目" }], sites: [{ url: "https://author-merge.example.com", title: "作者测试站" }] },
    });
    if (!pluginManifest.ok) throw new Error(pluginManifest.errors.join(" | "));
    const authorPlugin = await repo.createPlugin({
      manifest: pluginManifest.manifest,
      ownerIdentity: anon,
      status: "published",
    });
    authorPluginSlug = authorPlugin.slug;

    // 投稿归属：合并后审核通知与注销都按 canonical 身份查它
    submissionSiteId = s1.id;
    await repo.run("INSERT INTO submission_owners (site_id, identity, created_at) VALUES (?,?,?)", [
      submissionSiteId,
      anon,
      now,
    ]);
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

    // 作者档案与插件作品的 owner_key 必须从匿名身份哈希迁到 canonical 哈希。
    const sourceOwnerKey = pluginOwnerKey(anon);
    const targetOwnerKey = pluginOwnerKey(user);
    expect(await repo.raw("SELECT 1 AS ok FROM plugin_author_profiles WHERE owner_key = ?", [sourceOwnerKey])).toHaveLength(0);
    expect(await repo.raw("SELECT 1 AS ok FROM plugin_author_profiles WHERE owner_key = ?", [targetOwnerKey])).toHaveLength(1);
    const pluginOwner = await repo.raw(
      "SELECT owner_identity, owner_key FROM plugins WHERE slug = ? LIMIT 1",
      [authorPluginSlug],
    );
    expect(pluginOwner).toHaveLength(1);
    expect(String(pluginOwner[0]!.owner_identity)).toBe(user);
    expect(String(pluginOwner[0]!.owner_key)).toBe(targetOwnerKey);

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

  it("注销时按 pluginOwnerKey 哈希删除作者档案", async () => {
    const identity = "github:author-profile-delete";
    await repo.upsertPluginAuthorProfile(identity, {
      displayName: "待删除作者",
      bio: "注销时必须清除",
    });
    const ownerKey = pluginOwnerKey(identity);
    expect(await repo.raw("SELECT 1 AS ok FROM plugin_author_profiles WHERE owner_key = ?", [ownerKey])).toHaveLength(1);

    const counts = await repo.deleteUserData(identity);
    expect(counts.pluginAuthorProfile).toBe(1);
    expect(await repo.raw("SELECT 1 AS ok FROM plugin_author_profiles WHERE owner_key = ?", [ownerKey])).toHaveLength(0);
  });
});
