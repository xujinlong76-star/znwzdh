import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  migrateNewsItems,
  cleanExpiredDerivedNewsItems,
  cleanOverflowDerivedNewsItems,
  DEFAULT_DERIVED_NEWS_TTL_DAYS,
  DEFAULT_DERIVED_NEWS_MAX_ROWS,
} from "../src/migrations/news-items.ts";
import { migrateNewsDerivedUnique } from "../src/migrations/news-derived-unique.ts";

/** W353：news_items 冻结 Schema 迁移 + 仓储函数（A 人工 pending / C 派生 approved）。 */
describe("news_items 迁移与仓储", () => {
  let db: Db;
  let repo: Repository;
  beforeEach(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterEach(async () => { await db.close(); });

  it("迁移 dryRun 默认：不执行 DDL；dryRun:false 建表与索引", async () => {
    // openDb 已跑版本迁移建表；用独立库绕开，才能观察 dryRun 的「不建」语义
    const bare = new Database(":memory:");
    const bareDb = { dialect: "sqlite", sqlite: bare } as unknown as Db;
    try {
      const preview = await migrateNewsItems(bareDb);
      expect(preview).toEqual({ dryRun: true, created: false });
      expect(bare.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='news_items'").all()).toHaveLength(0);
      const applied = await migrateNewsItems(bareDb, { dryRun: false });
      expect(applied).toEqual({ dryRun: false, created: true });
      expect(bare.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='news_items'").all()).toHaveLength(1);
      expect(bare.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='news_items_published_idx'").all()).toHaveLength(1);
    } finally { bare.close(); }
  });

  it("冻结 Schema 字段与默认值逐条存在", async () => {
    await migrateNewsItems(db, { dryRun: false });
    const cols = (db.sqlite!.prepare("PRAGMA table_info(news_items)").all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toEqual([
      "id", "title", "summary", "source_url", "published_at", "tags",
      "status", "derived_from", "site_ids", "created_at", "updated_at",
    ]);
    const sql = (db.sqlite!.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='news_items'").get() as { sql: string }).sql;
    expect(sql).toContain("status TEXT NOT NULL DEFAULT 'pending'");
    expect(sql).toContain("tags TEXT NOT NULL DEFAULT '[]'");
    expect(sql).toContain("site_ids TEXT NOT NULL DEFAULT '[]'");
  });

  it("PG 分支：mock 双方言 DDL 与缺连接抛错", async () => {
    const calls: string[] = [];
    const pgDb = { dialect: "pg", pg: { query: async (sql: string) => { calls.push(sql); return { rows: [] }; } } } as unknown as Db;
    await migrateNewsItems(pgDb, { dryRun: false });
    expect(calls[0]).toContain("published_at BIGINT");
    expect(calls[1]).toContain("news_items_published_idx");
    await expect(migrateNewsItems({ dialect: "pg" } as Db, { dryRun: false })).rejects.toThrow("缺少 pg 连接");
    await expect(migrateNewsItems({ dialect: "sqlite" } as Db, { dryRun: false })).rejects.toThrow("缺少 sqlite 连接");
  });

  it("派生批次唯一索引：SQLite 表达式索引生效，PG 分支走 jsonb 表达式", async () => {
    const idx = await repo.raw("SELECT name, sql FROM sqlite_master WHERE type='index' AND name='news_items_derived_uniq'");
    expect(idx).toHaveLength(1);
    expect(String(idx[0]!.sql)).toContain("json_extract(site_ids, '$[0]')");

    const insert =
      "INSERT INTO news_items (id,title,summary,published_at,tags,status,derived_from,site_ids,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)";
    await repo.run(insert, ["u1", "t", "", 1, "[]", "approved", "batch", '["s1"]', 1, 1]);
    // 同 (derived_from, 主站点) 的裸 INSERT 必须被唯一索引拦下
    await expect(repo.run(insert, ["u2", "t", "", 1, "[]", "approved", "batch", '["s1"]', 1, 1])).rejects.toThrow("UNIQUE");
    // 同 derived_from 不同主站点允许：单条派生管道对每个新站都写 'new-site'
    await repo.run(insert, ["u3", "t", "", 1, "[]", "approved", "batch", '["s2"]', 1, 1]);

    const calls: string[] = [];
    const pgDb = { dialect: "pg", pg: { query: async (sql: string) => { calls.push(sql); return { rows: [] }; } } } as unknown as Db;
    await migrateNewsDerivedUnique(pgDb);
    // 2026-12-09：迁移先跑存量去重（PG 分支 DELETE USING，同样用 jsonb 表达式），
    // 再建唯一索引。断言定位到索引 DDL 调用，保留「PG 分支走 jsonb 表达式」的原意。
    const idxCall = calls.find((c) => c.includes("CREATE UNIQUE INDEX"));
    expect(idxCall).toContain("(site_ids::jsonb)->>0");
    await expect(migrateNewsDerivedUnique({ dialect: "pg" } as Db)).rejects.toThrow("缺少 pg 连接");
    await expect(migrateNewsDerivedUnique({ dialect: "sqlite" } as Db)).rejects.toThrow("缺少 sqlite 连接");
  });

  it("A 管道人工插入：derived_from=NULL、status=pending，tags/site_ids 数组回读", async () => {
    await migrateNewsItems(db, { dryRun: false });
    const item = await repo.insertNewsItem({
      id: "n1", title: "新收录 X 站", summary: "摘要", publishedAt: 1000,
      tags: ["AI", "工具"], siteIds: ["s1", "s2"], now: 500,
    });
    expect(item).toMatchObject({
      id: "n1", title: "新收录 X 站", status: "pending", derivedFrom: null,
      tags: ["AI", "工具"], siteIds: ["s1", "s2"], publishedAt: 1000,
    });
    const raw = db.sqlite!.prepare("SELECT derived_from, status FROM news_items WHERE id='n1'").get() as Record<string, unknown>;
    expect(raw.derived_from).toBeNull();
    expect(raw.status).toBe("pending");
  });

  it("C 管道派生插入：derived_from='new-site'、直接 approved（分叉核心）", async () => {
    await migrateNewsItems(db, { dryRun: false });
    const item = await repo.insertDerivedNewsItem({
      id: "n2", title: "新收录了 Y 站", publishedAt: 2000,
      derivedFrom: "new-site", siteIds: ["s3"], now: 500,
    });
    expect(item).toMatchObject({ id: "n2", status: "approved", derivedFrom: "new-site", siteIds: ["s3"] });
    const raw = db.sqlite!.prepare("SELECT derived_from, status FROM news_items WHERE id='n2'").get() as Record<string, unknown>;
    expect(raw.status).toBe("approved");
    expect(raw.derived_from).toBe("new-site");
  });

  it("派生来源为空被拒绝（防人工内容误走免审）", async () => {
    await migrateNewsItems(db, { dryRun: false });
    await expect(repo.insertDerivedNewsItem({
      id: "bad", title: "x", publishedAt: 1, derivedFrom: "   ",
    })).rejects.toThrow("必须提供非空 derivedFrom");
  });

  it("列表按 (status, published_at DESC) 且只返回指定态；按 id 读", async () => {
    await migrateNewsItems(db, { dryRun: false });
    await repo.insertNewsItem({ id: "a", title: "A", publishedAt: 100, now: 1 });
    await repo.insertDerivedNewsItem({ id: "b", title: "B", publishedAt: 300, derivedFrom: "new-site", now: 1 });
    await repo.insertDerivedNewsItem({ id: "c", title: "C", publishedAt: 200, derivedFrom: "new-site", now: 1 });
    const approved = await repo.listNewsItems({ status: "approved" });
    expect(approved.map((x) => x.id)).toEqual(["b", "c"]); // published_at DESC
    const pending = await repo.listNewsItems({ status: "pending" });
    expect(pending.map((x) => x.id)).toEqual(["a"]);
    expect((await repo.getNewsItem("b"))!.title).toBe("B");
    expect(await repo.getNewsItem("missing")).toBeNull();
  });

  it("EXPLAIN QUERY PLAN：列表命中 news_items_published_idx", async () => {
    await migrateNewsItems(db, { dryRun: false });
    const plan = await repo.raw("EXPLAIN QUERY PLAN SELECT * FROM news_items WHERE status = ? ORDER BY published_at DESC LIMIT ?", ["approved", 20]);
    const detail = plan.map((r) => String(r.detail ?? "")).join(" | ");
    // eslint-disable-next-line no-console
    console.log("[W353 EXPLAIN]", detail);
    expect(detail).toContain("news_items_published_idx");
  });
});

/** W354：只清派生旧行，人工行永不删；dryRun 双态；TTL 边界。 */
describe("news_items 派生保留期清理", () => {
  const DAY = 24 * 60 * 60 * 1000;

  function seedNews(db: Db, now: number) {
    const row = (id: string, derived: string | null, ageDays: number) =>
      `INSERT INTO news_items (id,title,summary,published_at,tags,status,derived_from,site_ids,created_at,updated_at) ` +
      `VALUES ('${id}','t','s',${now - ageDays * DAY},'[]','approved',${derived === null ? "NULL" : `'${derived}'`},'[]',1,1)`;
    db.sqlite!.exec([
      row("old-derived", "new-site", 91),
      row("fresh-derived", "new-site", 1),
      row("old-human", null, 200),
      row("edge-derived", "new-site", 90),
    ].join(";"));
  }

  it("默认 TTL=90 天", () => {
    expect(DEFAULT_DERIVED_NEWS_TTL_DAYS).toBe(90);
  });

  it("dryRun 默认：统计命中但不删任何行", async () => {
    const bare = new Database(":memory:");
    const db = { dialect: "sqlite", sqlite: bare } as unknown as Db;
    try {
      await migrateNewsItems(db, { dryRun: false });
      const now = Date.now();
      seedNews(db, now);
      const r = await cleanExpiredDerivedNewsItems(db, { now });
      expect(r).toMatchObject({ dryRun: true, keepDays: 90, matched: 1, deleted: 0 });
      expect((bare.prepare("SELECT COUNT(*) AS c FROM news_items").get() as { c: number }).c).toBe(4);
    } finally { bare.close(); }
  });

  it("dryRun:false：只清 91 天派生行；人工行/新派生/90 天边界保留", async () => {
    const bare = new Database(":memory:");
    const db = { dialect: "sqlite", sqlite: bare } as unknown as Db;
    try {
      await migrateNewsItems(db, { dryRun: false });
      const now = Date.now();
      seedNews(db, now);
      const r = await cleanExpiredDerivedNewsItems(db, { dryRun: false, now });
      expect(r).toMatchObject({ dryRun: false, keepDays: 90, matched: 1, deleted: 1 });
      const ids = (bare.prepare("SELECT id FROM news_items ORDER BY id").all() as Array<{ id: string }>).map((x) => x.id);
      expect(ids).toEqual(["edge-derived", "fresh-derived", "old-human"]);
    } finally { bare.close(); }
  });

  it("幂等：第二遍 matched/deleted 均为 0", async () => {
    const bare = new Database(":memory:");
    const db = { dialect: "sqlite", sqlite: bare } as unknown as Db;
    try {
      await migrateNewsItems(db, { dryRun: false });
      const now = Date.now();
      seedNews(db, now);
      await cleanExpiredDerivedNewsItems(db, { dryRun: false, now });
      const again = await cleanExpiredDerivedNewsItems(db, { dryRun: false, now });
      expect(again).toMatchObject({ matched: 0, deleted: 0 });
    } finally { bare.close(); }
  });

  it("PG 分支：SQL 含 derived_from IS NOT NULL 与 published_at 下界；缺连接抛错", async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const db = { dialect: "pg", pg: { query: async (sql: string, params?: unknown[]) => { calls.push({ sql, params }); return { rows: [] }; } } } as unknown as Db;
    const r = await cleanExpiredDerivedNewsItems(db, { dryRun: false });
    expect(r).toMatchObject({ matched: 0, deleted: 0 });
    expect(calls[0]!.sql).toContain("derived_from IS NOT NULL");
    expect(calls[0]!.sql).toContain("published_at < $1");
    await expect(cleanExpiredDerivedNewsItems({ dialect: "pg" } as Db)).rejects.toThrow("缺少 pg 连接");
    await expect(cleanExpiredDerivedNewsItems({ dialect: "sqlite" } as Db)).rejects.toThrow("缺少 sqlite 连接");
  });
});

/** W359：非 approved 派生行数量上限清理（SPEC §9③ 数量上限半边）。 */
describe("news_items 派生数量上限清理", () => {
  function seed(
    db: Db,
    rows: Array<{ id: string; derived: string | null; status: string; publishedAt: number }>,
  ) {
    const stmt = db.sqlite!.prepare(
      "INSERT INTO news_items (id,title,summary,published_at,tags,status,derived_from,site_ids,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    );
    for (const r of rows) stmt.run(r.id, "t", "s", r.publishedAt, "[]", r.status, r.derived, "[]", 1, 1);
  }

  function listIds(db: Db): string[] {
    return (db.sqlite!.prepare("SELECT id FROM news_items ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);
  }

  async function bareDb(): Promise<{ db: Db; bare: ReturnType<typeof Database> }> {
    const bare = new Database(":memory:");
    const db = { dialect: "sqlite", sqlite: bare } as unknown as Db;
    await migrateNewsItems(db, { dryRun: false });
    return { db, bare };
  }

  it("默认上限 500；dryRun 默认只统计不删（matched 与实删同口径）", async () => {
    expect(DEFAULT_DERIVED_NEWS_MAX_ROWS).toBe(500);
    const { db, bare } = await bareDb();
    try {
      seed(db, [100, 200, 300, 400, 500].map((p, i) => ({ id: `d${i}`, derived: "new-site:2026-12-05", status: "pending", publishedAt: p })));
      const r = await cleanOverflowDerivedNewsItems(db, { maxRows: 3 });
      expect(r).toMatchObject({ dryRun: true, maxRows: 3, total: 5, matched: 2, deleted: 0 });
      expect((bare.prepare("SELECT COUNT(*) AS c FROM news_items").get() as { c: number }).c).toBe(5);
    } finally { bare.close(); }
  });

  it("dryRun:false：保留最新 maxRows 条，只删较老的非 approved 派生行", async () => {
    const { db, bare } = await bareDb();
    try {
      seed(db, [100, 200, 300, 400, 500].map((p, i) => ({ id: `d${i}`, derived: "new-site:2026-12-05", status: "pending", publishedAt: p })));
      const r = await cleanOverflowDerivedNewsItems(db, { maxRows: 3, dryRun: false });
      expect(r).toMatchObject({ dryRun: false, total: 5, matched: 2, deleted: 2 });
      // 最新 3 条（publishedAt 300/400/500）保留，最旧两条删除
      expect(listIds(db)).toEqual(["d2", "d3", "d4"]);
    } finally { bare.close(); }
  });

  it("approved 派生行豁免：不计数、不删除（公开列表不被上限抽走）", async () => {
    const { db, bare } = await bareDb();
    try {
      seed(db, [
        // 3 条 approved 派生（应豁免，即使很老）
        { id: "a1", derived: "new-site:2026-11-01", status: "approved", publishedAt: 10 },
        { id: "a2", derived: "new-site:2026-11-02", status: "approved", publishedAt: 20 },
        { id: "a3", derived: "new-site:2026-11-03", status: "approved", publishedAt: 30 },
        // 5 条 pending 派生（超量 2 条）
        { id: "p1", derived: "new-site:2026-12-05", status: "pending", publishedAt: 100 },
        { id: "p2", derived: "new-site:2026-12-05", status: "pending", publishedAt: 200 },
        { id: "p3", derived: "new-site:2026-12-05", status: "pending", publishedAt: 300 },
        { id: "p4", derived: "new-site:2026-12-05", status: "pending", publishedAt: 400 },
        { id: "p5", derived: "new-site:2026-12-05", status: "pending", publishedAt: 500 },
      ]);
      const r = await cleanOverflowDerivedNewsItems(db, { maxRows: 3, dryRun: false });
      expect(r).toMatchObject({ total: 5, matched: 2, deleted: 2 }); // 只按非 approved 计
      expect(listIds(db)).toEqual(["a1", "a2", "a3", "p3", "p4", "p5"]);
    } finally { bare.close(); }
  });

  it("人工行（derived_from IS NULL）不受上限影响：即使最老也不删", async () => {
    const { db, bare } = await bareDb();
    try {
      seed(db, [
        { id: "h1", derived: null, status: "pending", publishedAt: 1 },
        { id: "h2", derived: null, status: "approved", publishedAt: 2 },
        { id: "p1", derived: "new-site:2026-12-05", status: "pending", publishedAt: 100 },
        { id: "p2", derived: "new-site:2026-12-05", status: "pending", publishedAt: 200 },
        { id: "p3", derived: "new-site:2026-12-05", status: "pending", publishedAt: 300 },
        { id: "p4", derived: "new-site:2026-12-05", status: "pending", publishedAt: 400 },
      ]);
      const r = await cleanOverflowDerivedNewsItems(db, { maxRows: 3, dryRun: false });
      expect(r).toMatchObject({ total: 4, matched: 1, deleted: 1 });
      expect(listIds(db)).toEqual(["h1", "h2", "p2", "p3", "p4"]);
    } finally { bare.close(); }
  });

  it("边界：恰好等于 maxRows 不删；=maxRows+1 只删 1 条", async () => {
    const { db, bare } = await bareDb();
    try {
      seed(db, [1, 2, 3].map((p) => ({ id: `e${p}`, derived: "new-site:2026-12-05", status: "pending", publishedAt: p })));
      expect(await cleanOverflowDerivedNewsItems(db, { maxRows: 3, dryRun: false })).toMatchObject({ matched: 0, deleted: 0 });
      seed(db, [{ id: "e4", derived: "new-site:2026-12-05", status: "pending", publishedAt: 4 }]);
      expect(await cleanOverflowDerivedNewsItems(db, { maxRows: 3, dryRun: false })).toMatchObject({ matched: 1, deleted: 1 });
      expect(listIds(db)).toEqual(["e2", "e3", "e4"]);
    } finally { bare.close(); }
  });

  it("分批 200：450 条超量跨 3 批删净（deleted=matched，幂等第二遍为 0）", async () => {
    const { db, bare } = await bareDb();
    try {
      const rows = Array.from({ length: 460 }, (_, i) => ({
        id: `x${String(i).padStart(4, "0")}`,
        derived: "new-site:2026-12-05",
        status: "pending",
        publishedAt: i,
      }));
      seed(db, rows);
      const first = await cleanOverflowDerivedNewsItems(db, { maxRows: 10, dryRun: false });
      expect(first).toMatchObject({ total: 460, matched: 450, deleted: 450 });
      expect((bare.prepare("SELECT COUNT(*) AS c FROM news_items").get() as { c: number }).c).toBe(10);
      // 保留的是最新 10 条（publishedAt 450..459）
      expect(listIds(db)).toEqual(Array.from({ length: 10 }, (_, i) => `x0${450 + i}`));
      const again = await cleanOverflowDerivedNewsItems(db, { maxRows: 10, dryRun: false });
      expect(again).toMatchObject({ matched: 0, deleted: 0 });
    } finally { bare.close(); }
  });

  it("PG 分支：谓词含 status <> 'approved'，按 published_at 倒序保最新；缺连接抛错", async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    let selectCount = 0;
    const db = {
      dialect: "pg",
      pg: {
        query: async (sql: string, params?: unknown[]) => {
          calls.push({ sql, params });
          if (sql.includes("COUNT(*)")) return { rows: [{ c: 4 }] };
          if (sql.includes("SELECT id")) {
            selectCount += 1;
            // 第一批返回 1 条待删，第二批空 → 循环终止
            return { rows: selectCount === 1 ? [{ id: "old-row" }] : [] };
          }
          return { rows: [] }; // DELETE 影响行数不参与统计（按选中 ids 计）
        },
      },
    } as unknown as Db;
    const r = await cleanOverflowDerivedNewsItems(db, { maxRows: 2, dryRun: false });
    expect(r).toMatchObject({ total: 4, matched: 2, deleted: 1 });
    expect(calls[0]!.sql).toContain("status <> 'approved'");
    expect(calls[1]!.sql).toContain("ORDER BY published_at DESC, id DESC");
    expect(calls[2]!.sql).toContain("DELETE FROM news_items");
    expect(calls[2]!.sql).toContain("status <> 'approved'"); // 双保险
    await expect(cleanOverflowDerivedNewsItems({ dialect: "pg" } as Db)).rejects.toThrow("缺少 pg 连接");
    await expect(cleanOverflowDerivedNewsItems({ dialect: "sqlite" } as Db)).rejects.toThrow("缺少 sqlite 连接");
  });
});

/** W359：C 管道批次幂等写入（derived_from 批次键 + 批内 Set 去重）。 */
describe("news_items C 管道批次幂等写入", () => {
  let db: Db;
  let repo: Repository;
  beforeEach(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterEach(async () => { await db.close(); });

  const items = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `b${i}`,
      title: `新收录 ${i} 站`,
      publishedAt: 1000 + i,
      siteIds: [`site-${i}`],
    }));

  it("首次写入：按批内站点逐条插入，返回 inserted=N", async () => {
    const r = await repo.insertDerivedNewsBatch({ derivedFrom: "new-site:2026-12-05", items: items(5), now: 1 });
    expect(r).toEqual({ skipped: false, inserted: 5, existing: 0 });
    const rows = db.sqlite!.prepare("SELECT id, status, derived_from FROM news_items ORDER BY id").all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.status).toBe("approved");
      expect(row.derived_from).toBe("new-site:2026-12-05");
    }
  });

  it("同批重跑整批跳过：skipped=true、inserted=0、行数不变（AC-N10）", async () => {
    await repo.insertDerivedNewsBatch({ derivedFrom: "new-site:2026-12-05", items: items(5), now: 1 });
    const again = await repo.insertDerivedNewsBatch({ derivedFrom: "new-site:2026-12-05", items: items(5), now: 2 });
    expect(again).toEqual({ skipped: true, inserted: 0, existing: 5 });
    expect((db.sqlite!.prepare("SELECT COUNT(*) AS c FROM news_items").get() as { c: number }).c).toBe(5);
  });

  it("批内同主站点去重：同一 siteIds[0] 只插一条", async () => {
    const r = await repo.insertDerivedNewsBatch({
      derivedFrom: "new-site:2026-12-05",
      items: [
        { id: "same-1", title: "A", publishedAt: 1, siteIds: ["dup-site"] },
        { id: "same-2", title: "B", publishedAt: 2, siteIds: ["dup-site"] },
        { id: "ok-1", title: "C", publishedAt: 3, siteIds: ["unique-site"] },
      ],
      now: 1,
    });
    expect(r).toEqual({ skipped: false, inserted: 2, existing: 0 });
    const ids = (db.sqlite!.prepare("SELECT id FROM news_items ORDER BY id").all() as Array<{ id: string }>).map((x) => x.id);
    expect(ids).toEqual(["ok-1", "same-1"]); // 第一条同站保留，第二条丢弃
  });

  it("不同批次各自独立：同站点可在不同 derived_from 下各插一条", async () => {
    await repo.insertDerivedNewsBatch({ derivedFrom: "new-site:2026-12-05", items: [{ id: "d1", title: "A", publishedAt: 1, siteIds: ["s1"] }], now: 1 });
    const second = await repo.insertDerivedNewsBatch({ derivedFrom: "new-site:2026-12-06", items: [{ id: "d2", title: "B", publishedAt: 2, siteIds: ["s1"] }], now: 2 });
    expect(second).toEqual({ skipped: false, inserted: 1, existing: 0 });
    expect((db.sqlite!.prepare("SELECT COUNT(*) AS c FROM news_items").get() as { c: number }).c).toBe(2);
  });

  it("空 derivedFrom 拒绝；无主站点的条目跳过不插", async () => {
    await expect(repo.insertDerivedNewsBatch({ derivedFrom: "   ", items: items(1) })).rejects.toThrow("必须提供非空 derivedFrom");
    const r = await repo.insertDerivedNewsBatch({
      derivedFrom: "new-site:2026-12-05",
      items: [{ id: "nos", title: "无站点", publishedAt: 1, siteIds: [] }],
      now: 1,
    });
    expect(r).toEqual({ skipped: false, inserted: 0, existing: 0 });
    expect((db.sqlite!.prepare("SELECT COUNT(*) AS c FROM news_items").get() as { c: number }).c).toBe(0);
  });
});
