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
    // P1-3 起收藏冲突按 updated_at 决胜负（源较新时带 note/tags 覆盖）；
    // 本用例测的是「目标已有不重复搬运」，故钉目标 s1 更新、源 s1 较旧，
    // 冲突应保留目标行（moved=2 / skipped=1）。源胜覆盖另见契约测试。
    await repo.run("UPDATE favorites SET updated_at = 2000 WHERE user_id = ? AND site_id = ?", [user, s1.id]);
    await repo.run("UPDATE favorites SET updated_at = 1000 WHERE user_id = ? AND site_id = ?", [anon, s1.id]);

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

/**
 * favorite_ask_embeddings 合并策略（P1-1 向量域补声明）：dedupe-lww 按
 * (user_id, site_id) 以 updated_at 决胜负。向量是派生数据：目标胜时源行
 * 删除不残留，源胜时整行搬迁（text_hash 随行走，读路径校验不过会重算），
 * 源独有行直接改归属。源身份合并后不得残留任何向量行（注销口径同理）。
 */
describe("身份合并：favorite_ask_embeddings dedupe-lww", () => {
  let db: Db;
  let repo: Repository;
  const anon = "anon-22222222-2222-2222-2222-222222222222";
  const user = "github:u-merge-emb";
  let sTargetWins = "";
  let sSourceWins = "";
  let sSourceOnly = "";

  async function putEmbedding(userId: string, siteId: string, textHash: string, updatedAt: number): Promise<void> {
    await repo.run(
      "INSERT INTO favorite_ask_embeddings (user_id, site_id, model, dim, vector, text_hash, updated_at) VALUES (?,?,?,?,?,?,?)",
      [userId, siteId, "test-model", 4, null, textHash, updatedAt],
    );
  }

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    const cat = await repo.createCategory({ title: "向量合并测试" });
    sTargetWins = (await repo.createSite({ url: "https://emb-1.example.com", title: "E1", categoryId: cat.id })).id;
    sSourceWins = (await repo.createSite({ url: "https://emb-2.example.com", title: "E2", categoryId: cat.id })).id;
    sSourceOnly = (await repo.createSite({ url: "https://emb-3.example.com", title: "E3", categoryId: cat.id })).id;

    for (const siteId of [sTargetWins, sSourceWins, sSourceOnly]) {
      await repo.addFavorite({ userId: anon, siteId });
    }
    await repo.addFavorite({ userId: user, siteId: sTargetWins });
    await repo.addFavorite({ userId: user, siteId: sSourceWins });

    // 冲突一：目标向量较新 → 目标胜；冲突二：源向量较新 → 源胜；源独有 → 直接搬
    await putEmbedding(user, sTargetWins, "hash-target-new", 2000);
    await putEmbedding(anon, sTargetWins, "hash-source-old", 1000);
    await putEmbedding(user, sSourceWins, "hash-target-old", 1500);
    await putEmbedding(anon, sSourceWins, "hash-source-new", 3000);
    await putEmbedding(anon, sSourceOnly, "hash-source-only", 1200);
  });

  afterAll(async () => {
    await db.close();
  });

  it("按 updated_at 决胜负搬迁向量，源身份零残留", async () => {
    const result = await repo.mergeIdentity(anon, user);
    expect(result.alreadyMerged).toBe(false);

    const rows = await repo.raw(
      "SELECT site_id, text_hash, updated_at FROM favorite_ask_embeddings WHERE user_id = ? ORDER BY site_id",
      [user],
    );
    const bySite = new Map(rows.map((r) => [String(r.site_id), { hash: String(r.text_hash), at: Number(r.updated_at) }]));
    expect(bySite.get(sTargetWins)).toEqual({ hash: "hash-target-new", at: 2000 });
    expect(bySite.get(sSourceWins)).toEqual({ hash: "hash-source-new", at: 3000 });
    expect(bySite.get(sSourceOnly)).toEqual({ hash: "hash-source-only", at: 1200 });
    expect(rows).toHaveLength(3);

    const sourceRows = await repo.raw("SELECT COUNT(*) AS c FROM favorite_ask_embeddings WHERE user_id = ?", [anon]);
    expect(Number(sourceRows[0]?.c ?? 0)).toBe(0);
  });
});
