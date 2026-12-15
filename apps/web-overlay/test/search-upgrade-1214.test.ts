/**
 * 全链路搜索深度升级回归测试（2026-12-14）：
 *   1. packages/core query-intent：识别「国内直连 / 免登录」自然语言与 access:/feature: 键值语法；
 *   2. search-rerank：域名/主干精确置顶 + 英文站名中文描述/标签 FTS 共识挽救 + 无意义词仍 0 结果；
 *   3. SearchClientCache：LRU 淘汰、TTL 过期与键归一化；
 *   4. SearchPalette 与 /search（纯 RSC）接线守卫：0ms 缓存、国内直连平替自救、下拉快筛、单行决策微标与找平替入口。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFacetedQuery } from "@navhub/core";
import type { HubSearchHit, HubSearchResult } from "../src/lib/navhub-api";
import { isExactNameMatch, isStrongSearchHit, rankSearchHits } from "../src/lib/search-rerank";
import { SearchClientCache } from "../src/lib/search-client-cache";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8").replace(/\r\n/g, "\n");
}

function makeHit(opts: {
  id: string;
  title: string;
  url: string;
  description?: string;
  tags?: string[];
  channels: string[];
}): HubSearchHit {
  const contributions: Record<string, { rank: number; value: number }> = {};
  opts.channels.forEach((c, i) => {
    contributions[c] = { rank: i + 1, value: 0.03 };
  });
  return {
    siteId: opts.id,
    score: 0.05,
    contributions,
    site: {
      id: opts.id,
      title: opts.title,
      url: opts.url,
      description: opts.description ?? "",
      tags: opts.tags ?? [],
      status: "active",
    } as unknown as HubSearchHit["site"],
  };
}

describe("第一层：Core 查询意图识别（国内直连 / 免登录）", () => {
  it("自然语言提取国内直连与免登录分面，并保留核心查询词", () => {
    const r1 = parseFacetedQuery("国内直连 开源 AI 绘画");
    expect(r1.inferredFacets.access).toContain("cn_direct");
    expect(r1.inferredFacets.pricing).toContain("open_source");
    expect(r1.cleanedQuery).toContain("AI");

    const r2 = parseFacetedQuery("免登录 PDF 转换");
    expect(r2.inferredFacets.feature).toContain("no_login");
    expect(r2.cleanedQuery).toContain("PDF");
  });

  it("显式键值语法支持 access:cn_direct 与 feature:no_login", () => {
    const r = parseFacetedQuery("access:cn_direct feature:no_login 压缩");
    expect(r.inferredFacets.access).toEqual(["cn_direct"]);
    expect(r.inferredFacets.feature).toEqual(["no_login"]);
    expect(r.cleanedQuery).toBe("压缩");
  });
});

describe("第一层：search-rerank 域名主干精确置顶与英文站中文描述挽救", () => {
  it("搜域名或主干词时命中中文标题站点并置顶（deepseek / deepseek.com → 深度求索）", () => {
    const ds = makeHit({
      id: "ds",
      title: "深度求索",
      url: "https://www.deepseek.com",
      description: "国产开源大模型",
      channels: ["fts"],
    });
    expect(isExactNameMatch(ds, "deepseek")).toBe(true);
    expect(isExactNameMatch(ds, "deepseek.com")).toBe(true);
    expect(isExactNameMatch(ds, "deep")).toBe(false);
  });

  it("英文站名 + 中文描述/标签 FTS 共识命中不被误丢进真空态（图片压缩 → TinyPNG）", () => {
    const tinypng = makeHit({
      id: "tinypng",
      title: "TinyPNG",
      url: "https://tinypng.com",
      description: "在线图片压缩工具，支持 PNG/WebP 体积优化",
      tags: ["图片压缩", "免费"],
      channels: ["fts", "semantic"],
    });
    expect(isStrongSearchHit(tinypng, "图片压缩")).toBe(true);
    const ranked = rankSearchHits([tinypng], "图片压缩");
    expect(ranked.hasStrongMatch).toBe(true);
    expect(ranked.ordered.map((h) => h.siteId)).toEqual(["tinypng"]);
  });
});

describe("第一层：SearchClientCache 0ms LRU 缓存", () => {
  it("支持归一化键命中、TTL 过期与 LRU 容量淘汰", () => {
    const cache = new SearchClientCache({ maxEntries: 2, ttlMs: 1000 });
    const k1 = SearchClientCache.buildKey("  DeepSeek  ", "cat-ai");
    const k2 = SearchClientCache.buildKey("deepseek", "cat-ai");
    expect(k1).toBe(k2);

    const mockRes = (tookMs: number): HubSearchResult => ({
      hits: [],
      tookMs,
      semanticAvailable: true,
      degraded: false,
    } as unknown as HubSearchResult);

    cache.set(k1, mockRes(11), 100);
    expect(cache.get(k2, 500)?.tookMs).toBe(11);
    expect(cache.get(k2, 1200)).toBeNull(); // 超过 1000ms TTL 过期

    cache.set("a||", mockRes(1), 2000);
    cache.set("b||", mockRes(2), 2001);
    expect(cache.get("a||", 2002)?.tookMs).toBe(1); // 刷新 a 的 LRU 位置
    cache.set("c||", mockRes(3), 2003); // 淘汰最久未用的 b
    expect(cache.get("b||", 2004)).toBeNull();
    expect(cache.get("a||", 2004)?.tookMs).toBe(1);
    expect(cache.get("c||", 2004)?.tookMs).toBe(3);
  });
});

describe("第二/三层：SearchPalette 与 /search 纯 RSC 升级接线守卫", () => {
  it("SearchPalette 已接入 0ms 缓存、国内直连平替自救、下拉快筛与单行复制网址", () => {
    // main 拆分架构：壳 + 控制器 + 呈现层 + 共享无头引擎合并读取（断言语义不变）
    const palette = [
      "src/components/search-palette.tsx",
      "src/hooks/use-search-palette-controller.ts",
      "src/components/search/search-palette-presentation.tsx",
      "src/hooks/use-unified-omnibar.ts",
    ].map((rel) => overlaySource(rel)).join("\n");
    expect(palette).toContain("sharedSearchCache");
    expect(palette).toContain('data-testid="palette-proxy-hidden-rescue"');
    expect(palette).toContain('data-testid="palette-quick-filter-bar"');
    expect(palette).toContain("compactDecisionBadge");
    expect(palette).toContain("复制 ${site.title} 网址");
  });

  it("/search/search-results.tsx 保持纯 RSC（无 'use client'），并接线决策微标、找平替与网络模式岛", () => {
    const src = overlaySource("src/app/search/search-results.tsx");
    expect(src).not.toContain("'use client'");
    expect(src).not.toContain('"use client"');
    expect(src).toContain("SearchResultsNetworkScope");
    expect(src).toContain('data-testid="search-result-decision-badge"');
    expect(src).toContain('data-testid="search-result-similar-link"');
    expect(src).toContain("data-proxy-required");
  });
});
