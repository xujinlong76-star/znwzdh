/**
 * A3 分面回填（facet-backfill.ts + seed/storage 挂钩）：
 *  1. 服务直调：缺失 pricing 按「覆盖表 > 规则 > unknown」补齐，platform 补 web；
 *  2. 已有 pricing（管理员手标）永不覆盖；
 *  3. 快照整包写回（writeNavigationData）后新站自动获得 pricing——这是导入
 *     通道的正规接入点，钉住它防止将来重构把挂钩弄丢。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, Repository } from "@navhub/store";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { backfillDerivedFacets } from "../src/facet-backfill.ts";
import { writeNavigationData } from "../src/storage.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-facet-backfill-"));
let ctx: AppContext;

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
      sqlitePath: join(dir, "facets.db"),
      corsOrigins: ["*"],
    }),
  );
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

async function pricingOf(id: string): Promise<string[] | undefined> {
  const site = await ctx.repo.getSite(id);
  return site?.facets?.pricing;
}

describe("backfillDerivedFacets 批量回填", () => {
  // 大批量样本独立建库，避免改变快照写回用例的缩水保护基线。
  let ctx: AppContext;
  beforeAll(async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    ctx = { db, repo: new Repository(db) } as AppContext;
  });
  afterAll(async () => ctx.db.close());

  it("跨分片批量补齐、治愈精确二元组，逐键保护人工标注，按实际行数统计", async () => {
    const cat = await ctx.repo.createCategory({ title: "批量回填", slug: "ai-tools" });
    const sqlite = ctx.db.sqlite!;
    const insert = sqlite.prepare("INSERT INTO sites (id, url, title, category_id, created_at, updated_at) VALUES (?,?,?,?,1,1)");
    const label = sqlite.prepare("INSERT INTO site_facets VALUES (?,?,?)");
    const sites = Array.from({ length: 520 }, (_, i) => ({
      id: `bulk-${i}`, url: `https://bulk-${i}.example.org`, title: "测试工具", description: "开源工具",
      categoryId: cat.id, tags: ["English", "API", "CLI"],
      facets: i % 4 === 0 ? { pricing: ["paid"], platform: ["ios"], language: ["en"], form: ["desktop"] } : undefined,
    }));
    sqlite.transaction(() => {
      sites.forEach(({ id, url, title, categoryId, facets }, i) => {
        insert.run(id, url, title, categoryId);
        for (const [key, values] of Object.entries(facets ?? {})) label.run(id, key, values[0]);
        // 读侧会藏掉旧签名；同时模拟没有带出人工标注的瘦投影。
        if (i % 4 < 2) {
          label.run(id, "scene", "dev");
          label.run(id, "scene", "efficiency");
        }
        if (i % 4 === 0) label.run(id, "scene", "design");
        if (i % 4 === 2) {
          label.run(id, "scene", "content");
          label.run(id, "language", "multilingual");
        }
      });
    })();

    const raw = vi.spyOn(ctx.repo, "raw");
    const run = vi.spyOn(ctx.repo, "run");
    const count = vi.spyOn(ctx.repo, "runCount");
    const tx = vi.spyOn(ctx.repo, "withTransaction");
    const single = vi.spyOn(ctx.repo, "getSiteFacets");
    try {
      const report = await backfillDerivedFacets(ctx, sites);
      const sqlCalls = [...raw.mock.calls, ...run.mock.calls, ...count.mock.calls];
      const sceneReads = raw.mock.calls.filter(([sql]) => sql.includes("SELECT site_id, facet_value FROM site_facets"));
      console.info("backfill 520", { raw: raw.mock.calls.length, run: run.mock.calls.length, runCount: count.mock.calls.length,
        sql: sqlCalls.length, transactions: tx.mock.calls.length, getSiteFacets: single.mock.calls.length, sceneReads: sceneReads.length });
      expect(report).toStrictEqual({
        scanned: 520, filledPricing: 390, alreadyLabeled: 130, filledPlatform: 390,
        filledLanguage: 520, filledForm: 780, filledScene: 130, healedScene: 130,
        byValue: { open_source: 390 }, bySource: { override: 0, rule: 390, unknown: 0 },
      });
      expect(sqlCalls.length).toBeLessThan(25);
      expect(tx.mock.calls.length).toBeLessThan(5);
      expect(single).not.toHaveBeenCalled();
      expect(sceneReads.map(([, params]) => params?.length)).toEqual([500, 20]);
      expect(Math.max(...sqlCalls.map(([, params]) => params?.length ?? 0))).toBeLessThanOrEqual(999);
    } finally {
      for (const spy of [raw, run, count, tx, single]) spy.mockRestore();
    }
    expect(await ctx.repo.getSiteFacets("bulk-0")).toStrictEqual({
      pricing: ["paid"], platform: ["ios"], language: ["en"], form: ["desktop"], scene: ["design", "dev", "efficiency"],
    });
    expect(await ctx.repo.getSiteFacets("bulk-501")).toStrictEqual({
      pricing: ["open_source"], platform: ["web"], language: ["en", "zh"], form: ["api", "cli"], scene: ["ai"],
    });
    expect(await ctx.repo.getSiteFacets("bulk-502")).toMatchObject({ language: ["multilingual"], scene: ["content"] });
    expect((await ctx.repo.raw("SELECT COUNT(*) AS n FROM site_facets WHERE site_id LIKE 'bulk-%' AND facet_key = 'scene' AND facet_value = 'ai'"))[0]?.n).toBe(260);
  });

  it("快照过期时不稀释人工值，也不把数据库跳过的行计作新写入", async () => {
    const cat = await ctx.repo.createCategory({ title: "人工回填" });
    const site = await ctx.repo.createSite({ categoryId: cat.id, title: "中文工具", url: "https://stale.example.org" });
    const manual = { pricing: ["paid"], platform: ["ios"], scene: ["design"], language: ["en"], form: ["cli"] };
    await ctx.repo.setSiteFacets(site.id, manual);
    const report = await backfillDerivedFacets(ctx, [{ ...site, tags: ["API"], facets: { scene: ["dev", "efficiency"] } }]);
    expect(await ctx.repo.getSiteFacets(site.id)).toEqual(manual);
    expect(report).toStrictEqual({
      scanned: 1, filledPricing: 0, alreadyLabeled: 1, filledPlatform: 0, filledLanguage: 0, filledForm: 0,
      filledScene: 0, healedScene: 0, byValue: {}, bySource: { override: 0, rule: 0, unknown: 0 },
    });
  });

  it.each(["categories", "scene"])("精简仓储缺少批量接口、%s 查询失败时仍按旧接口回填", async (failure) => {
    const repo = {
      listCategories: async () => {
        if (failure === "categories") throw new Error("categories unavailable");
        return ctx.repo.listCategories();
      },
      raw: async () => { throw new Error("scene unavailable"); },
      fillSiteFacetIfAbsent: ctx.repo.fillSiteFacetIfAbsent.bind(ctx.repo),
      fillSiteFacetsIfAbsent: ctx.repo.fillSiteFacetsIfAbsent.bind(ctx.repo),
    };
    const categoryId = (await ctx.repo.createCategory({ title: `旧仓储 ${failure}` })).id;
    const site = await ctx.repo.createSite({ categoryId, url: `https://fallback-${failure}.example.org`, title: "工具", tags: ["CLI"] });
    const report = await backfillDerivedFacets({ ...ctx, repo } as unknown as AppContext, [site]);
    expect(report).toStrictEqual({
      scanned: 1, filledPricing: 1, alreadyLabeled: 0, filledPlatform: 1, filledLanguage: 1, filledForm: 1,
      filledScene: 0, healedScene: 0, byValue: { unknown: 1 }, bySource: { override: 0, rule: 0, unknown: 1 },
    });
    expect(await ctx.repo.getSiteFacets(site.id)).toEqual({ pricing: ["unknown"], platform: ["web"], language: ["zh"], form: ["cli"] });
  });
});

describe("backfillDerivedFacets 服务", () => {
  it("覆盖表/规则/unknown 三路补齐 + platform=web，已有值不覆盖", async () => {
    const cat = await ctx.repo.createCategory({ title: "回填测试类目" });
    const byOverride = await ctx.repo.createSite({
      url: "https://www.dramaboxdb.com",
      title: "DramaBox",
      description: "海外短剧平台",
      categoryId: cat.id,
    });
    const byRule = await ctx.repo.createSite({
      url: "https://rule-tool.example.com",
      title: "规则命中工具",
      description: "一个开源的本地小工具",
      categoryId: cat.id,
    });
    const unknownSite = await ctx.repo.createSite({
      url: "https://mystery-tool.example.com",
      title: "神秘工具",
      description: "一款工具",
      categoryId: cat.id,
    });
    const manual = await ctx.repo.createSite({
      url: "https://manual-tool.example.com",
      title: "人工标注工具",
      description: "一款工具",
      categoryId: cat.id,
      facets: { pricing: ["paid"] },
    });

    const sites = await ctx.repo.listAllSites(undefined, {});
    const report = await backfillDerivedFacets(ctx, sites);

    expect(await pricingOf(byOverride.id)).toEqual(["freemium"]);
    expect(await pricingOf(byRule.id)).toEqual(["open_source"]);
    expect(await pricingOf(unknownSite.id)).toEqual(["unknown"]);
    expect(await pricingOf(manual.id)).toEqual(["paid"]);
    expect(report.bySource.override).toBeGreaterThanOrEqual(1);
    expect(report.bySource.rule).toBeGreaterThanOrEqual(1);
    expect(report.bySource.unknown).toBeGreaterThanOrEqual(1);
    expect(report.alreadyLabeled).toBeGreaterThanOrEqual(1);

    const platformOf = async (id: string) => (await ctx.repo.getSite(id))?.facets?.platform;
    expect(await platformOf(unknownSite.id)).toContain("web");

    // A15：中文站名 → language=zh 强信号推导（byRule/unknownSite 站名均为中文）
    const languageOf = async (id: string) => (await ctx.repo.getSite(id))?.facets?.language;
    expect(await languageOf(byRule.id)).toContain("zh");
    expect(await languageOf(unknownSite.id)).toContain("zh");
    // 英文站名且无语言标签：不猜，留空
    expect(await languageOf(byOverride.id) ?? []).toEqual([]);
    expect(report.filledLanguage).toBeGreaterThanOrEqual(2);

    // 幂等：再跑一遍不应新增任何 pricing（全部已标注，含 unknown）
    const again = await backfillDerivedFacets(ctx, await ctx.repo.listAllSites(undefined, {}));
    expect(again.filledPricing).toBe(0);
  });
});

describe("writeNavigationData 快照写回挂钩", () => {
  it("整包导入后新站自动获得 pricing（覆盖表命中 + 未标注）", async () => {
    const snapshot = {
      navigationItems: [
        {
          id: "cat-a3-import",
          title: "A3 导入类目",
          items: [
            { id: "site-reelshort", title: "ReelShort", href: "https://www.reelshort.com", description: "海外短剧平台", enabled: true, tags: ["短剧"] },
            { id: "site-novel-new", title: "新小说站", href: "https://brand-new-novel.example.com", description: "网络小说阅读", enabled: true, tags: ["小说"] },
          ],
        },
      ],
    } as never;
    await writeNavigationData(ctx, snapshot);
    expect(await pricingOf("site-reelshort")).toEqual(["freemium"]);
    expect(await pricingOf("site-novel-new")).toEqual(["unknown"]);
  });

  it("批写失败回滚本片的 scene 清理，已提交的导航写入仍然成功", async () => {
    const categoryId = (await ctx.repo.createCategory({ title: "失败隔离", slug: "ai-tools" })).id;
    const old = await ctx.repo.createSite({ categoryId, title: "旧签名", url: "https://legacy.example.org",
      facets: { scene: ["dev", "efficiency"] } });
    const sqlite = ctx.db.sqlite!;
    sqlite.exec(`CREATE TEMP TRIGGER fail_backfill BEFORE INSERT ON site_facets
      WHEN NEW.site_id = 'failed-fill' AND NEW.facet_key = 'pricing'
      BEGIN SELECT RAISE(ABORT, 'injected facet failure'); END`);
    try {
      await writeNavigationData(ctx, { navigationItems: [{ id: "cat-failed-fill", title: "导入",
        items: [{ id: "failed-fill", title: "仍能导入", href: "https://failed-fill.example.org", enabled: true }],
      }] } as never);
      expect((await ctx.repo.getSite("failed-fill"))?.title).toBe("仍能导入");
      expect(await ctx.repo.getSiteFacets("failed-fill")).toEqual({});
      expect(await ctx.repo.getSiteFacets(old.id)).toEqual({ scene: ["dev", "efficiency"] });
    } finally {
      sqlite.exec("DROP TRIGGER fail_backfill");
    }
  });
});
