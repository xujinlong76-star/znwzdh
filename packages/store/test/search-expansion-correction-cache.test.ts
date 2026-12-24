/**
 * P1-1 线B：同义词分词级扩展（1c）+ 纠错词典整包缓存（1d）。
 *
 * 守卫先证伪（旧实现必红）：
 * 1. 多词查询中单个词命中别名 → 旧整句精确匹配零扩展；
 * 2. 第 5001+ 站的拼写错误 → 旧 LIMIT 5000 截断永远纠不到；
 * 3. 词典预热后零结果搜索 → 旧实现每次都扫 sites 建词典（扫描计数 > 0）；
 * 4. 写后并发零结果搜索 → 旧实现无单飞（每请求各扫一遍）。
 *
 * 验收真实路径：多词查询经别名扩展召回目标站；6,677 站量级全量纠错覆盖
 * （尾部站点可纠）；站点改名后旧名失效、新名可纠（写失效）；扩展词 ≤8。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

describe("1c 同义词分词级扩展", () => {
  let db: Db;
  let repo: Repository;
  let engine: SearchEngine;
  let proxySiteId: string;
  let proxyTagId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    const cat = await repo.createCategory({ title: "扩展测试" });
    // 标题/描述都不含「代理」：只能靠标签别名扩展召回
    const site = await repo.createSite({
      url: "https://kuailian.example.com/",
      title: "快连加速器",
      description: "网络加速服务",
      categoryId: cat.id,
      tags: ["代理工具"],
    });
    proxySiteId = site.id;
    const tag = await repo.resolveTag("代理工具");
    proxyTagId = tag!.id;
    await repo.addTagAlias(proxyTagId, "代理");
    engine = new SearchEngine({ db, repo, fts: null, vectors: null, embed: null });
  });

  afterAll(async () => {
    await db.close();
  });

  it("多词查询命中别名扩展：'代理 工具 推荐' 扩展出代理工具并召回目标站", async () => {
    const res = await engine.search({ q: "代理 工具 推荐", limit: 10, disablePersonal: true });
    expect(res.queryExpansion).toBeDefined();
    expect(res.queryExpansion).toContain("代理工具");
    expect(res.hits.map((h) => h.siteId)).toContain(proxySiteId);
  });

  it("中文无空格查询走最长子串匹配：'好用的代理工具推荐' 扩展并召回", async () => {
    const res = await engine.search({ q: "好用的代理工具推荐", limit: 10, disablePersonal: true });
    expect(res.queryExpansion).toBeDefined();
    expect(res.queryExpansion).toContain("代理工具");
    expect(res.hits.map((h) => h.siteId)).toContain(proxySiteId);
  });

  it("整句命中行为不变（回归）：搜 '代理' 扩展出代理工具", async () => {
    const res = await engine.search({ q: "代理", limit: 10, disablePersonal: true });
    expect(res.queryExpansion).toContain("代理工具");
    expect(res.hits.map((h) => h.siteId)).toContain(proxySiteId);
  });

  it("扩展词上限 8（含原词）：多别名查询不爆炸", async () => {
    const cat = await repo.createCategory({ title: "上限测试" });
    const aliases = ["词一", "词二", "词三", "词四", "词五", "词六", "词七", "词八", "词九", "词十"];
    for (const [i, alias] of aliases.entries()) {
      await repo.createSite({
        url: `https://cap${i}.example.com/`,
        title: `上限站${i}`,
        categoryId: cat.id,
        tags: [`标签${i}`],
      });
      const t = await repo.resolveTag(`标签${i}`);
      await repo.addTagAlias(t!.id, alias);
    }
    const res = await engine.search({ q: aliases.join(" "), limit: 10, disablePersonal: true });
    expect(res.queryExpansion).toBeDefined();
    expect(res.queryExpansion!.length).toBeGreaterThan(1);
    expect(res.queryExpansion!.length).toBeLessThanOrEqual(8);
  });

  it("别名写后失效：新增别名 '加速' 后多词查询即时可扩展", async () => {
    await repo.addTagAlias(proxyTagId, "加速");
    const res = await engine.search({ q: "加速 工具 推荐", limit: 10, disablePersonal: true });
    expect(res.queryExpansion).toContain("代理工具");
    expect(res.hits.map((h) => h.siteId)).toContain(proxySiteId);
  });
});

describe("1d 纠错词典整包缓存", () => {
  let db: Db;
  let repo: Repository;
  let engine: SearchEngine;
  let targetId: string;
  const TOTAL = 5101;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    const cat = await repo.createCategory({ title: "纠错缓存测试" });
    // 直写 SQL 批量灌站（绕过 createSite 的索引开销）；目标站最后插入，
    // 旧实现 LIMIT 5000 无 ORDER BY 按 rowid 截断时必然被截掉。
    const now = Date.now();
    const insert = db.sqlite!.prepare(
      `INSERT INTO sites (id, url, url_key, title, description, category_id, status, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)`,
    );
    const tx = db.sqlite!.transaction((rows: Array<[string, string, string]>) => {
      for (const [id, url, title] of rows) insert.run(id, url, url, title, "填充", cat.id, now, now);
    });
    const fillers: Array<[string, string, string]> = Array.from({ length: TOTAL - 1 }, (_, i) => [
      `filler-${i}`,
      `https://filler${i}.example.com/`,
      `填充站点${i}`,
    ]);
    tx(fillers);
    targetId = "tail-target";
    insert.run(targetId, "https://tailmark.example.com/", "https://tailmark.example.com/", "Tailmark 导航", "尾部目标站", cat.id, now, now);
    engine = new SearchEngine({ db, repo, fts: null, vectors: null, embed: null });
  });

  afterAll(async () => {
    await db.close();
  });

  it("全量覆盖：第 5101 站的拼写错误可纠正（旧 LIMIT 5000 必失败）", async () => {
    const res = await engine.search({ q: "tailmrk", limit: 10, disablePersonal: true });
    expect(res.correction?.corrected).toContain("Tailmark");
    expect(res.hits.map((h) => h.siteId)).toContain(targetId);
    const stats = engine.getCorrectionDictionaryStats?.();
    expect(stats?.sites).toBe(TOTAL);
  });

  it("预热后零结果搜索不再扫表建词典（构建查询计数 = 0）", async () => {
    let buildPrepares = 0;
    const sqlite = db.sqlite!;
    const original = sqlite.prepare.bind(sqlite);
    sqlite.prepare = ((sql: string, ...rest: unknown[]) => {
      if (/SELECT id, title, url, pinyin_full/i.test(sql) || /SELECT title FROM sites/i.test(sql)) buildPrepares += 1;
      return (original as (...args: unknown[]) => unknown)(sql, ...rest);
    }) as typeof sqlite.prepare;
    try {
      await engine.search({ q: "zzzzqq", limit: 5, disablePersonal: true });
      expect(buildPrepares).toBe(0);
    } finally {
      sqlite.prepare = original;
    }
  });

  it("写后失效 + 单飞：改名后并发零结果搜索只重建一次，新名可纠", async () => {
    const before = engine.getCorrectionDictionaryStats?.()?.builds ?? 0;
    // 标题与 url 一起换：host 派生键（tailmark）也随之消失，旧名才算真失效
    await repo.updateSite(targetId, { title: "Newmark 导航", url: "https://newmark.example.com/" });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => engine.search({ q: "newmrk", limit: 10, disablePersonal: true })),
    );
    for (const res of results) {
      expect(res.correction?.corrected).toContain("Newmark");
      expect(res.hits.map((h) => h.siteId)).toContain(targetId);
    }
    const after = engine.getCorrectionDictionaryStats?.()?.builds ?? 0;
    expect(after - before).toBe(1);
  });

  it("改名后旧名纠错失效：tailmrk 不再纠到目标站", async () => {
    const res = await engine.search({ q: "tailmrk", limit: 10, disablePersonal: true });
    expect(res.hits.map((h) => h.siteId)).not.toContain(targetId);
    expect(res.correction?.corrected ?? "").not.toContain("Tailmark");
  });
});
