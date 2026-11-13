import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

describe("Taxonomy Phase 2: 受控分面属性 (site_facets) 与正交检索", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null, repo });
  });

  afterAll(async () => {
    await db.close();
  });

  it("支持在创建与更新站点时维护分面属性 (pricing, platform, form, scene)", async () => {
    const cat = await repo.createCategory({ title: "AI 与开发" });

    // 1. 创建站点时直接注入 facets
    const s1 = await repo.createSite({
      url: "https://cursor.com",
      title: "Cursor",
      description: "AI 代码编辑器",
      categoryId: cat.id,
      facets: {
        pricing: ["freemium"],
        platform: ["macos", "windows", "linux"],
        form: ["desktop"],
        scene: ["dev", "ai"],
      },
    });

    expect(s1.facets).toBeDefined();
    expect(s1.facets?.pricing).toEqual(["freemium"]);
    expect(s1.facets?.platform).toContain("macos");
    expect(s1.facets?.platform).toContain("windows");
    expect(s1.facets?.scene).toContain("dev");
    expect(s1.facets?.scene).toContain("ai");

    // 2. 读回验证 getSite
    const read = await repo.getSite(s1.id);
    expect(read?.facets?.pricing).toEqual(["freemium"]);
    expect(read?.facets?.platform?.sort()).toEqual(["linux", "macos", "windows"]);

    // 3. 更新分面属性 updateSite
    await repo.updateSite(s1.id, {
      facets: {
        pricing: ["paid"],
        platform: ["macos", "windows"],
      },
    });

    const updated = await repo.getSite(s1.id);
    expect(updated?.facets?.pricing).toEqual(["paid"]);
    expect(updated?.facets?.platform?.sort()).toEqual(["macos", "windows"]);
    // 未更新的维度因全量覆盖被清空（符合 setSiteFacets 契约）
    expect(updated?.facets?.form).toBeUndefined();
  });

  it("兼容旧版 workspaces：当未指定 scene 分面时自动映射 workspaces", async () => {
    const cat = await repo.createCategory({ title: "设计资源" });
    const s2 = await repo.createSite({
      url: "https://figma.com",
      title: "Figma",
      categoryId: cat.id,
      workspaces: ["design", "productivity"],
    });

    expect(s2.workspaces).toEqual(["design", "productivity"]);
    expect(s2.facets?.scene).toEqual(["design", "productivity"]);
  });

  it("支持按多分面属性组合正交过滤 (AND across keys, OR within key)", async () => {
    const cat = await repo.createCategory({ title: "工具箱" });

    const siteFreeWeb = await repo.createSite({
      url: "https://example.com/free-web",
      title: "Free Web Tool",
      categoryId: cat.id,
      facets: {
        pricing: ["free"],
        platform: ["web"],
      },
    });

    const siteFreeIos = await repo.createSite({
      url: "https://example.com/free-ios",
      title: "Free iOS Tool",
      categoryId: cat.id,
      facets: {
        pricing: ["free"],
        platform: ["ios"],
      },
    });

    const sitePaidWeb = await repo.createSite({
      url: "https://example.com/paid-web",
      title: "Paid Web Tool",
      categoryId: cat.id,
      facets: {
        pricing: ["paid"],
        platform: ["web"],
      },
    });

    // 1. 单分面过滤：pricing = free -> siteFreeWeb, siteFreeIos
    const freeSites = await repo.listSites({
      facets: { pricing: ["free"] },
    });
    const freeIds = freeSites.map((s) => s.id);
    expect(freeIds).toContain(siteFreeWeb.id);
    expect(freeIds).toContain(siteFreeIos.id);
    expect(freeIds).not.toContain(sitePaidWeb.id);

    // 2. 双分面正交过滤（交集）：pricing = free AND platform = web -> 仅 siteFreeWeb
    const freeWebSites = await repo.listSites({
      facets: {
        pricing: ["free"],
        platform: ["web"],
      },
    });
    const freeWebIds = freeWebSites.map((s) => s.id);
    expect(freeWebIds).toContain(siteFreeWeb.id);
    expect(freeWebIds).not.toContain(siteFreeIos.id);
    expect(freeWebIds).not.toContain(sitePaidWeb.id);

    // 3. 键内 OR（并集）：platform IN (web, ios) AND pricing = free -> siteFreeWeb, siteFreeIos
    const multiPlatformSites = await repo.listSites({
      facets: {
        pricing: ["free"],
        platform: ["web", "ios"],
      },
    });
    const multiPlatformIds = multiPlatformSites.map((s) => s.id);
    expect(multiPlatformIds).toContain(siteFreeWeb.id);
    expect(multiPlatformIds).toContain(siteFreeIos.id);
    expect(multiPlatformIds).not.toContain(sitePaidWeb.id);
  });

  it("检索引擎 SearchEngine 深度支持 facets 过滤", async () => {
    const cat = await repo.createCategory({ title: "搜索引擎与AI" });
    const s1 = await repo.createSite({
      url: "https://chatgpt.com",
      title: "ChatGPT",
      description: "OpenAI 人工智能聊天机器人",
      categoryId: cat.id,
      facets: {
        pricing: ["freemium"],
        platform: ["web", "ios", "android"],
      },
    });
    const s2 = await repo.createSite({
      url: "https://claude.ai",
      title: "Claude",
      description: "Anthropic 人工智能助手",
      categoryId: cat.id,
      facets: {
        pricing: ["paid"],
        platform: ["web"],
      },
    });

    // 搜索 "人工智能" 匹配两者，但带 facets: { pricing: ["freemium"] } 只返回 ChatGPT
    const res = await search.search({
      q: "人工智能",
      facets: { pricing: ["freemium"] },
    });
    const hitIds = res.hits.map((h) => h.siteId);
    expect(hitIds).toContain(s1.id);
    expect(hitIds).not.toContain(s2.id);

    // browse 模式下带 facets 过滤
    const browseRes = await search.search({
      q: "",
      facets: { pricing: ["paid"] },
    });
    const browseIds = browseRes.hits.map((h) => h.siteId);
    expect(browseIds).toContain(s2.id);
    expect(browseIds).not.toContain(s1.id);
  });

  it("分面统计 listFacetsSummary 正确聚合各受控维度分布", async () => {
    const summary = await repo.listFacetsSummary();
    expect(Array.isArray(summary)).toBe(true);

    const pricingFacet = summary.find((f) => f.key === "pricing");
    expect(pricingFacet).toBeDefined();
    expect(pricingFacet?.options.length).toBeGreaterThan(0);

    const freemiumOpt = pricingFacet?.options.find((o) => o.value === "freemium");
    expect(freemiumOpt).toBeDefined();
    expect(freemiumOpt!.count).toBeGreaterThan(0);
  });

  it("listFacetsSummary 接受分类 slug（与检索同一口径）：slug 不是 id 也能数出来", async () => {
    // P0 ② 回归：调用方传 URL 里的 slug（chat-assistants），库里 category_id
    // 却是 registry id（reg-chat-assistants）。旧实现直接拿 slug 比 category_id，
    // 全部分面计数成 0——/search 页的分面栏因此一排全 0。
    const parent = await repo.createCategory({ id: "reg-chat-assistants", title: "对话助手", slug: "chat-assistants" });
    const child = await repo.createCategory({
      id: "reg-chat-assistants-cn",
      title: "国产对话助手",
      slug: "chat-assistants-cn",
      parentId: parent.id,
    });
    await repo.createSite({
      url: "https://p0-facet-scope.example.com",
      title: "P0 Facet Scope",
      categoryId: child.id,
      facets: { pricing: ["freemium"], platform: ["web"] },
    });

    // 用 slug 查父分类：子树（子分类里的站）也要算进来，与检索的展开口径一致
    const bySlug = await repo.listFacetsSummary({ categoryId: "chat-assistants" });
    expect(bySlug.find((f) => f.key === "pricing")?.options.find((o) => o.value === "freemium")?.count).toBe(1);
    expect(bySlug.find((f) => f.key === "platform")?.options.find((o) => o.value === "web")?.count).toBe(1);

    // 用 id 查同样能数出来（旧行为不丢）
    const byId = await repo.listFacetsSummary({ categoryId: parent.id });
    expect(byId.find((f) => f.key === "pricing")?.options.find((o) => o.value === "freemium")?.count).toBe(1);

    // 不存在的分类：回落到原值比对，数出来是 0 而不是抛错
    const missing = await repo.listFacetsSummary({ categoryId: "no-such-category" });
    expect(missing.find((f) => f.key === "pricing")?.options.find((o) => o.value === "freemium")?.count).toBe(0);
  });
  it("listFacetsSummary 接受查询词 q：分面计数只统计与查询词法匹配的站点（A2）", async () => {
    // 走查：/search?q=AI 的「开源」分面显示全库 484 条，与结果总数对不上。
    // 口径与检索 exact 通道对齐：标题/描述/标签包含 + 拼音 + 多词交叉。
    const cat = await repo.createCategory({ title: "AI 分面交集" });
    await repo.createSite({
      url: "https://a2-ai-toolbox.example.com",
      title: "AI 工具箱",
      description: "AI 助手合集",
      categoryId: cat.id,
      facets: { pricing: ["open_source"] },
    });
    await repo.createSite({
      url: "https://a2-ai-draw.example.com",
      title: "AI 绘画",
      description: "AI 生成图片",
      categoryId: cat.id,
      facets: { pricing: ["paid"] },
    });
    await repo.createSite({
      url: "https://a2-weather.example.com",
      title: "天气查询",
      description: "实时天气预报",
      categoryId: cat.id,
      facets: { pricing: ["open_source"] },
    });
    await repo.createSite({
      url: "https://a2-ai-helper.example.com",
      title: "AI 助手",
      description: "最好用的工具",
      categoryId: cat.id,
      facets: { pricing: ["free"] },
    });
    await repo.createSite({
      url: "https://a2-aiqiyi.example.com",
      title: "爱奇艺",
      description: "在线视频",
      categoryId: cat.id,
      facets: { pricing: ["freemium"] },
    });

    const pricingOf = (summary: Awaited<ReturnType<typeof repo.listFacetsSummary>>, value: string) =>
      summary.find((f) => f.key === "pricing")?.options.find((o) => o.value === value)?.count;

    // 单词：只有标题/描述含「工具箱」的站被数进来（天气站不含查询词）
    const byToolbox = await repo.listFacetsSummary({ q: "工具箱" });
    expect(pricingOf(byToolbox, "open_source")).toBe(1);
    expect(pricingOf(byToolbox, "paid")).toBe(0);
    expect(pricingOf(byToolbox, "free")).toBe(0);
    expect(pricingOf(byToolbox, "freemium")).toBe(0);

    // 多词交叉：token 分别命中不同列也算（AI 助手标题含 AI、描述含工具；AI 工具箱描述含助手、标题含工具）
    const multi = await repo.listFacetsSummary({ q: "助手 工具" });
    expect(pricingOf(multi, "free")).toBe(1);
    expect(pricingOf(multi, "open_source")).toBe(1); // A：描述含助手、标题含工具
    expect(pricingOf(multi, "paid")).toBe(0);

    // 拼音：拉丁首字母串命中中文标题（爱奇艺 aqy）
    const byPinyin = await repo.listFacetsSummary({ q: "aqy" });
    expect(pricingOf(byPinyin, "freemium")).toBe(1);
    expect(pricingOf(byPinyin, "open_source")).toBe(0);

    // 不带 q 时全库口径不变（本文件此前用例无 open_source，新增两站）
    const all = await repo.listFacetsSummary();
    expect(pricingOf(all, "open_source")).toBe(2);
  });


  it("硬删除 purgeSite 级联物理清理 site_facets 关联记录", async () => {
    const cat = await repo.createCategory({ title: "临时测试" });
    const site = await repo.createSite({
      url: "https://to-be-purged.example.com",
      title: "Purge Me",
      categoryId: cat.id,
      facets: { pricing: ["free"] },
    });

    const facetsBefore = await repo.getSiteFacets(site.id);
    expect(facetsBefore.pricing).toEqual(["free"]);

    // 其余五张以 site_id 关联的表没有外键，必须由 purgeSite 显式清理。
    const db2 = db.sqlite!;
    const now = Date.now();
    db2.prepare(
      "INSERT INTO site_archives (id, site_id, title, url, excerpt, read_time_minutes, html_content, byte_size, tags, captured_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).run("arch-1", site.id, "t", "https://to-be-purged.example.com", "", 1, "<html></html>", 13, "[]", now, now);
    db2.prepare(
      "INSERT INTO health_checks (site_id, checked_at, ok, http_status, latency_ms, redirect_to, error) VALUES (?,?,?,?,?,?,?)",
    ).run(site.id, now, 1, 200, 12, null, null);
    db2.prepare(
      "INSERT INTO favorites (id, user_id, site_id, folder_id, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    ).run("fav-1", "user-1", site.id, null, null, now, now);
    db2.prepare(
      "INSERT INTO collection_items (collection_id, site_id, sort, note) VALUES (?,?,?,?)",
    ).run("col-1", site.id, 0, null);
    db2.prepare(
      "INSERT INTO events (kind, site_id, query, category_id, meta, identity, created_at) VALUES (?,?,?,?,?,?,?)",
    ).run("click", site.id, null, null, null, "user-1", now);

    const countOf = (table: string): number =>
      Number((db2.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE site_id = ?`).get(site.id) as { c: number }).c);

    expect(countOf("site_archives")).toBe(1);
    expect(countOf("health_checks")).toBe(1);
    expect(countOf("favorites")).toBe(1);
    expect(countOf("collection_items")).toBe(1);
    expect(countOf("events")).toBe(1);

    await repo.purgeSite(site.id);

    const facetsAfter = await repo.getSiteFacets(site.id);
    expect(Object.keys(facetsAfter).length).toBe(0);
    // 级联清理回归：任何一张漏删都会让下面某条断言变成 1
    expect(countOf("site_archives")).toBe(0);
    expect(countOf("health_checks")).toBe(0);
    expect(countOf("favorites")).toBe(0);
    expect(countOf("collection_items")).toBe(0);
    expect(countOf("events")).toBe(0);
  });
});
