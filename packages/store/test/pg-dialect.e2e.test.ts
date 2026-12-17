/**
 * 跨方言（PostgreSQL）一致性测试。
 *
 * 背景：SQLite 是默认且唯一有自动化覆盖的方言；`scripts/pg-check.mts` 是手工脚本，
 * 需要真实 PG 才能跑 —— 意味着 PG 侧的 SQL 回归（标签聚合 / 软删除部分索引 /
 * FTS tsvector / 参数占位符）只能靠人肉复跑，很容易在改 Repository 时静默回归。
 *
 * 本套件复跑与 SQLite 套件**同一批核心断言**，跑在真 PG 上：
 *  - 未设置 NAVHUB_TEST_DATABASE_URL（或连不上）→ 全套件 skip，不误伤普通 CI
 *  - 设置了 → 与 SQLite 结果必须**逐项一致**，不一致就是方言 bug
 *
 * 连接示例（CI 的 postgres service 或 docker compose）：
 *   set NAVHUB_TEST_DATABASE_URL=postgres://navhub:navhub@127.0.0.1:5432/navhub_test
 *
 * pg_trgm 前置条件：本套件跑在 public schema，DDL 里那句裸
 * `CREATE EXTENSION IF NOT EXISTS pg_trgm` 只保证扩展存在、不保证装进 public。
 * 三个 e2e 套件并行共用同一库时，rollup-pg 的 search_path 会让扩展先落在
 * rollup_e2e，之后这里的 CREATE INDEX ... gin_trgm_ops 就报 operator class
 * 不存在、createContext 抛错、ctx 为空，红在下面那条连接断言上。
 * 所以扩展必须在套件启动前就钉在 public：CI 由 test-postgres 作业的
 * 「预装 pg_trgm 到 public」步骤 + scripts/run-pg-suite.mjs（spawn vitest 前）
 * 负责；不要只靠 DDL 兜底，也不要在本文件里再装一次——并行 worker 各装各的，
 * 正是这个 race 的来源。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../../apps/api/src/config.ts";
import { createContext, type AppContext } from "../../../apps/api/src/context.ts";

const DATABASE_URL = process.env.NAVHUB_TEST_DATABASE_URL;

/** 跳过条件的可读说明（写进测试标题，失败时不看日志也知道为什么没跑） */
const skip = DATABASE_URL
  ? false
  : "未设置 NAVHUB_TEST_DATABASE_URL（需真实 PostgreSQL；CI 由 postgres service 注入）";

// 连不上时整体 skip 而不是红：仓库在没有 PG 的环境（默认开发机）也必须能跑绿
let ctx: AppContext | null = null;
let connectError: string | null = null;
try {
  if (DATABASE_URL) {
    ctx = await createContext(loadConfig({
      mode: "standard",
      databaseUrl: DATABASE_URL,
      // 该套件只验存储与检索，不碰 embedding / LLM
      embedding: { model: "x", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: "./data/models", dim: 512, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubPgTest/0.1" },
      corsOrigins: ["*"],
    }));
  }
} catch (err) {
  connectError = err instanceof Error ? err.message : String(err);
}

afterAll(async () => {
  await ctx?.close();
});

describe.skipIf(!ctx)("跨方言：PostgreSQL 核心行为与 SQLite 一致", () => {
  const catId = "pg-e2e-cat";
  const subId = "pg-e2e-sub";
  // 拼音断言（zgtqw → 中国天气网）用；单独挂一个类目，避免影响后面的类目/标签计数断言
  const lifeId = "pg-e2e-life";
  let siteId = "";

  beforeAll(async () => {
    if (!ctx) return;
    // 干净起点：清掉本套件上一轮可能留下的数据
    for (const sql of [
      "DELETE FROM site_tags", "DELETE FROM tags", "DELETE FROM sites", "DELETE FROM categories",
      "DELETE FROM audit_logs", "DELETE FROM events", "DELETE FROM health_checks", "DELETE FROM jobs",
      "DELETE FROM user_profiles",
      /**
       * 用户域也必须清：本套件里既有「首次写入 existed=false」「vault 从 v1 开始」
       * 这类依赖初始状态的断言，也有 LWW 墓碑计数。上一轮残留会让第二次运行
       * 出现「expected true to be false」这类假失败——本地重复跑永远红，
       * 只有 CI 的一次性 PG 服务是绿的，等于把幂等缺陷藏起来了。
       */
      "DELETE FROM favorites", "DELETE FROM favorite_folders", "DELETE FROM search_history",
      "DELETE FROM user_vault_sync", "DELETE FROM identity_aliases", "DELETE FROM identity_merges",
      "DELETE FROM user_settings",
    ]) await ctx.db.pg!.query(sql);

    const cat = await ctx.repo.createCategory({ id: catId, title: "PG 方言类目" });
    const sub = await ctx.repo.createCategory({ id: subId, title: "PG 方言子类", parentId: catId });
    expect(cat.anchor).toBeTruthy();
    // 物化路径：子类目锚点必须挂在父级下（曾有 PG 行为差异）
    expect(sub.anchor.startsWith(catId + "/")).toBe(true);

    // 拼音首字母用例需要在库里有标题可归一为 zgtqw 的站点（与 SQLite 套件同款断言）；
    // 之前这里没建该站点，导致 "zgtqw" 必然零命中——是测试夹具缺失，不是检索 bug。
    await ctx.repo.createCategory({ id: lifeId, title: "PG 方言生活类目" });
    await ctx.repo.createSite({ url: "https://weather.example.com/pg", title: "中国天气网", categoryId: lifeId });
  });

  it("站点 + 中文标签写入与读回（group_concat vs string_agg 的聚合差异点）", async () => {
    const site = await ctx!.repo.createSite({
      url: "https://example.com/pg-dialect",
      title: "方言测试站",
      description: "用于验证 PG 与 SQLite 行为一致",
      categoryId: catId,
      tags: ["天气", "生活"],
    });
    siteId = site.id;
    expect(site.tags.sort()).toEqual(["天气", "生活"].sort());

    const found = await ctx!.repo.findSiteByUrl("https://example.com/pg-dialect");
    expect(found).not.toBeNull();
    expect(found!.tags.sort()).toEqual(["天气", "生活"].sort());
  });

  it("父类目过滤包含子类目（走 anchor LIKE，参数占位符 $1..$n 转换正确）", async () => {
    await ctx!.repo.createSite({ url: "https://example.com/pg-sub", title: "子类站点", categoryId: subId });
    const hits = await ctx!.search.search({ q: "", categoryId: catId, limit: 20 });
    expect(hits.hits.length).toBe(2);
  });

  it("检索：FTS（tsvector）/ 拼音 / 浏览模式可用", async () => {
    const fts = await ctx!.fts!.search("天气", 5);
    expect(fts.length).toBeGreaterThan(0);

    const py = await ctx!.search.search({ q: "zgtqw", limit: 5 });
    expect(py.hits.length).toBeGreaterThan(0);

    const browse = await ctx!.search.search({ q: "", limit: 10 });
    expect(browse.hits.length).toBeGreaterThan(0);
  });

  it("标签过滤（中文 slug）命中且不串（值参数化，非字符串拼接）", async () => {
    const hits = await ctx!.search.search({ q: "", tag: "天气", limit: 10 });
    expect(hits.hits.length).toBe(1);
  });

  it("软删除：正常查询排除、回收站可见、部分唯一索引允许同 URL 重加", async () => {
    await ctx!.repo.deleteSite(siteId);
    expect(await ctx!.repo.getSite(siteId)).toBeNull();
    expect(await ctx!.repo.findSiteByUrl("https://example.com/pg-dialect")).toBeNull();
    const trashed = await ctx!.repo.listDeletedSites(100);
    expect(trashed.some((s) => s.id === siteId)).toBe(true);

    // 部分唯一索引 WHERE deleted_at IS NULL：删后同 URL 立即可重加
    const reused = await ctx!.repo.createSite({
      url: "https://example.com/pg-dialect", title: "重加的同 URL", categoryId: catId,
    });
    expect(reused.id).not.toBe(siteId);
    expect((await ctx!.repo.getSite(reused.id))!.title).toBe("重加的同 URL");
    await ctx!.repo.purgeSite(reused.id);
  });

  it("标签删除解绑并刷新站点检索索引（PG 的 sites 更新触发 tsvector 同步）", async () => {
    const s = (await ctx!.repo.findSiteByUrl("https://example.com/pg-sub"))!;
    await ctx!.repo.setSiteTags(s.id, [...s.tags, "方言孤独特有"]);
    const tag = (await ctx!.repo.listTagsWithCounts()).find((t) => t.name === "方言孤独特有")!;
    expect(tag).toBeTruthy();

    const res = await ctx!.repo.deleteTag(tag.id);
    expect(res.unbound).toBeGreaterThanOrEqual(1);
    const after = (await ctx!.repo.getSite(s.id))!;
    expect(after.tags).not.toContain("方言孤独特有");
    // 索引同步：搜被删标签不再命中（fts_tokens 已重算）
    const hits = await ctx!.search.search({ q: "方言孤独特有", limit: 10 });
    expect(hits.hits.length).toBe(0);
  });

  it("巡检历史写入与读取（health_checks 双方言列类型）", async () => {
    const s = (await ctx!.repo.findSiteByUrl("https://example.com/pg-sub"))!;
    await ctx!.repo.updateSiteHealth(s.id, {
      httpStatus: 200, ok: true, latencyMs: 88, redirectTo: null, error: null, currentStatus: "active",
    });
    const series = await ctx!.repo.healthCheckSeries(Date.now() - 60_000);
    expect(series.length).toBeGreaterThanOrEqual(1);
    expect(series[0]!.ok).toBe(true);
    expect(series[0]!.latencyMs).toBe(88);
  });

  it("任务队列：认领 / 完成 / 退避到点判断（? 占位符 → $n）", async () => {
    const id = await ctx!.repo.enqueueJob("reindex", { vectors: false });
    const job = await ctx!.repo.claimNextJob();
    expect(job).not.toBeNull();
    expect(job!.id).toBe(id);
    expect(job!.attempts).toBe(1);
    expect(job!.nextRunAt).toBeNull();

    // 失败退避：回 pending 且到点前不被再次认领
    await ctx!.repo.completeJob(id, "测试失败", { retryAt: Date.now() + 3_600_000, runToken: job!.runToken });
    const pending = await ctx!.repo.claimNextJob();
    expect(pending === null || pending.id !== id).toBe(true);
    // 到点后可再次认领：把退避时间拨到过去模拟时间流逝（与 apps/api/test/jobs.test.ts 同做法）。
    // 注意不能用 completeJob(id, null)——那会把任务落成 done，当然再认领不到。
    await ctx!.db.pg!.query("UPDATE jobs SET next_run_at = $1 WHERE id = $2", [Date.now() - 1, id]);
    const again = await ctx!.repo.claimNextJob();
    expect(again?.id).toBe(id);
    expect(again!.attempts).toBe(2);
    await ctx!.repo.completeJob(again!.id, null, { runToken: again!.runToken });
  });

  it("审计与事件落库（BIGSERIAL 与 INTEGER 自增差异）", async () => {
    await ctx!.repo.audit({ actor: "pg-e2e", action: "pg.test", target: "x", ip: "127.0.0.1" });
    await ctx!.repo.recordEvent("search", { query: "方言" });
    const logs = await ctx!.repo.listAuditLogs({ action: "pg.test", limit: 10 });
    expect(logs.items.length).toBeGreaterThan(0);
    expect(logs.items[0]!.ip).toBe("127.0.0.1");
  });

  it("画像读写（JSON 列）roundtrip", async () => {
    await ctx!.repo.saveUserProfile("pg-e2e-user", {
      topCategories: [catId], topTags: ["天气"], visitedSiteIds: [siteId], favoriteSiteIds: [], searchCount: 3,
    });
    const profile = await ctx!.repo.getUserProfile("pg-e2e-user");
    expect(profile!.topCategories).toEqual([catId]);
    expect(profile!.searchCount).toBe(3);
    await ctx!.repo.deleteUserProfile("pg-e2e-user");
    expect(await ctx!.repo.getUserProfile("pg-e2e-user")).toBeNull();
  });

  /* -------------------- 用户域（N6 补齐：此前 PG 零覆盖） -------------------- */

  it("收藏：幂等写入 + 墓碑复活（ON CONFLICT DO NOTHING 与部分唯一索引）", async () => {
    const user = "pg-e2e-fav-user";
    const site = await ctx!.repo.createSite({ url: "https://example.com/pg-fav", title: "PG 收藏站", categoryId: catId });
    const first = await ctx!.repo.addFavorite({ userId: user, siteId: site.id });
    expect(first.existed).toBe(false);
    // 双写竞态：第二次必须是幂等 200，而不是撞唯一索引抛错
    const second = await ctx!.repo.addFavorite({ userId: user, siteId: site.id });
    expect(second.existed).toBe(true);
    expect((await ctx!.repo.listFavorites(user)).length).toBe(1);

    // 软删后再收藏 = 复活：墓碑必须被清掉，否则列表里看不到（SQLite 侧已修）
    expect(await ctx!.repo.removeFavorite(user, site.id)).toBe(true);
    expect((await ctx!.repo.listFavorites(user)).length).toBe(0);
    const revived = await ctx!.repo.addFavorite({ userId: user, siteId: site.id });
    expect(revived.existed).toBe(false);
    expect((await ctx!.repo.listFavorites(user)).length).toBe(1);
    await ctx!.repo.clearFavorites(user);
  });

  it("收藏：批量 ops 的 LWW 与墓碑传播（增量同步的服务端语义）", async () => {
    const user = "pg-e2e-sync-user";
    // 3c 钳制窗口 [now−30d, now+5min]：显式 at 用 T0 相对偏移
    const T0 = Date.now() - 120_000;
    const site = await ctx!.repo.createSite({ url: "https://example.com/pg-sync", title: "PG 同步站", categoryId: catId });

    const added = await ctx!.repo.applyFavoriteOps(user, [{ op: "add", siteId: site.id, note: "来自批量", at: T0 + 1_000 }]);
    expect(added.applied).toBe(1);
    expect(added.version).toBeGreaterThanOrEqual(T0 + 1_000);

    // at 不大于 updated_at → LWW 跳过（同一端的旧请求重放不能覆盖新状态）
    const stale = await ctx!.repo.applyFavoriteOps(user, [{ op: "add", siteId: site.id, note: "旧请求", at: T0 + 500 }]);
    expect(stale.applied).toBe(0);
    expect((await ctx!.repo.listFavorites(user))[0].note).toBe("来自批量");

    // remove 落墓碑，增量拉取必须能看到它（否则另一端永远不知道被删了）
    await ctx!.repo.applyFavoriteOps(user, [{ op: "remove", siteId: site.id, at: T0 + 2_000 }]);
    const since = await ctx!.repo.listFavoritesSince(user, T0 + 1_500);
    expect(since.items.length).toBe(1);
    expect(since.items[0].deletedAt).not.toBeNull();
    expect((await ctx!.repo.listFavorites(user)).length).toBe(0);
    await ctx!.repo.clearFavorites(user);
  });

  it("收藏列表：JOIN + LIKE 转义 + 分页在 PG 上等价", async () => {
    const user = "pg-e2e-list-user";
    const alpha = await ctx!.repo.createSite({ url: "https://alpha.example.com/pg", title: "Alpha 站", categoryId: catId });
    const beta = await ctx!.repo.createSite({ url: "https://beta.example.com/pg", title: "Beta 站", categoryId: catId });
    await ctx!.repo.addFavorite({ userId: user, siteId: alpha.id, note: "100% 命中" });
    await ctx!.repo.addFavorite({ userId: user, siteId: beta.id });

    const page = await ctx!.repo.listFavoritesPage(user, { limit: 1, offset: 0 });
    expect(page.total).toBe(2);
    expect(page.hasMore).toBe(true);
    const second = await ctx!.repo.listFavoritesPage(user, { limit: 1, offset: 1 });
    expect(second.hasMore).toBe(false);

    // 标题检索走 LEFT JOIN sites
    expect((await ctx!.repo.listFavoritesPage(user, { q: "Alpha" })).total).toBe(1);
    // 大小写不敏感须与 lite 等价：PG LIKE 本身敏感，靠 lower() 对齐
    expect((await ctx!.repo.listFavoritesPage(user, { q: "alpha" })).total).toBe(1);
    expect((await ctx!.repo.listFavoritesPage(user, { q: "BETA" })).total).toBe(1);
    // 备注检索 + `%` 必须当字面量：alpha 的备注含 "100%"，所以 q="%" 只命中它一条，
    // 而不是把两条都当通配符匹配；q="_" 没有任何字面量下划线，应为 0。
    expect((await ctx!.repo.listFavoritesPage(user, { q: "100%" })).total).toBe(1);
    expect((await ctx!.repo.listFavoritesPage(user, { q: "%" })).total).toBe(1);
    expect((await ctx!.repo.listFavoritesPage(user, { q: "_" })).total).toBe(0);
    // 标题排序：LOWER(COALESCE(...)) 是双方言表达式
    const sorted = await ctx!.repo.listFavoritesPage(user, { sort: "title", limit: 50 });
    expect(sorted.items.map((f) => f.siteId)).toEqual([alpha.id, beta.id]);
    await ctx!.repo.clearFavorites(user);
  });

  it("身份合并：收藏搬到目标身份，源身份不再有行", async () => {
    const source = "pg-e2e-merge-src";
    const target = "pg-e2e-merge-dst";
    const site = await ctx!.repo.createSite({ url: "https://example.com/pg-merge", title: "PG 合并站", categoryId: catId });
    await ctx!.repo.addFavorite({ userId: source, siteId: site.id });
    const result = await ctx!.repo.mergeIdentity(source, target);
    expect(result.favoritesMoved).toBe(1);
    expect((await ctx!.repo.listFavorites(target)).length).toBe(1);
    expect((await ctx!.repo.listFavorites(source)).length).toBe(0);
    // 解析别名：旧 id 的读写必须落到目标身份
    expect(await ctx!.repo.resolveIdentity(source)).toBe(target);
    await ctx!.repo.clearFavorites(target);
  });

  it("数据主权：设置水位读写 + 注销计数（PG 事务与布尔列）", async () => {
    const user = "pg-e2e-sovereign";
    const site = await ctx!.repo.createSite({ url: "https://example.com/pg-sovereign", title: "PG 主权站", categoryId: catId });
    await ctx!.repo.addFavorite({ userId: user, siteId: site.id });
    await ctx!.repo.updateUserSettings(user, { personalizationEnabled: false, favoriteSignalCutoff: 1_700_000_000_000 });
    const settings = await ctx!.repo.getUserSettings(user);
    expect(settings.personalizationEnabled).toBe(false);
    expect(settings.favoriteSignalCutoff).toBe(1_700_000_000_000);

    const counts = await ctx!.repo.deleteUserData(user);
    expect(counts.favorites).toBe(1);
    expect(counts.settings).toBe(1);
    expect((await ctx!.repo.listFavorites(user)).length).toBe(0);
    expect(await ctx!.repo.getUserSettings(user).then((s) => s.personalizationEnabled)).toBe(true);
  });

  it("专题条目按 item sort 聚合排序（PG 不允许 GROUP BY s.id + ORDER BY ci.sort）", async () => {
    const a = await ctx!.repo.createSite({ url: "https://example.com/pg-col-a", title: "专题条目甲", categoryId: lifeId });
    const b = await ctx!.repo.createSite({ url: "https://example.com/pg-col-b", title: "专题条目乙", categoryId: lifeId });
    await ctx!.repo.upsertCollection({ slug: "pg-e2e-col", title: "PG 专题", sites: [b.id, a.id] });
    // PG 上 ORDER BY ci.sort 会直接报错（列必须出现在 GROUP BY 或聚合里），
    // SQLite 宽松放行——回归护栏：双方言都必须按 sort 返回。
    const sites = await ctx!.repo.listCollectionSites("pg-e2e-col");
    expect(sites.map((s) => s.id)).toEqual([b.id, a.id]);
  });
});

describe.skipIf(!ctx)("跨方言：用户域（T9）与 SQLite 一致", () => {
  /**
   * 本 describe 复用第一个 describe 建的类目，但不能假设它一定存在：
   * 单跑本文件时 beforeAll 顺序虽固定，跳过/过滤执行时未必。显式 ensure 一次，
   * 同时修掉此前 `catId is not defined` 的作用域错误（CI 上必红）。
   */
  const catId = "pg-e2e-cat";
  beforeAll(async () => {
    if (!ctx) return;
    const existing = await ctx.repo.getCategory(catId);
    if (!existing) await ctx.repo.createCategory({ id: catId, title: "PG 方言类目" });
  });

  it("mergeIdentity 迁移收藏/历史/设置并写别名；别名解析可跟随", async () => {
    if (!ctx) return;
    const repo = ctx.repo;
    const anon = "anon-99999999-9999-9999-9999-999999999901";
    const target = "github:pg-merge-target";
    await repo.addFavorite({ userId: anon, siteId: "pg-merge-site-1" });
    await repo.recordSearch(anon, "pg 合并前的搜索", 3);
    await repo.updateUserSettings(anon, { defaultSearchEngine: "bing" });

    const stats = await repo.mergeIdentity(anon, target);
    expect(stats.favoritesMoved).toBeGreaterThanOrEqual(1);

    // 旧 id 解析到新 id，数据在新 id 下可见
    expect(await repo.resolveIdentity(anon)).toBe(target);
    const favs = await repo.listFavorites(target);
    expect(favs.some((f) => f.siteId === "pg-merge-site-1")).toBe(true);
    const settings = await repo.getUserSettings(target);
    expect(settings.defaultSearchEngine).toBe("bing");
    const history = await repo.listSearchHistory(target, 10);
    expect(history.some((h) => h.query === "pg 合并前的搜索")).toBe(true);

    // 清理：注销覆盖（同时验证 deleteUserData 在 PG 上可用）
    await repo.deleteUserData(target);
    expect(await repo.listFavorites(target)).toHaveLength(0);
  });

  it("addFavorite 幂等：并发/重复双写不 500，existed 语义正确", async () => {
    if (!ctx) return;
    const repo = ctx.repo;
    const user = "github:pg-fav-dup";
    const first = await repo.addFavorite({ userId: user, siteId: "pg-fav-dup-site" });
    expect(first.existed).toBe(false);
    const second = await repo.addFavorite({ userId: user, siteId: "pg-fav-dup-site" });
    expect(second.existed).toBe(true);
    expect(await repo.listFavorites(user)).toHaveLength(1);
  });

  it("saveUserVault 版本 CAS：旧版本写 409 语义（conflict），新版本可写", async () => {
    if (!ctx) return;
    const repo = ctx.repo;
    const user = "github:pg-vault-cas";
    const saved = await repo.saveUserVault(user, "v1-payload");
    expect(saved.version).toBe(1);
    /**
     * 冲突要用**真正过期的前置版本**来构造：保存后云端已是 v1，
     * 再拿 expectedVersion=1 写入是合法覆盖，不会冲突。
     * 这里用 0（客户端以为云端没有金库）代表另一端基于旧快照写入。
     */
    const conflict = await repo.saveUserVaultIfUnchanged(user, "stale", 0);
    expect(conflict.conflict).toBe(true);
    const ok = await repo.saveUserVaultIfUnchanged(user, "v2-payload", 1);
    expect(ok.conflict).toBeFalsy();
    expect(ok.version).toBe(2);
  });

  it("user_settings per-field 合并（T10 语义）在 PG 上成立", async () => {
    if (!ctx) return;
    const repo = ctx.repo;
    const user = "github:pg-settings-merge";
    await repo.updateUserSettings(user, { defaultSearchEngine: "bing" });
    const after = await repo.updateUserSettings(user, { historyRetentionDays: 30 });
    expect(after.defaultSearchEngine).toBe("bing");
    expect(after.historyRetentionDays).toBe(30);
  });

  /**
   * 批量路径（2026-10-24 性能改造）的跨方言验证。
   *
   * 这三个函数是「备份恢复 5 万条」的承载者，却只在 SQLite 上验证过。
   * PG 侧的差异点很具体：多值 INSERT 的参数占位符（? → $1..$n）、
   * BYTEA 绑定、以及事务内批量语句失败后的回滚边界。
   */
  it("findExistingSiteUrls：三变体命中 + 软删行排除（PG 的多值 IN）", async () => {
    if (!ctx) return;
    const repo = ctx.repo;
    const target = await repo.createSite({
      url: "https://pg-batch-dup.example.com/", title: "PG 批量去重", categoryId: catId,
    });

    // 库内是带斜杠的写法，用三种入参探：原文 / 无斜杠 / 归一后
    const found = await repo.findExistingSiteUrls([
      "https://pg-batch-dup.example.com/",
      "https://pg-batch-dup.example.com",
      "https://pg-batch-unique.example.com",
    ]);
    expect(found.has("https://pg-batch-dup.example.com/")).toBe(true);
    expect(found.has("https://pg-batch-dup.example.com")).toBe(true);
    expect(found.has("https://pg-batch-unique.example.com")).toBe(false);

    // 软删后不再算「已存在」（允许重新导入，与 findSiteByUrl 同口径）
    await repo.deleteSite(target.id);
    const afterDelete = await repo.findExistingSiteUrls(["https://pg-batch-dup.example.com"]);
    expect(afterDelete.has("https://pg-batch-dup.example.com")).toBe(false);
    await repo.purgeSite(target.id);
  });

  it("insertSitesBulk：多值 INSERT + 标签批量 + hydrate:false（PG 占位符与 BYTEA 无关，但 INSERT 形态不同）", async () => {
    if (!ctx) return;
    const repo = ctx.repo;
    const inputs = Array.from({ length: 45 }, (_, i) => ({
      id: `pg-bulk-${i}`,
      url: `https://pg-bulk-${i}.example.com`,
      title: `PG 批量站点 ${i}`,
      description: `描述 ${i}`,
      categoryId: catId,
      // 重复标签必须被去重，否则 site_tags 唯一约束会让整批失败
      tags: ["批量", "批量", `批${i % 3}`],
    }));

    const result = await repo.insertSitesBulk(inputs, { hydrate: false });
    expect(result.count).toBe(45);
    expect(result.sites).toHaveLength(0);

    const rows = await repo.raw(
      "SELECT COUNT(*) AS c FROM sites WHERE url LIKE ? AND deleted_at IS NULL",
      ["https://pg-bulk-%"],
    );
    expect(Number(rows[0]?.c ?? 0)).toBe(45);

    // 抽查字段与标签（多值 INSERT 最容易在这里错位）
    const one = await repo.getSite("pg-bulk-7");
    expect(one).not.toBeNull();
    expect(one!.title).toBe("PG 批量站点 7");
    expect(one!.status).toBe("active");
    expect(one!.tags).toContain("批量");

    // 回读模式也必须可用（调用方需要完整对象时）
    const hydrated = await repo.insertSitesBulk([
      { id: "pg-bulk-hydrate", url: "https://pg-bulk-hydrate.example.com", title: "回读", categoryId: catId },
    ]);
    expect(hydrated.sites).toHaveLength(1);
    expect(hydrated.sites[0]!.id).toBe("pg-bulk-hydrate");

    /**
     * 停用态透传（2026-10-24 备份恢复修复的 PG 侧回归）。
     *
     * 冷备恢复把 `enabled` 映射成 `enabled=false + status=archived`。
     * PG 的 BOOLEAN 绑定与 SQLite 的 0/1 不同，必须验证读回的不是字符串
     * "false"、也没有被缺省值 true 覆盖。
     */
    const hidden = await repo.insertSitesBulk([
      {
        id: "pg-bulk-hidden",
        url: "https://pg-bulk-hidden.example.com",
        title: "停用站点",
        categoryId: catId,
        enabled: false,
        status: "archived",
      },
    ]);
    expect(hidden.sites).toHaveLength(1);
    expect(hidden.sites[0]!.enabled).toBe(false);
    expect(hidden.sites[0]!.status).toBe("archived");
  });

  it("insertSitesBulk 的原子性：事务内失败整体回滚（备份恢复 409 语义的地基）", async () => {
    if (!ctx) return;
    const repo = ctx.repo;
    const before = await repo.raw(
      "SELECT COUNT(*) AS c FROM sites WHERE url LIKE ?",
      ["https://pg-bulk-rollback-%"],
    );

    await expect(
      repo.withTransaction(async () => {
        await repo.insertSitesBulk(
          Array.from({ length: 12 }, (_, i) => ({
            id: `pg-bulk-rb-${i}`,
            url: `https://pg-bulk-rollback-${i}.example.com`,
            title: `回滚 ${i}`,
            categoryId: catId,
          })),
          { hydrate: false },
        );
        throw new Error("模拟第 N 条失败");
      }),
    ).rejects.toThrow("模拟第 N 条失败");

    const after = await repo.raw(
      "SELECT COUNT(*) AS c FROM sites WHERE url LIKE ?",
      ["https://pg-bulk-rollback-%"],
    );
    expect(Number(after[0]?.c ?? 0)).toBe(Number(before[0]?.c ?? 0));
  });

  it("saveEmbeddingsBatch：一条多值 UPSERT 跨分片写入（PG 的 bytea + ON CONFLICT）", async () => {
    if (!ctx) return;
    const repo = ctx.repo;
    const records = Array.from({ length: 150 }, (_, i) => ({
      siteId: `pg-emb-${i}`,
      model: "pg-batch-model",
      vector: Float32Array.from({ length: 8 }, (_, k) => i + k / 10),
    }));
    await repo.saveEmbeddingsBatch(records);

    const rows = await repo.raw(
      "SELECT COUNT(*) AS c FROM embeddings WHERE model = ?",
      ["pg-batch-model"],
    );
    expect(Number(rows[0]?.c ?? 0)).toBe(150);

    // 覆盖语义：同一 site_id 再写不新增行
    await repo.saveEmbeddingsBatch([{ siteId: "pg-emb-0", model: "pg-batch-model", vector: new Float32Array(8) }]);
    const again = await repo.raw(
      "SELECT COUNT(*) AS c FROM embeddings WHERE model = ?",
      ["pg-batch-model"],
    );
    expect(Number(again[0]?.c ?? 0)).toBe(150);
  });
});

describe("连接前置条件", () => {
  it("未配置或连不上时明确说明（不是悄悄跳过）", () => {
    if (!DATABASE_URL) {
      // 保持 skip 语义：这条在未配置时记录原因，配置了但连不上时才失败
      expect(skip).toBeTruthy();
      console.warn("[pg-dialect] 跳过：未设置 NAVHUB_TEST_DATABASE_URL");
    } else {
      expect(connectError, "设置了 NAVHUB_TEST_DATABASE_URL 但连接失败：" + connectError).toBeNull();
      expect(ctx, "应成功创建 PG 上下文").not.toBeNull();
    }
  });
});

describe.skipIf(!ctx)("跨方言：布尔列字面量（enabled/featured）PG 不报错", () => {
  it("screenshotStats / listScreenshotDueSites / reviveSitesFromSnapshot 在 PG 可跑", async () => {
    const stats = await ctx!.repo.screenshotStats();
    expect(typeof stats.activeSites).toBe("number");
    const due = await ctx!.repo.listScreenshotDueSites({ limit: 5 });
    expect(Array.isArray(due)).toBe(true);
    // 软删后快照复活：featured = FALSE 字面量路径
    const catId = "pg-bool-cat";
    await ctx!.repo.createCategory({ id: catId, title: "PG 布尔类目" }).catch(() => undefined);
    const site = await ctx!.repo.createSite({ url: "https://bool.example.com/pg", title: "布尔站", categoryId: catId });
    await ctx!.db.pg!.query("UPDATE sites SET deleted_at = $1 WHERE id = $2", [Date.now(), site.id]);
    const revived = await ctx!.repo.reviveSitesFromSnapshot([{
      id: site.id, url: "https://bool.example.com/pg", title: "布尔站",
      description: null, categoryId: catId, iconKey: null, enabled: true, sort: 0,
    }]);
    expect(revived).toBe(1);
  });
});
