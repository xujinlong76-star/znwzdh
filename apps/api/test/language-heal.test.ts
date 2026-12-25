/**
 * language 覆盖表存量治愈守卫（2026-12-26，线5399/5475/5481）：
 * 站名 CJK 强信号误判的 [zh] 已被写进 site_facets.language，回填只填
 * 空缺治不了存量。钉死常驻签名治愈：存量恰为规则误判签名 → 整键
 * 替换为覆盖表定版值（A 档 en、B/C 已定档 multilingual，线5590）
 * 且 healedLanguage 计数、二跑幂等为 0；空存量
 * 按定版填 en；非签名人工组合与非覆盖表中文站永不覆盖。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { backfillDerivedFacets } from "../src/facet-backfill.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-language-heal-"));
let ctx: AppContext;

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
      sqlitePath: join(dir, "language.db"),
      corsOrigins: ["*"],
    }),
  );
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("language 覆盖表签名治愈", () => {
  it("误判签名 [zh] 治愈为 en 且幂等，空存量填 en，人工组合/真中文站不动", async () => {
    const cat = await ctx.repo.createCategory({ title: "语言治愈测试类目" });

    // 存量污染：规则误判签名 [zh]（站名括号注原名含汉字）
    const arena = await ctx.repo.createSite({
      url: "https://arena.ai/",
      title: "Arena（原 LMArena）",
      categoryId: cat.id,
      tags: ["免费", "模型评测"],
      facets: { language: ["zh"] },
    });
    // 空存量：覆盖表站按定版填 en（不走规则误判 zh）
    const leetcode = await ctx.repo.createSite({
      url: "https://leetcode.com",
      title: "LeetCode国际版",
      categoryId: cat.id,
      tags: ["免费额度", "算法刷题", "外企面试"],
    });
    // 人工组合：非签名（规则签名仅 [zh]），永不覆盖
    const goDoc = await ctx.repo.createSite({
      url: "https://go.dev/doc/",
      title: "Go 官方文档",
      categoryId: cat.id,
      tags: ["免费", "Go", "文档"],
      facets: { language: ["zh", "multilingual"] },
    });
    // 非覆盖表真中文站：[zh] 不动
    const zhidao = await ctx.repo.createSite({
      url: "https://zhidao.baidu.com",
      title: "百度知道",
      categoryId: cat.id,
      tags: ["免费", "问答", "社区"],
      facets: { language: ["zh"] },
    });

    const report = await backfillDerivedFacets(ctx, await ctx.repo.listAllSites(undefined, {}));

    expect((await ctx.repo.getSiteFacets(arena.id)).language).toEqual(["en"]);
    expect((await ctx.repo.getSiteFacets(leetcode.id)).language).toEqual(["en"]);
    expect((await ctx.repo.getSiteFacets(goDoc.id)).language).toEqual(["multilingual", "zh"]);
    expect((await ctx.repo.getSiteFacets(zhidao.id)).language).toEqual(["zh"]);
    expect(report.healedLanguage).toBe(1);
    expect(report.filledLanguage).toBeGreaterThanOrEqual(1);

    // 幂等：二跑不再治愈、值不漂移
    const again = await backfillDerivedFacets(ctx, await ctx.repo.listAllSites(undefined, {}));
    expect(again.healedLanguage).toBe(0);
    expect((await ctx.repo.getSiteFacets(arena.id)).language).toEqual(["en"]);
    expect((await ctx.repo.getSiteFacets(goDoc.id)).language).toEqual(["multilingual", "zh"]);
  });

  it("B/C 已定档：签名 [zh] 治愈为 multilingual，空存量填 multilingual，人工组合/中文版不动", async () => {
    const cat = await ctx.repo.createCategory({ title: "语言治愈 B/C 类目" });

    // 存量污染：规则误判签名 [zh]（站名含汉字），定版 multilingual
    const w3c = await ctx.repo.createSite({
      url: "https://www.w3.org/standards/",
      title: "W3C 标准",
      categoryId: cat.id,
      tags: ["免费", "Web标准", "HTML"],
      facets: { language: ["zh"] },
    });
    // 空存量：门户定版 multilingual（不走规则误判 zh）
    const wikipedia = await ctx.repo.createSite({
      url: "https://www.wikipedia.org/",
      title: "Wikipedia（维基百科）",
      categoryId: cat.id,
      tags: ["免费", "百科"],
    });
    // 人工组合：非签名（规则签名仅 [zh]），即使定版 en 也不覆盖
    const iso = await ctx.repo.createSite({
      url: "https://www.iso.org/standards.html",
      title: "ISO/IEC 标准",
      categoryId: cat.id,
      tags: ["国际标准", "ISO", "规范"],
      facets: { language: ["zh", "multilingual"] },
    });
    // 非覆盖表中文版：[zh] 不动（host 敏感，门户覆盖不误伤）
    const zhWiki = await ctx.repo.createSite({
      url: "https://zh.wikipedia.org",
      title: "维基百科",
      categoryId: cat.id,
      tags: ["免费", "知识", "百科"],
      facets: { language: ["zh"] },
    });

    const report = await backfillDerivedFacets(ctx, await ctx.repo.listAllSites(undefined, {}));

    expect((await ctx.repo.getSiteFacets(w3c.id)).language).toEqual(["multilingual"]);
    expect((await ctx.repo.getSiteFacets(wikipedia.id)).language).toEqual(["multilingual"]);
    expect((await ctx.repo.getSiteFacets(iso.id)).language).toEqual(["multilingual", "zh"]);
    expect((await ctx.repo.getSiteFacets(zhWiki.id)).language).toEqual(["zh"]);
    expect(report.healedLanguage).toBe(1);
    expect(report.filledLanguage).toBeGreaterThanOrEqual(1);

    // 幂等：二跑不再治愈、值不漂移
    const again = await backfillDerivedFacets(ctx, await ctx.repo.listAllSites(undefined, {}));
    expect(again.healedLanguage).toBe(0);
    expect((await ctx.repo.getSiteFacets(w3c.id)).language).toEqual(["multilingual"]);
    expect((await ctx.repo.getSiteFacets(iso.id)).language).toEqual(["multilingual", "zh"]);
  });
});
