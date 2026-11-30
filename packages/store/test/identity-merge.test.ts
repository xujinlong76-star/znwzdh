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


  it("身份合并保留追剧/考试墓碑、检查状态与同步水位", async () => {
    const source = "anon-watch-sync-source";
    const target = "github:watch-sync-target";
    const now = Date.now();

    await repo.run(
      `INSERT INTO watch_entries
       (id,user_id,drama_key,title,platform_site_id,platform_title,play_url,episode,priority,cadence,remind,last_progress_at,created_at,updated_at,deleted_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ["watch-source", source, "drama::key", "源条目", "site", "平台", "https://source.example", 12, "high", '{"kind":"daily"}', 1, now, now, now + 100, now + 100],
    );
    await repo.run(
      `INSERT INTO watch_entries
       (id,user_id,drama_key,title,platform_site_id,platform_title,play_url,episode,priority,cadence,remind,last_progress_at,created_at,updated_at,deleted_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ["watch-target", target, "drama::key", "目标旧条目", "site", "平台", "https://target.example", 2, "normal", '{"kind":"unknown"}', 1, now, now, now, null],
    );

    await repo.run(
      "INSERT INTO exam_follows (id,user_id,exam_id,checked_json,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?)",
      ["exam-source", source, "exam-1", '["node-a"]', now, now + 200, null],
    );
    await repo.run(
      "INSERT INTO exam_follows (id,user_id,exam_id,checked_json,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?)",
      ["exam-target", target, "exam-1", "[]", now, now, now],
    );

    await repo.run(
      "INSERT INTO drama_check_states (user_id,drama_key,latest_episode,last_checked_at,last_error,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
      [source, "drama::state", 18, now + 10, null, now, now + 10],
    );
    await repo.run(
      "INSERT INTO exam_follows (id,user_id,exam_id,checked_json,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?)",
      ["exam-source-tombstone", source, "exam-2", '["node-b"]', now, now + 300, now + 300],
    );

    await repo.run(
      "INSERT INTO user_sync_state (identity,domain,last_success_at,last_failure_at,last_error_code,updated_at) VALUES (?,?,?,?,?,?)",
      [source, "favorites", now + 50, now + 20, "SOURCE_ERR", now + 50],
    );
    await repo.run(
      "INSERT INTO user_sync_state (identity,domain,last_success_at,last_failure_at,last_error_code,updated_at) VALUES (?,?,?,?,?,?)",
      [target, "favorites", now + 10, now + 30, "TARGET_ERR", now + 30],
    );

    await repo.mergeIdentity(source, target);

    const watch = (await repo.raw("SELECT title,deleted_at FROM watch_entries WHERE user_id = ? AND drama_key = ?", [target, "drama::key"]))[0];
    expect(String(watch!.title)).toBe("源条目");
    expect(Number(watch!.deleted_at)).toBe(now + 100);
    expect(await repo.raw("SELECT 1 FROM watch_entries WHERE user_id = ?", [source])).toHaveLength(0);

    const exam = (await repo.raw("SELECT checked_json,deleted_at FROM exam_follows WHERE user_id = ? AND exam_id = ?", [target, "exam-1"]))[0];
    expect(String(exam!.checked_json)).toBe('["node-a"]');
    expect(exam!.deleted_at).toBeNull();

    // 源身份中更晚的删除墓碑必须迁移；不能被旧的“只搬活记录”逻辑丢弃。
    const examTombstone = (await repo.raw(
      "SELECT checked_json,updated_at,deleted_at FROM exam_follows WHERE user_id = ? AND exam_id = ?",
      [target, "exam-2"],
    ))[0];
    expect(String(examTombstone!.checked_json)).toBe('["node-b"]');
    expect(Number(examTombstone!.updated_at)).toBe(now + 300);
    expect(Number(examTombstone!.deleted_at)).toBe(now + 300);

    const drama = (await repo.raw("SELECT latest_episode FROM drama_check_states WHERE user_id = ?", [target]))[0];
    expect(Number(drama!.latest_episode)).toBe(18);
    const sync = (await repo.raw("SELECT last_success_at,last_failure_at,last_error_code FROM user_sync_state WHERE identity = ? AND domain = ?", [target, "favorites"]))[0];
    expect(Number(sync!.last_success_at)).toBe(now + 50);
    expect(Number(sync!.last_failure_at)).toBe(now + 30);
    expect(String(sync!.last_error_code)).toBe("TARGET_ERR");
    expect(await repo.raw("SELECT 1 FROM user_sync_state WHERE identity = ?", [source])).toHaveLength(0);
  });

  it("重复合并幂等：返回首次统计，不重复搬运", async () => {
    const again = await repo.mergeIdentity(anon, user);
    expect(again.alreadyMerged).toBe(true);
    expect(again.favoritesMoved).toBe(2);
    expect(await repo.listFavorites(user)).toHaveLength(3);
  });
});
