/**
 * 站点详情 slug 存储层守卫（2026-12-24 SEO slug 化）。
 *
 * /site/{slug} 取代 /site/{uuid} 为规范 URL；旧 UUID 永久可达（页面 301 到 slug）。
 * 锁住的规矩：
 * 1. 新建即有 slug，冲突确定性补 -2/-3（判全表，含软删行——恢复后 URL 不变）；
 * 2. 改名/改 URL 不重写 slug（URL 是已发布资产）；
 * 3. getSite 按 id、slug、url 三路可达（详情页与存在性闸共用这一条路）；
 * 4. 存量 NULL 行启动回填幂等、只补 NULL、含软删行；唯一索引部分式（NULL 可共存）；
 * 5. 回滚清 slug + 摘索引，列保留（旧代码忽略该列即可运行）。
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { migrateSiteSlugs, rollbackSiteSlugs } from "../src/migrate.ts";

let db: Db;
let repo: Repository;
let categoryId: string;

beforeEach(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
  const parent = await repo.createCategory({ title: "工具" });
  const leaf = await repo.createCategory({ title: "AI 工具", parentId: parent.id });
  categoryId = leaf.id;
});

/** 造一条「迁移前的旧行」：slug 为 NULL，绕过写入层 */
async function insertLegacySite(title: string, url: string, deleted = false): Promise<string> {
  const id = randomUUID();
  const now = Date.now();
  await repo.run(
    "INSERT INTO sites (id, url, title, category_id, status, enabled, sort, weight, featured, fts_tokens, pinyin_full, pinyin_initials, url_key, deleted_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    [id, url, title, categoryId, "active", 1, 0, 0, 0, "", "", "", "", deleted ? now : null, now, now],
  );
  return id;
}

describe("createSite 生成 slug", () => {
  it("中文名走域名品牌段，英文标题走 ASCII", async () => {
    const baidu = await repo.createSite({ title: "百度", url: "https://www.baidu.com/", categoryId });
    expect(baidu.slug).toBe("baidu");
    const fb = await repo.createSite({ title: "Facebook", url: "https://www.facebook.com/", categoryId });
    expect(fb.slug).toBe("facebook");
  });

  it("冲突确定性补 -2/-3", async () => {
    const a = await repo.createSite({ title: "ChatGPT", url: "https://chatgpt.com/", categoryId });
    const b = await repo.createSite({ title: "ChatGPT 镜像", url: "https://chatgpt-mirror.example.com/", categoryId });
    const c = await repo.createSite({ title: "ChatGPT", url: "https://chat.openai.com/", categoryId });
    // 2026-12-26 A 方案：实义中文「镜像」拼拼音后缀，不再与裸品牌同基底抢 -2；
    // 裸品牌同名冲突仍确定性补 -2
    expect([a.slug, b.slug, c.slug]).toEqual(["chatgpt", "chatgpt-jingxiang", "chatgpt-2"]);
  });

  it("显式 slug（备份恢复保 URL）空闲时原样保留，撞名补后缀不抛错", async () => {
    const a = await repo.createSite({ title: "甲站", url: "https://a.example.com/", categoryId, slug: "kept-slug" });
    expect(a.slug).toBe("kept-slug");
    const b = await repo.createSite({ title: "乙站", url: "https://b.example.com/", categoryId, slug: "kept-slug" });
    expect(b.slug).toBe("kept-slug-2");
  });

  it("批量插入同样分配 slug 且批内冲突消解", async () => {
    const { sites } = await repo.insertSitesBulk([
      { id: randomUUID(), title: "Notion", url: "https://www.notion.so/", categoryId },
      { id: randomUUID(), title: "Notion", url: "https://notion.example.com/", categoryId },
    ]);
    expect(sites.map((s) => s.slug)).toEqual(["notion", "notion-2"]);
  });
});

describe("slug 稳定性与可达性", () => {
  it("改名/改 URL 不重写 slug", async () => {
    const site = await repo.createSite({ title: "百度", url: "https://www.baidu.com/", categoryId });
    const renamed = await repo.updateSite(site.id, { title: "百度搜索", url: "https://www.baidu.com/index.html" });
    expect(renamed!.slug).toBe("baidu");
  });

  it("getSite 按 slug 与旧 UUID 都可达，slug 大小写不敏感", async () => {
    const site = await repo.createSite({ title: "百度", url: "https://www.baidu.com/", categoryId });
    expect((await repo.getSite("baidu"))!.id).toBe(site.id);
    expect((await repo.getSite("BaiDu"))!.id).toBe(site.id);
    expect((await repo.getSite(site.id))!.slug).toBe("baidu");
    expect(await repo.getSite("no-such-slug")).toBeNull();
  });

  it("软删站点的 slug 不被新站抢占（恢复后 URL 不变）", async () => {
    const site = await repo.createSite({ title: "百度", url: "https://www.baidu.com/", categoryId });
    await repo.deleteSite(site.id);
    const other = await repo.createSite({ title: "百度", url: "https://www.baidu.cn/", categoryId });
    expect(other.slug).toBe("baidu-2");
  });
});

describe("存量回填 migrateSiteSlugs", () => {
  it("NULL 行补齐（含软删）、冲突消解、幂等、已有 slug 不改写", async () => {
    const kept = await repo.createSite({ title: "Facebook", url: "https://www.facebook.com/", categoryId });
    const legacy1 = await insertLegacySite("百度", "https://www.baidu.com/");
    const legacy2 = await insertLegacySite("百度", "https://www.baidu.cn/");
    const legacyDeleted = await insertLegacySite("知乎", "https://www.zhihu.com/", true);

    expect(await migrateSiteSlugs(db)).toBe(3);
    const slugs = new Map(
      (await repo.raw("SELECT id, slug FROM sites")).map((r) => [String(r.id), String(r.slug)]),
    );
    expect(slugs.get(kept.id)).toBe("facebook");
    expect(new Set([slugs.get(legacy1), slugs.get(legacy2)])).toEqual(new Set(["baidu", "baidu-2"]));
    expect(slugs.get(legacyDeleted)).toBe("zhihu");
    // 幂等：第二次无待补行
    expect(await migrateSiteSlugs(db)).toBe(0);
  });

  it("唯一索引存在且为部分索引（多条 NULL 可共存于回填前）", async () => {
    await insertLegacySite("甲", "https://a.example.com/");
    await insertLegacySite("乙", "https://b.example.com/");
    await migrateSiteSlugs(db);
    const rows = await repo.raw(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'sites_slug_idx'",
    );
    expect(rows.length).toBe(1);
    expect(String(rows[0].sql)).toContain("WHERE slug IS NOT NULL");
  });

  it("回滚清 slug 并摘索引，之后可重新回填", async () => {
    await repo.createSite({ title: "百度", url: "https://www.baidu.com/", categoryId });
    await migrateSiteSlugs(db);
    await rollbackSiteSlugs(db);
    const rows = await repo.raw("SELECT slug FROM sites");
    expect(rows.every((r) => r.slug === null)).toBe(true);
    const idx = await repo.raw("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'sites_slug_idx'");
    expect(idx.length).toBe(0);
    expect(await migrateSiteSlugs(db)).toBe(1);
    expect((await repo.getSite("baidu"))).not.toBeNull();
  });

  it("旧库 sites 缺 title_en 列时不崩，仍按 title/url 回填 slug", async () => {
    const Database = (await import("better-sqlite3")).default;
    const raw = new Database(":memory:");
    try {
      raw.exec(
        "CREATE TABLE sites (id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, slug TEXT, created_at INTEGER NOT NULL)",
      );
      raw.prepare("INSERT INTO sites (id, url, title, slug, created_at) VALUES (?, ?, ?, NULL, ?)").run(
        "legacy-no-title-en",
        "https://www.zhihu.com/",
        "知乎",
        1000,
      );
      const written = await migrateSiteSlugs({ dialect: "sqlite", sqlite: raw });
      expect(written).toBe(1);
      const row = raw.prepare("SELECT slug FROM sites WHERE id = ?").get("legacy-no-title-en") as { slug: string | null };
      expect(row.slug).toBe("zhihu");
    } finally {
      raw.close();
    }
  });
});
