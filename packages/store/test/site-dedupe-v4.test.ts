import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { dedupeSitesV4 } from "../src/site-dedupe.ts";

/**
 * 站点去重 v4 迁移（2026-12-02）：存量变体重复合并 + 附属完整性 + url_key 底座。
 * 存量数据用 raw SQL 插入（模拟守卫上线前入库的重复行，url_key 为空）。
 * 用例取自实况盘点真实组：cloudflare www 变体、Cline 仓库页/产品站、
 * Todoist 跨分类、重定向指向另一条目。
 */
describe("站点去重 v4 迁移", () => {
  let db: Db;
  let repo: Repository;

  const insertSite = async (row: {
    id: string;
    url: string;
    title: string;
    categoryId: string;
    description?: string;
    redirectTo?: string;
    createdAt?: number;
  }) => {
    await repo.run(
      "INSERT INTO sites (id, url, title, description, category_id, redirect_to, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      [row.id, row.url, row.title, row.description ?? null, row.categoryId, row.redirectTo ?? null, row.createdAt ?? 1000, 1000],
    );
  };

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    // 分类覆盖目标（Todoist -> 任务管理与待办）
    await repo.run(
      "INSERT INTO categories (id, anchor, title, created_at, updated_at) VALUES (?,?,?,?,?)",
      ["reg-tasks-and-todo", "tasks", "任务管理与待办", 1, 1],
    );
    const cat = (await repo.createCategory({ title: "迁移测试类目" })).id;
    const cat2 = (await repo.createCategory({ title: "迁移测试类目二" })).id;

    // R1：www 变体（真实组）
    await insertSite({ id: "cf-bare", url: "https://cloudflare.com/", title: "Cloudflare", categoryId: cat, description: "全球网络", createdAt: 100 });
    await insertSite({ id: "cf-www", url: "https://www.cloudflare.com/", title: "Cloudflare", categoryId: cat, createdAt: 200 });
    // 合法同域多站：子域文档站不得合并
    await insertSite({ id: "cf-docs", url: "https://docs.cloudflare.com/", title: "Cloudflare Docs", categoryId: cat, createdAt: 300 });
    // R2：同主机同标题语言路径变体
    await insertSite({ id: "py-root", url: "https://docs.python.org/3/", title: "Python 文档", categoryId: cat, createdAt: 110 });
    await insertSite({ id: "py-zh", url: "https://docs.python.org/zh-cn/3/", title: "Python 文档", categoryId: cat, createdAt: 120 });
    // MANUAL：GitHub 仓库页 -> 产品站（真实组）
    await insertSite({ id: "cline-repo", url: "https://github.com/cline/cline", title: "Cline", categoryId: cat, createdAt: 130 });
    await insertSite({ id: "cline-site", url: "https://cline.bot/", title: "Cline", categoryId: cat, createdAt: 140 });
    // 跨分类重复 + 分类覆盖（Todoist 真实组）
    await insertSite({ id: "todo-a", url: "https://todoist.com/", title: "Todoist", categoryId: cat, description: "任务管理", createdAt: 150 });
    await insertSite({ id: "todo-b", url: "https://www.todoist.com/", title: "Todoist", categoryId: cat2, createdAt: 160 });
    // R3：redirect_to 指向另一条目
    await insertSite({ id: "old-home", url: "https://old-home.example/", title: "示例主页", categoryId: cat, redirectTo: "https://new-home.example/", createdAt: 170 });
    await insertSite({ id: "new-home", url: "https://new-home.example/", title: "示例主页", categoryId: cat, createdAt: 180 });
    // 合法：同名不同域不得合并
    await insertSite({ id: "doc-a", url: "https://a.example/docs", title: "文档", categoryId: cat, createdAt: 190 });
    await insertSite({ id: "doc-b", url: "https://b.example/docs", title: "文档", categoryId: cat, createdAt: 195 });
    // MANUAL 跨域对（探探真实组）：规范 URL 必须落在保留行一侧的裸域落地形，
    // 绝不能选到被吸收的仿冒域名 thetantanapp.com（演练实测回归）
    await insertSite({ id: "tantan-keep", url: "https://www.tantanapp.com/", title: "探探", categoryId: cat, redirectTo: "https://tantanapp.com/", createdAt: 196 });
    await insertSite({ id: "tantan-dup", url: "https://thetantanapp.com/", title: "探探", categoryId: cat, createdAt: 197 });
    // embeddings 双侧都有向量且内容不同：派生数据不构成合并障碍（演练实测 17 对误跳过回归）
    await repo.run("INSERT INTO embeddings (site_id, model, dim, vector, updated_at) VALUES (?,?,?,?,?)", ["cf-bare", "m", 2, Buffer.from([1, 2]), 1]);
    await repo.run("INSERT INTO embeddings (site_id, model, dim, vector, updated_at) VALUES (?,?,?,?,?)", ["cf-www", "m", 2, Buffer.from([3, 4]), 1]);

    // 附属数据：cf-www 的收藏/事件/集合/画像/快照引用
    await repo.run("INSERT INTO favorites (id, user_id, site_id, note, tags, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", [
      "fav-keep", "user-1", "cf-bare", "保留备注", JSON.stringify(["cdn"]), 100, 100,
    ]);
    await repo.run("INSERT INTO favorites (id, user_id, site_id, note, tags, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", [
      "fav-dup", "user-1", "cf-www", "重复备注", JSON.stringify(["dns"]), 90, 110,
    ]);
    await repo.run("INSERT INTO events (kind, site_id, created_at) VALUES (?,?,?)", ["click", "cf-www", 100]);
    await repo.run("INSERT INTO collections (id, slug, title, created_at, updated_at) VALUES (?,?,?,?,?)", ["col-1", "col-1", "合集", 1, 1]);
    await repo.run("INSERT INTO collection_items (collection_id, site_id, sort, note) VALUES (?,?,?,?)", ["col-1", "cf-bare", 5, "甲"]);
    await repo.run("INSERT INTO collection_items (collection_id, site_id, sort, note) VALUES (?,?,?,?)", ["col-1", "cf-www", 3, "乙"]);
    await repo.run("INSERT INTO user_profiles (user_id, visited_site_ids, favorite_site_ids, updated_at) VALUES (?,?,?,?)", [
      "user-1", JSON.stringify(["cf-www", "cf-bare"]), JSON.stringify(["cf-www"]), 1,
    ]);
    await repo.run("INSERT INTO comparison_snapshots (id, owner_identity, site_ids, snapshot_json, created_at) VALUES (?,?,?,?,?)", [
      "snap-1", "user-1", JSON.stringify(["cf-www", "cf-docs"]), "{}", 1,
    ]);
    // category_remaps 是实况库独有表（driver DDL 未登记）：手工建表覆盖该迁移路径
    await repo.run("CREATE TABLE category_remaps (site_id TEXT NOT NULL, from_category_id TEXT, to_category_id TEXT)");
    await repo.run("INSERT INTO category_remaps (site_id, from_category_id, to_category_id) VALUES (?,?,?)", ["cf-www", cat, cat2]);
  });

  afterAll(async () => {
    await db.close();
  });

  it("dry-run 只规划不写库", async () => {
    const preview = await dedupeSitesV4(db);
    expect(preview.dryRun).toBe(true);
    expect(preview.planned).toBe(6);
    expect(preview.merged).toBe(0);
    expect(await repo.raw("SELECT id FROM sites WHERE id = 'cf-www'")).toHaveLength(1);
  });

  it("真合并：重复归零、别名落盘、附属引用完整迁移", async () => {
    const result = await dedupeSitesV4(db, { dryRun: false });
    expect(result.merged).toBe(6);
    expect(result.conflicts).toEqual([]);
    expect(result.indexCreated).toBe(true);
    expect(result.remainingCollisions).toBe(0);

    const remaining = (await repo.raw("SELECT id FROM sites ORDER BY id")).map((r) => String(r.id));
    expect(remaining).toEqual(["cf-bare", "cf-docs", "cline-site", "doc-a", "doc-b", "new-home", "py-root", "tantan-keep", "todo-a"]);

    // 别名：被合并 id 全部指向幸存者
    const aliases = await repo.raw("SELECT old_site_id, canonical_site_id FROM site_id_aliases ORDER BY old_site_id");
    expect(aliases.map((a) => `${a.old_site_id}->${a.canonical_site_id}`)).toEqual([
      "cf-www->cf-bare",
      "cline-repo->cline-site",
      "old-home->new-home",
      "py-zh->py-root",
      "tantan-dup->tantan-keep",
      "todo-b->todo-a",
    ]);

    // MANUAL 跨域对规范 URL 落在保留行裸域落地形，不选仿冒域名
    const tantan = (await repo.raw("SELECT url FROM sites WHERE id = 'tantan-keep'"))[0];
    expect(tantan?.url).toBe("https://tantanapp.com/");
    // embeddings：保留行向量保留、被合并行向量删除
    const embs = await repo.raw("SELECT site_id, vector FROM embeddings ORDER BY site_id");
    expect(embs).toHaveLength(1);
    expect(embs[0]?.site_id).toBe("cf-bare");
    expect(Buffer.from(embs[0]?.vector as any)).toEqual(Buffer.from([1, 2]));

    // Todoist 分类覆盖到任务管理与待办
    const todo = (await repo.raw("SELECT category_id FROM sites WHERE id = 'todo-a'"))[0];
    expect(todo?.category_id).toBe("reg-tasks-and-todo");
    // Python 保留中文版 URL（规范 URL 覆盖幸存行）
    const py = (await repo.raw("SELECT url FROM sites WHERE id = 'py-root'"))[0];
    expect(py?.url).toBe("https://docs.python.org/zh-cn/3/");

    // favorites 同用户合并：notes/tags 并集、时间取并
    const favs = await repo.raw("SELECT * FROM favorites WHERE user_id = 'user-1'");
    expect(favs).toHaveLength(1);
    expect(favs[0]?.site_id).toBe("cf-bare");
    expect(String(favs[0]?.note)).toContain("保留备注");
    expect(String(favs[0]?.note)).toContain("重复备注");
    expect(JSON.parse(String(favs[0]?.tags)).sort()).toEqual(["cdn", "dns"]);
    expect(favs[0]?.created_at).toBe(90);
    expect(favs[0]?.updated_at).toBe(110);

    // events / collection_items / 画像 / 快照 / category_remaps 全部改指
    expect((await repo.raw("SELECT site_id FROM events"))[0]?.site_id).toBe("cf-bare");
    const items = await repo.raw("SELECT * FROM collection_items WHERE collection_id = 'col-1'");
    expect(items).toHaveLength(1);
    expect(items[0]?.site_id).toBe("cf-bare");
    expect(items[0]?.sort).toBe(3);
    expect(String(items[0]?.note)).toContain("甲");
    expect(String(items[0]?.note)).toContain("乙");
    const profile = (await repo.raw("SELECT * FROM user_profiles WHERE user_id = 'user-1'"))[0];
    expect(JSON.parse(String(profile?.visited_site_ids))).toEqual(["cf-bare"]);
    expect(JSON.parse(String(profile?.favorite_site_ids))).toEqual(["cf-bare"]);
    const snap = (await repo.raw("SELECT site_ids FROM comparison_snapshots WHERE id = 'snap-1'"))[0];
    expect(JSON.parse(String(snap?.site_ids))).toEqual(["cf-bare", "cf-docs"]);
    expect((await repo.raw("SELECT site_id FROM category_remaps"))[0]?.site_id).toBe("cf-bare");

    // 悬空引用为零（逐表左连核对）
    for (const table of ["favorites", "events", "collection_items", "site_tags", "category_remaps"]) {
      const dangling = await repo.raw(
        `SELECT COUNT(*) AS n FROM ${table} t LEFT JOIN sites s ON s.id = t.site_id WHERE t.site_id IS NOT NULL AND s.id IS NULL`,
      );
      expect(Number(dangling[0]?.n), `${table} 悬空引用`).toBe(0);
    }

    // url_key 回填 + 唯一索引建成
    expect((await repo.raw("SELECT url_key FROM sites WHERE id = 'cf-bare'"))[0]?.url_key).toBe("cloudflare.com");
    const idx = await repo.raw("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'sites_url_key_uniq'");
    expect(idx).toHaveLength(1);

    // 被合并行整行归档进幸存者 metadata
    const keep = (await repo.raw("SELECT metadata FROM sites WHERE id = 'cf-bare'"))[0];
    const meta = JSON.parse(String(keep?.metadata));
    expect(meta._navhubMigration.mergedSites["cf-www"].site.url).toBe("https://www.cloudflare.com/");
  });

  it("幂等：第二次运行零合并", async () => {
    const again = await dedupeSitesV4(db, { dryRun: false });
    expect(again.merged).toBe(0);
    expect(again.planned).toBe(0);
  });
});
