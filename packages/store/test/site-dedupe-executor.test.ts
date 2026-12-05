import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import {
  dedupeSitesV4,
  mergeSitePair,
  verifyDedupePairProof,
  type DedupeSiteRow,
  type DedupePair,
  type MergeContext,
} from "../src/site-dedupe.ts";

/** W331：site-dedupe 执行器与迁移入口覆盖（真实内存 DB，行为级断言）。 */
describe("site-dedupe v4 执行器", () => {
  let db: Db;
  beforeEach(async () => { db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" }); });
  afterEach(async () => { await db.close(); });

  async function seedPair() {
    const now = Date.now();
    await db.sqlite!.exec(`
      INSERT INTO sites (id,url,title,category_id,status,health_ok,http_status,redirect_to,description,created_at,updated_at,visit_count,fts_tokens,pinyin_full,pinyin_initials)
        VALUES ('keep','https://example.com/tool','Tool','cat-1','active',1,200,NULL,'long description',1000,1000,5,'tok','pin','ini'),
               ('dup','http://example.com/tool','Tool','cat-1','active',1,200,NULL,NULL,2000,2000,3,'tok2','pin2','ini2');
      INSERT INTO tags (id,name,slug,created_at) VALUES ('tag-1','工具','tool',1000);
      INSERT INTO site_tags (site_id,tag_id) VALUES ('dup','tag-1');
      INSERT INTO favorites (id,user_id,site_id,created_at,updated_at) VALUES ('f1','u1','dup',100,100);
      INSERT INTO site_id_aliases (old_site_id,canonical_site_id,old_title,old_url,merged_at) VALUES ('old-1','dup','Old','https://old.example.com',1);
    `);
  }
  const pair: DedupePair = { keepId: "keep", dupId: "dup", rule: "R1", reason: "test", scoreMode: "max", canonicalUrl: "https://example.com/tool" };
  const ctx = (): MergeContext => ({
    read: async (sql, params = []) => db.sqlite!.prepare(sql).all(...params) as Array<Record<string, unknown>>,
    write: async (sql, params = []) => { db.sqlite!.prepare(sql).run(...params); },
    tables: new Set(["favorites", "site_tags", "site_id_aliases", "events", "embeddings"]),
    siteCols: new Set(["id", "url", "title", "description", "metadata", "visit_count", "last_visited_at", "fts_tokens", "pinyin_full", "pinyin_initials", "category_id", "updated_at", "redirect_to"]),
    hasPopularity: false,
    now: 9999,
  });

  it("mergeSitePair 无损迁移：附属数据改指、别名压平、旧行归档、URL 规范", async () => {
    await seedPair();
    const reasons = await mergeSitePair(ctx(), pair);
    expect(reasons).toEqual([]);
    const keep = db.sqlite!.prepare("SELECT * FROM sites WHERE id='keep'").get() as Record<string, unknown>;
    expect(String(keep.visit_count)).toBe("8"); // 5+3 求和
    expect(String(keep.description)).toBe("long description");
    expect(db.sqlite!.prepare("SELECT * FROM sites WHERE id='dup'").get()).toBeUndefined(); // 被合并行删除
    expect((db.sqlite!.prepare("SELECT * FROM site_tags WHERE site_id='dup'").all() as unknown[]).length).toBe(0);
    expect((db.sqlite!.prepare("SELECT * FROM site_tags WHERE site_id='keep'").all() as unknown[]).length).toBe(1);
    expect((db.sqlite!.prepare("SELECT * FROM favorites WHERE site_id='dup'").all() as unknown[]).length).toBe(0);
    expect((db.sqlite!.prepare("SELECT * FROM favorites WHERE site_id='keep'").all() as unknown[]).length).toBe(1);
    const alias = db.sqlite!.prepare("SELECT * FROM site_id_aliases WHERE old_site_id='dup'").get() as Record<string, unknown>;
    expect(String(alias.canonical_site_id)).toBe("keep");
    const meta = JSON.parse(String(keep.metadata));
    expect(meta._navhubMigration.mergedSites.dup.site.title).toBe("Tool"); // 整行归档
  });

  it("mergeSitePair 写前证明失效 → 拒绝且不写", async () => {
    await seedPair();
    await db.sqlite!.exec("UPDATE sites SET url='https://changed.example.com' WHERE id='dup'");
    const reasons = await mergeSitePair(ctx(), pair);
    expect(reasons.join()).toContain("写前证明已失效");
    expect(db.sqlite!.prepare("SELECT * FROM sites WHERE id='dup'").get()).toBeDefined();
  });

  it("mergeSitePair 附属冲突 → 拒绝且不写（favorites 文件夹墓碑冲突）", async () => {
    await seedPair();
    await db.sqlite!.exec(`
      INSERT INTO favorites (id,user_id,site_id,folder_id,deleted_at,created_at,updated_at) VALUES ('f2','u1','keep','A',NULL,100,100);
      UPDATE favorites SET folder_id='B' WHERE id='f1';
    `);
    const reasons = await mergeSitePair(ctx(), pair);
    expect(reasons.join()).toContain("文件夹/墓碑状态冲突");
    expect(db.sqlite!.prepare("SELECT * FROM sites WHERE id='dup'").get()).toBeDefined();
  });

  it("mergeSitePair 保留行不存在 → 拒绝", async () => {
    await seedPair();
    await db.sqlite!.exec("UPDATE sites SET deleted_at=1 WHERE id='keep'");
    const reasons = await mergeSitePair(ctx(), pair);
    expect(reasons.join()).toContain("已不存在");
  });

  it("mergeSitePair 全附属表分支：collection 合并、画像数组重定向、提案/快照、唯一附属表、embeddings", async () => {
    await seedPair();
    const now = Date.now();
    await db.sqlite!.exec(`
      INSERT INTO collections (id,slug,title,created_at,updated_at) VALUES ('col-1','col-1','C',${now},${now});
      INSERT INTO collection_items (collection_id,site_id,sort,note) VALUES ('col-1','keep',2,'keepnote'),('col-1','dup',1,'dupnote');
      INSERT INTO favorites (id,user_id,site_id,note,created_at,updated_at) VALUES ('f3','u1','keep','keepnote',100,100);
      UPDATE favorites SET note='dupnote' WHERE id='f1';
      INSERT INTO user_profiles (user_id,visited_site_ids,favorite_site_ids,updated_at) VALUES ('u1', '["dup","keep"]', '["dup"]', ${now});
      INSERT INTO taxonomy_proposals (id,kind,target_id,suggested_value,reason,meta,created_at) VALUES ('tp-1','category_change','dup','x','r','{"siteIds":["dup","keep"]}',${now});
      INSERT INTO comparison_snapshots (id,owner_identity,site_ids,snapshot_json,created_at) VALUES ('snap-1','u1','["dup","keep"]','{}',${now});
      INSERT INTO embeddings (site_id,model,dim,vector,updated_at) VALUES ('dup','m',3, X'0000803f', ${now});
      INSERT INTO site_radar (site_id,payload,model,updated_at) VALUES ('dup','{}','m',${now});
      INSERT INTO events (kind,site_id,created_at) VALUES ('click','dup',${now});
    `);
    const ctxFull: MergeContext = {
      ...ctx(),
      tables: new Set(["favorites", "site_tags", "site_id_aliases", "events", "embeddings", "collection_items", "collections", "user_profiles", "taxonomy_proposals", "comparison_snapshots", "site_radar", "health_checks"]),
      siteCols: new Set([...ctx().siteCols, "last_visited_at", "redirect_to"]),
    };
    const reasons = await mergeSitePair(ctxFull, pair);
    expect(reasons).toEqual([]);
    const fav = db.sqlite!.prepare("SELECT note,tags FROM favorites WHERE site_id='keep'").get() as Record<string, unknown>;
    expect(String(fav.note)).toContain("dupnote"); // notes 合并
    const ci = db.sqlite!.prepare("SELECT sort,note FROM collection_items WHERE site_id='keep' AND collection_id='col-1'").get() as Record<string, unknown>;
    expect(Number(ci.sort)).toBe(1); // 取最小排序
    expect(String(ci.note)).toContain("dupnote");
    const prof = db.sqlite!.prepare("SELECT visited_site_ids,favorite_site_ids FROM user_profiles WHERE user_id='u1'").get() as Record<string, unknown>;
    expect(JSON.parse(String(prof.visited_site_ids))).toEqual(["keep"]); // 去重
    expect(JSON.parse(String(prof.favorite_site_ids))).toEqual(["keep"]);
    const prop = db.sqlite!.prepare("SELECT target_id,meta FROM taxonomy_proposals WHERE id='tp-1'").get() as Record<string, unknown>;
    expect(String(prop.target_id)).toBe("keep");
    expect(JSON.parse(String(prop.meta)).siteIds).toEqual(["keep"]);
    const snap = db.sqlite!.prepare("SELECT site_ids FROM comparison_snapshots WHERE id='snap-1'").get() as Record<string, unknown>;
    expect(JSON.parse(String(snap.site_ids))).toEqual(["keep"]);
    expect((db.sqlite!.prepare("SELECT * FROM embeddings WHERE site_id='dup'").all() as unknown[]).length).toBe(0);
    expect((db.sqlite!.prepare("SELECT * FROM embeddings WHERE site_id='keep'").all() as unknown[]).length).toBe(1); // 改指
    expect((db.sqlite!.prepare("SELECT * FROM events WHERE site_id='dup'").all() as unknown[]).length).toBe(0);
    expect((db.sqlite!.prepare("SELECT * FROM events WHERE site_id='keep'").all() as unknown[]).length).toBe(1);
  });

  it("mergeSitePair URL 变更：规范 URL 落到幸存行并清健康结论", async () => {
    await seedPair();
    const changed: DedupePair = { ...pair, canonicalUrl: "https://example.com/new-path" };
    await db.sqlite!.exec("UPDATE sites SET last_checked_at=100, redirect_to='x' WHERE id='keep'");
    const ctxUrl: MergeContext = { ...ctx(), siteCols: new Set([...ctx().siteCols, "last_checked_at", "redirect_to"]) };
    const reasons = await mergeSitePair(ctxUrl, changed);
    expect(reasons).toEqual([]);
    const keep = db.sqlite!.prepare("SELECT url,redirect_to,last_checked_at FROM sites WHERE id='keep'").get() as Record<string, unknown>;
    expect(String(keep.url)).toBe("https://example.com/new-path");
    expect(keep.redirect_to).toBeNull();
    expect(keep.last_checked_at).toBeNull();
  });

  it("R102：含 % 的 dupId 不超范围命中无关画像行（LIKE 转义 + ESCAPE '!'）", async () => {
    // dup 站点 id 本身含 LIKE 通配符 %；u2 的画像值含 dupXid（未转义时
    // %dup%id% 会命中），且不是合法 JSON 数组——旧代码下预筛会多出一条
    // “不是合法字符串数组”理由而拒绝合并，执行路径还会把 u2 的 updated_at
    // 顶掉并重写内容。
    await db.sqlite!.exec(`
      INSERT INTO sites (id,url,title,category_id,status,health_ok,http_status,redirect_to,description,created_at,updated_at,visit_count,fts_tokens,pinyin_full,pinyin_initials)
        VALUES ('keep','https://example.com/tool','Tool','cat-1','active',1,200,NULL,'long description',1000,1000,5,'tok','pin','ini'),
               ('dup%id','http://example.com/tool','Tool','cat-1','active',1,200,NULL,NULL,2000,2000,3,'tok2','pin2','ini2');
      INSERT INTO user_profiles (user_id,visited_site_ids,favorite_site_ids,updated_at) VALUES
        ('u1', '["dup%id"]', '[]', 1000),
        ('u2', 'dupXid-broken', '[]', 1000);
    `);
    const pairPct: DedupePair = { keepId: "keep", dupId: "dup%id", rule: "R1", reason: "test", scoreMode: "max", canonicalUrl: "https://example.com/tool" };
    const ctxPct: MergeContext = {
      ...ctx(),
      tables: new Set([...ctx().tables, "user_profiles", "taxonomy_proposals", "comparison_snapshots"]),
    };
    const reasons = await mergeSitePair(ctxPct, pairPct);
    expect(reasons).toEqual([]);
    const u1 = db.sqlite!.prepare("SELECT visited_site_ids,updated_at FROM user_profiles WHERE user_id='u1'").get() as Record<string, unknown>;
    expect(JSON.parse(String(u1.visited_site_ids))).toEqual(["keep"]); // 真命中行正常改指
    const u2 = db.sqlite!.prepare("SELECT visited_site_ids,updated_at FROM user_profiles WHERE user_id='u2'").get() as Record<string, unknown>;
    expect(String(u2.visited_site_ids)).toBe("dupXid-broken"); // 无关行内容不动
    expect(Number(u2.updated_at)).toBe(1000); // 无关行 updated_at 不被顶掉
  });

  it("R102：含 _ 的 dupId 不超范围命中无关画像行", async () => {
    // 未转义时 %du_id% 会把 visited 含 "dupid" 的无关行也命中（_ 匹配任意单字符）
    await db.sqlite!.exec(`
      INSERT INTO sites (id,url,title,category_id,status,health_ok,http_status,redirect_to,description,created_at,updated_at,visit_count,fts_tokens,pinyin_full,pinyin_initials)
        VALUES ('keep','https://example.com/tool','Tool','cat-1','active',1,200,NULL,'long description',1000,1000,5,'tok','pin','ini'),
               ('du_id','http://example.com/tool','Tool','cat-1','active',1,200,NULL,NULL,2000,2000,3,'tok2','pin2','ini2');
      INSERT INTO user_profiles (user_id,visited_site_ids,favorite_site_ids,updated_at) VALUES
        ('u1', '["du_id"]', '[]', 1000),
        ('u2', '["dupid"]', '[]', 1000);
    `);
    const pairUnd: DedupePair = { keepId: "keep", dupId: "du_id", rule: "R1", reason: "test", scoreMode: "max", canonicalUrl: "https://example.com/tool" };
    const ctxUnd: MergeContext = {
      ...ctx(),
      tables: new Set([...ctx().tables, "user_profiles", "taxonomy_proposals", "comparison_snapshots"]),
    };
    const reasons = await mergeSitePair(ctxUnd, pairUnd);
    expect(reasons).toEqual([]);
    const u1 = db.sqlite!.prepare("SELECT visited_site_ids FROM user_profiles WHERE user_id='u1'").get() as Record<string, unknown>;
    expect(JSON.parse(String(u1.visited_site_ids))).toEqual(["keep"]);
    const u2 = db.sqlite!.prepare("SELECT visited_site_ids,updated_at FROM user_profiles WHERE user_id='u2'").get() as Record<string, unknown>;
    expect(JSON.parse(String(u2.visited_site_ids))).toEqual(["dupid"]); // 无关行不动
    expect(Number(u2.updated_at)).toBe(1000);
  });

  it("dedupeSitesV4 dryRun 不落库、返回规划数；实跑合并并建 url_key", async () => {
    await seedPair();
    const preview = await dedupeSitesV4(db, { dryRun: true });
    expect(preview.dryRun).toBe(true);
    expect(preview.planned).toBeGreaterThanOrEqual(1);
    expect(preview.merged).toBe(0);
    expect(db.sqlite!.prepare("SELECT * FROM sites WHERE id='dup'").get()).toBeDefined();
    const applied = await dedupeSitesV4(db, { dryRun: false });
    expect(applied.merged).toBeGreaterThanOrEqual(1);
    expect(db.sqlite!.prepare("SELECT * FROM sites WHERE id='dup'").get()).toBeUndefined();
    expect(db.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='sites_url_key_uniq'").get()).toBeDefined();
    expect(applied.remainingCollisions).toBe(0);
  });
});
