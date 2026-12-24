/**
 * 分面爬取防御小步 1+2（2026-12-24，依据 facet-crawl-defense-1224 报告）：
 *
 * 1. robots 口径同步：现网 robots.txt 已有 `Disallow: /search` 与
 *    `Disallow: /videos?*`，代码里却没有——下次按代码部署会把这两行冲掉、
 *    洪峰防护回退。这里把 disallow 数组钉成快照，增删必须有意改测试。
 * 2. 分面链接断爬取图：分面 toggle/清空/已选移除/分页等带分面状态的
 *    /search 链接一律 `rel="nofollow"`。每页约 30 条 toggle 组合链接是
 *    爬虫组合爆炸（约 35 请求/秒洪峰）的生成点；nofollow 不影响用户点击、
 *    中键新开与复制链接，只断正规爬虫的链接图扩散。
 *    纯 q 热词、纯分类等非分面 /search 链接原不在此列（防误伤内链）；
 *    2026-12-25 第五批（线379 brief/396 实施/430 裁定扩锁）口径更新：
 *    robots 已整段 Disallow /search，全部 /search 参数链接（含纯 q 热词
 *    C3、纯分类 C4）统一 rel=nofollow 作纵深防御+口径一致，枢纽链接
 *    （/scenes、/hot、/tags/<slug> 等）仍 dofollow，由第五批守卫钉住。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();

/** 剥注释（块/行/JSX）但保留行列位置：注释里正当地写着 <Link> 与旧口径 */
function code(rel: string): string {
  const raw = readFileSync(join(ROOT, rel), "utf8");
  const noBlock = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  return noBlock
    .split(/\r?\n/)
    .map((line) => (line.trim().startsWith("//") ? " ".repeat(line.length) : line))
    .join("\n");
}

/** 提取全部 <Link ...> 开标签及其后 200 字符（判「清空分面」等文本锚点） */
function linkTags(rel: string): Array<{ tag: string; after: string }> {
  const src = code(rel);
  const out: Array<{ tag: string; after: string }> = [];
  for (const m of src.matchAll(/<Link\b[\s\S]*?>/g)) {
    out.push({ tag: m[0], after: src.slice(m.index + m[0].length, m.index + m[0].length + 200) });
  }
  return out;
}

const hasNofollow = (tag: string) => /rel\s*=\s*"[^"]*\bnofollow\b[^"]*"/.test(tag);

describe("小步1 robots：disallow 快照与现网口径一致", () => {
  it("disallow 恰为 [/admin, /api/, /s/, /search, /videos?*]", () => {
    const src = code("src/app/robots.ts");
    // 2026-12-24 分引擎后 disallow 抽为共享常量 DISALLOW，快照改钉常量数组，口径不变。
    const block = /const DISALLOW = \[([\s\S]*?)\]/.exec(src)?.[1] ?? "";
    const disallow = [...block.matchAll(/['"](\/[^'"]*)['"]/g)].map((m) => m[1]);
    expect(disallow).toEqual(["/admin", "/api/", "/s/", "/search", "/videos?*"]);
  });

  it("allow 根路径与双 sitemap 不被误伤", () => {
    const src = code("src/app/robots.ts");
    expect(src).toContain("allow: '/'");
    expect(src).toContain("/sitemap.xml");
    expect(src).toContain("/videos/sitemap.xml");
  });
});

describe("小步2 分面链接 rel=nofollow 断爬取图", () => {
  it("分面栏全部 Link（toggle + 清空筛选）带 nofollow", () => {
    const links = linkTags("src/components/search-facet-bar.tsx");
    expect(links.length).toBeGreaterThanOrEqual(2);
    expect(links.some((l) => l.tag.includes("toggleHref"))).toBe(true);
    expect(links.some((l) => l.tag.includes("clearHref"))).toBe(true);
    for (const l of links) expect(hasNofollow(l.tag), l.tag).toBe(true);
  });

  it("搜索结果页带分面状态的 Link 全部带 nofollow（含已选移除/分页/相关标签）", () => {
    const links = linkTags("src/app/search/search-results.tsx");
    const facetLinks = links.filter(
      (l) => l.tag.includes("facets") || l.after.includes("清空分面"),
    );
    // 已选 chip 移除（removeFacetValue）与清空分面必须在列
    expect(facetLinks.some((l) => l.tag.includes("removeFacetValue"))).toBe(true);
    expect(facetLinks.some((l) => l.after.includes("清空分面"))).toBe(true);
    expect(facetLinks.length).toBeGreaterThanOrEqual(10);
    for (const l of facetLinks) expect(hasNofollow(l.tag), l.tag).toBe(true);
  });

  // 2026-12-25 按第五批新口径改写（线430 裁定扩锁，断言不删、方向翻转）：
  // 原断言「纯 q 热词 chip 不带 nofollow」源自分面批「非分面不误伤」口径；
  // 线379 brief/396 实施已裁定 C3 纯 q 热词（及 C4 纯分类）统一加 nofollow
  // ——robots 已整段禁抓 /search，此为纵深防御+口径一致，非省抓取预算；
  // 枢纽 dofollow 反例由 search-param-link-nofollow-batch5-guard 守卫钉住。
  it("非分面 /search 链接同口径：纯 q 热词 chip 带 nofollow（第五批）", () => {
    const links = linkTags("src/app/search/search-results.tsx");
    const hotword = links.filter((l) => /searchHref\(\{\s*q:\s*item\s*\}\)/.test(l.tag));
    expect(hotword.length).toBeGreaterThanOrEqual(1);
    for (const l of hotword) expect(hasNofollow(l.tag), l.tag).toBe(true);
  });
});
