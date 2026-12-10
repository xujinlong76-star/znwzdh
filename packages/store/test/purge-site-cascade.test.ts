import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

/**
 * purgeSite 级联清理补漏（2026-12-02 悬空引用清理复核）：
 * category_remaps（分类迁移回滚台账）等未覆盖列在硬删后残留成悬空引用。
 * 本测试逐表构造关联行，purge 后断言零残留（指针型引用只断链不删行）。
 * R7：去掉 sites.ts 的新增清理段后本测试必红（残留行计数为 1）。
 */
describe("purgeSite 级联清理补漏（category_remaps 等未覆盖列）", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("硬删站点清掉台账/价格/追剧/别名/上报行，指针型引用只断链", async () => {
    const cat = await repo.createCategory({ title: "临时测试" });
    const site = await repo.createSite({
      url: "https://purge-cascade.example.com",
      title: "Purge Cascade",
      categoryId: cat.id,
    });
    const keep = await repo.createSite({
      url: "https://keep-cascade.example.com",
      title: "Keep Cascade",
      categoryId: cat.id,
    });

    const db2 = db.sqlite!;
    const now = Date.now();

    // category_remaps 台账行（被删站 + 对照站各一）
    db2
      .prepare(
        "INSERT INTO category_remaps (id, batch_id, site_id, field, old_id, old_title, old_parent_title, new_leaf_id, strategy, old_deleted_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run("remap-1", "taxonomy-p3-test", site.id, "category", "old-cat", "旧类", null, cat.id, "legacy", null, now);
    db2
      .prepare(
        "INSERT INTO category_remaps (id, batch_id, site_id, field, old_id, old_title, old_parent_title, new_leaf_id, strategy, old_deleted_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run("remap-2", "taxonomy-p3-test", keep.id, "category", "old-cat", "旧类", null, cat.id, "legacy", null, now);

    // site_prices 价格行
    db2
      .prepare(
        "INSERT INTO site_prices (id, owner_identity, site_id, amount_minor, currency, period, free_tier_limit, source_type, source_url, verified_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run("price-1", "user-1", site.id, 999, "USD", "month", null, "official", null, now, now, now);

    // favorite_ask_embeddings 收藏向量行（P1-1 线A 1b 新表）：被删站两名
    // 用户各一行（purge 须按 site_id 跨用户清净），对照站一行不受影响
    const insertAskEmbedding = db2.prepare(
      "INSERT INTO favorite_ask_embeddings (user_id, site_id, model, dim, vector, text_hash, updated_at) VALUES (?,?,?,?,?,?,?)",
    );
    insertAskEmbedding.run("user-1", site.id, "test-model", 2, Buffer.from([0, 0, 0, 0]), "hash-1", now);
    insertAskEmbedding.run("user-2", site.id, "test-model", 2, Buffer.from([0, 0, 0, 0]), "hash-2", now);
    insertAskEmbedding.run("user-1", keep.id, "test-model", 2, Buffer.from([0, 0, 0, 0]), "hash-3", now);

    // watch_entries 追剧行（platform_site_id 指向被删站）
    db2
      .prepare(
        "INSERT INTO watch_entries (id, user_id, drama_key, title, platform_site_id, platform_title, play_url, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run("watch-1", "user-1", `${site.id}::测试剧`, "测试剧", site.id, "Purge Cascade", "https://purge-cascade.example.com/play/1", now, now);

    // site_id_aliases 双向：canonical 指向被删站、old 即被删站
    db2
      .prepare("INSERT INTO site_id_aliases (old_site_id, canonical_site_id, old_title, old_url, reason, merged_at) VALUES (?,?,?,?,?,?)")
      .run("old-merged-id", site.id, "旧站", "https://old.example.com", "dedupe", now);
    db2
      .prepare("INSERT INTO site_id_aliases (old_site_id, canonical_site_id, old_title, old_url, reason, merged_at) VALUES (?,?,?,?,?,?)")
      .run(site.id, keep.id, "Purge Cascade", "https://purge-cascade.example.com", "dedupe", now);

    // FK 级联三表（显式删保证双库一致）
    db2
      .prepare("INSERT INTO site_reports (id, site_id, kinds, detail, contact, source, created_at) VALUES (?,?,?,?,?,?,?)")
      .run("report-1", site.id, '["dead"]', "打不开", null, "web", now);
    db2.prepare("INSERT INTO submission_owners (site_id, identity, created_at) VALUES (?,?,?)").run(site.id, "user-1", now);
    db2
      .prepare("INSERT INTO submission_reviews (site_id, review_status, reason, reviewer_note, reviewed_at, created_at) VALUES (?,?,?,?,?,?)")
      .run(site.id, "approved", "已收录", null, now, now);

    // 指针型：发现候选（approved → site_id 指向被删站）
    db2
      .prepare(
        "INSERT INTO site_discovery_candidates (id, url, canonical_url, title, source, status, site_id, discovered_at, last_seen_at, reviewed_at, reviewed_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run("cand-1", "https://purge-cascade.example.com", "https://purge-cascade.example.com", "Purge Cascade", "crawl", "approved", site.id, now, now, now, "admin", now);

    // 指针型：寻站心愿已通知被删站
    db2
      .prepare("INSERT INTO wanted_searches (id, identity, query, status, notified_site_id, notified_at, created_at) VALUES (?,?,?,?,?,?,?)")
      .run("want-1", "user-1", "purge cascade", "notified", site.id, now, now);

    const countOf = (table: string, col = "site_id"): number =>
      Number((db2.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${col} = ?`).get(site.id) as { c: number }).c);

    expect(countOf("category_remaps")).toBe(1);
    expect(countOf("favorite_ask_embeddings")).toBe(2);
    expect(countOf("site_prices")).toBe(1);
    expect(countOf("watch_entries", "platform_site_id")).toBe(1);
    expect(countOf("site_reports")).toBe(1);
    expect(countOf("submission_owners")).toBe(1);
    expect(countOf("submission_reviews")).toBe(1);

    await repo.purgeSite(site.id);

    // 物理清理：任何一张漏删都会让对应断言变成 1
    expect(countOf("category_remaps")).toBe(0);
    expect(countOf("favorite_ask_embeddings")).toBe(0);
    expect(countOf("site_prices")).toBe(0);
    expect(countOf("watch_entries", "platform_site_id")).toBe(0);
    expect(countOf("site_reports")).toBe(0);
    expect(countOf("submission_owners")).toBe(0);
    expect(countOf("submission_reviews")).toBe(0);
    expect(countOf("site_id_aliases", "canonical_site_id")).toBe(0);
    expect(countOf("site_id_aliases", "old_site_id")).toBe(0);
    expect(await repo.getSite(site.id)).toBeNull();

    // 对照站台账行不受影响
    const keepRemaps = Number(
      (db2.prepare("SELECT COUNT(*) AS c FROM category_remaps WHERE site_id = ?").get(keep.id) as { c: number }).c,
    );
    expect(keepRemaps).toBe(1);

    // 对照站的收藏向量行不受影响（purge 只按被删 site_id 清）
    const keepAskEmbeddings = Number(
      (db2.prepare("SELECT COUNT(*) AS c FROM favorite_ask_embeddings WHERE site_id = ?").get(keep.id) as { c: number }).c,
    );
    expect(keepAskEmbeddings).toBe(1);

    // 指针型只断链：候选行保留、site_id 置空、审核状态不回滚
    const cand = db2.prepare("SELECT status, site_id FROM site_discovery_candidates WHERE id = ?").get("cand-1") as {
      status: string;
      site_id: string | null;
    };
    expect(cand.site_id).toBeNull();
    expect(cand.status).toBe("approved");

    // 寻站心愿重新打开，等待下一次匹配
    const want = db2.prepare("SELECT status, notified_site_id, notified_at FROM wanted_searches WHERE id = ?").get("want-1") as {
      status: string;
      notified_site_id: string | null;
      notified_at: number | null;
    };
    expect(want.status).toBe("open");
    expect(want.notified_site_id).toBeNull();
    expect(want.notified_at).toBeNull();
  });
});
