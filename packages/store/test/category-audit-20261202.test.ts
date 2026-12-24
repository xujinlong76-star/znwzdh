import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { migrateCategoryAudit20261202 } from "../src/migrations/category-audit-20261202.ts";
import { CATEGORY_AUDIT_20261202_MOVES } from "../src/migrations/category-audit-20261202-data.ts";

/**
 * 2026-12-02 分类深审迁移：URL+原分类双守卫必须幂等、且不覆盖审计后的手工改类。
 * 守卫失效的形态（无 from 检查时）：站点被手工改到第三个分类后重跑会被强行拽回，
 * 本测试的「审计后已改跳过」断言就是为钉住这个形态而写。
 */
describe("分类深审迁移 20261202", () => {
  let db: Db;
  let repo: Repository;
  const catId = new Map<string, string>();

  async function ensureLeaf(slug: string, title: string): Promise<string> {
    if (catId.has(slug)) return catId.get(slug)!;
    const existing = (await repo.raw("SELECT id FROM categories WHERE slug = ?", [slug]))[0];
    if (existing) {
      catId.set(slug, String(existing.id));
      return String(existing.id);
    }
    const now = Date.now();
    const rootId = `audit-root-${slug}`;
    const leafId = `audit-leaf-${slug}`;
    await repo.run(
      "INSERT INTO categories (id, anchor, parent_id, title, slug, sort, enabled, source, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, 0, 1, 'test', ?, ?)",
      [rootId, rootId, `审计根 ${slug}`, `audit-root-${slug}`, now, now],
    );
    await repo.run(
      "INSERT INTO categories (id, anchor, parent_id, title, slug, sort, enabled, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1, 'test', ?, ?)",
      [leafId, `${rootId}/${leafId}`, rootId, title, slug, now, now],
    );
    catId.set(slug, leafId);
    return leafId;
  }

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    // 取清单中三条真实移动做夹具：Postman、ToDesk、贝壳找房
    const picks = [
      { url: "https://www.postman.com/", from: "playgrounds", to: "api-inspection", title: "Postman" },
      { url: "https://www.todesk.com/", from: "agents-and-automation", to: "desktop-utilities", title: "ToDesk" },
      { url: "https://www.ke.com", from: "transit-and-mobility", to: "digital-and-home", title: "贝壳找房" },
    ];
    for (const p of picks) {
      const fromId = await ensureLeaf(p.from, p.from);
      await ensureLeaf(p.to, p.to);
      await repo.insertSitesBulk(
        [{ id: `audit-${p.from}`, url: p.url, title: p.title, categoryId: fromId, createdAt: 1 }],
        { hydrate: false },
      );
    }
    // SEKO 夹具（旧标题/旧简介）
    const nicheId = await ensureLeaf("niche-industry-news", "垂类资讯");
    await repo.insertSitesBulk(
      [{
        id: "nav-a3fa1798374a",
        url: "http://www.seko.com/global",
        title: "Seko",
        description: "工业传感器与测控设备厂商官网（SEKO Sensors & Control）",
        categoryId: nicheId,
        createdAt: 1,
      }],
      { hydrate: false },
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it("清单数据自洽：547 条、url 唯一、from≠to", () => {
    expect(CATEGORY_AUDIT_20261202_MOVES.length).toBe(547);
    const urls = new Set(CATEGORY_AUDIT_20261202_MOVES.map((m) => m.url));
    expect(urls.size).toBe(547);
    for (const m of CATEGORY_AUDIT_20261202_MOVES) expect(m.from).not.toBe(m.to);
  });

  it("按守卫移动三站并纠正 SEKO，重跑幂等", async () => {
    const r1 = await migrateCategoryAudit20261202(db);
    expect(r1.moved).toBe(3);
    expect(r1.sekoFixed).toBe(1);
    const postman = (await repo.raw("SELECT category_id FROM sites WHERE id = 'audit-playgrounds'"))[0];
    expect(postman.category_id).toBe(catId.get("api-inspection"));
    const seko = (await repo.raw("SELECT title, description FROM sites WHERE id = 'nav-a3fa1798374a'"))[0];
    expect(seko.title).toBe("SEKO（工业计量泵与测控仪器）");
    expect(String(seko.description)).toContain("化学计量泵");

    const r2 = await migrateCategoryAudit20261202(db);
    expect(r2.moved).toBe(0);
    expect(r2.alreadyAtTarget).toBe(3);
    expect(r2.sekoFixed).toBe(0);
  });

  it("审计后手工改到第三分类的站点不被拽回", async () => {
    const otherId = await ensureLeaf("official-docs", "官方文档");
    await repo.run("UPDATE sites SET category_id = ? WHERE id = 'audit-playgrounds'", [otherId]);
    const r = await migrateCategoryAudit20261202(db);
    expect(r.moved).toBe(0);
    expect(r.skippedChangedSinceAudit).toBe(1);
    const postman = (await repo.raw("SELECT category_id FROM sites WHERE id = 'audit-playgrounds'"))[0];
    expect(postman.category_id).toBe(otherId);
  });
});
