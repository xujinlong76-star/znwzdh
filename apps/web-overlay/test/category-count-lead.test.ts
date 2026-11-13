/**
 * 分类计数口径与过期文案（全站审计 P1-⑩）。
 *
 * 背景：同一分类在三处出现三个数——首页 341、分类页 336、子分类求和 321。
 * 实测口径（2026-11-13）：341 = 树口径（336 在架 + 5 待修复，首页卡片照样画出
 * 待修复站点）；336 = 中枢 active 口径（分类页只列在架站点，分页查询只取 active
 * 是 category-hub 的结构锁）；321 = 336 − 15（提示词工程 6 + 推理部署 9，两个
 * 不足 12 站的子分类被总览页的达标过滤藏起来了）。三个数各自都对，错的是谁也
 * 不说自己是什么口径。本文件锁“把口径写清楚”的那一半；首页保持树口径是
 * category-count-unification 的既有定夺（卡片数 = 数字），不在此改。
 *
 * 内容过期同批：文心改名、Gemini 去版本号、Claude 去重、DeepSeek 图标
 * （包数据源的断言见 apps/api/test/p10-category-content.test.ts）。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSiteIcon } from "../src/components/site-favicon";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

interface NavNode {
  id?: string;
  title?: string;
  href?: string;
  subCategories?: NavNode[];
  items?: NavNode[];
}

function findNavEntry(nodes: NavNode[], id: string): NavNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    for (const key of ["subCategories", "items"] as const) {
      const hit = n[key] ? findNavEntry(n[key]!, id) : undefined;
      if (hit) return hit;
    }
  }
  return undefined;
}

describe("分类总览导语：计数口径写清楚", () => {
  it("导语说清每个子分类都达标、口径是在架站点、并解释首页与求和的差", () => {
    const src = overlayFile("src/app/category/page.tsx");
    expect(src).toContain("每个子分类均收录");
    expect(src).toContain("个以上在架站点");
    expect(src).toContain("计数口径为在架站点");
    expect(src).toContain("首页分类数字另含待修复站点");
    expect(src).toContain("不足");
    expect(src).toContain("其站点仍计入一级分类总数");
    // 旧导语的歧义句式不得再出现（“215 个子分类收录了 12 个以上站点”）
    expect(src).not.toContain("个子分类收录了");
  });
});

describe("分类详情页：数字标口径，标签标范围", () => {
  it("FilterBar 的标签计数注明是本页，总数注明是在架", () => {
    const src = overlayFile("src/components/category-site-filter-bar.tsx");
    expect(src).toContain("标签精选（本页）");
    expect(src).toContain("本分类共 ${totalAcrossPages} 个在架站点");
  });

  it("页头超长分类提示同样标在架；底部相关标签不再重复贴本页计数", () => {
    const src = overlayFile("src/app/category/[slug]/category-board.tsx");
    expect(src).toContain("本分类共收录 {totalInCategory} 个在架站点");
    // 底部「相关标签」只做 /tags 导航，不再重复展示与 FilterBar 相同的本页计数
    expect(src).not.toContain("{count}</span>");
    // 标签链接仍须走 tagSlug（URL 单一形态守卫的另一半）
    expect(src).toContain("tagSlug(tag)");
  });
});

describe("DeepSeek 图标：chat 子域的 favicon 返回 HTML 壳，不是图片", () => {
  it("解析结果指向 www.deepseek.com 的真实 ICO", () => {
    expect(resolveSiteIcon("https://chat.deepseek.com", "DeepSeek")).toBe(
      "https://www.deepseek.com/favicon.ico",
    );
    expect(resolveSiteIcon("https://chat.deepseek.com/", "DeepSeek")).toBe(
      "https://www.deepseek.com/favicon.ico",
    );
    expect(resolveSiteIcon("https://www.deepseek.com/", "DeepSeek")).toBe(
      "https://www.deepseek.com/favicon.ico",
    );
  });

  it("文心改名后新旧域名与新旧标题都解析到百度 favicon", () => {
    expect(resolveSiteIcon("https://wenxin.baidu.com/", "文心")).toBe(
      "https://www.baidu.com/favicon.ico",
    );
    expect(resolveSiteIcon("https://yiyan.baidu.com/", "文心一言")).toBe(
      "https://www.baidu.com/favicon.ico",
    );
  });

  it("源码里不再留 chat.deepseek.com/favicon.ico", () => {
    const src = overlayFile("src/components/site-favicon.tsx");
    expect(src).not.toContain("chat.deepseek.com/favicon.ico");
    expect(src).toContain("https://www.deepseek.com/favicon.ico");
  });
});

describe("navigation.json：文心已改名", () => {
  it("文心一言条目改名为文心，链接已是新域名", () => {
    const raw = overlayFile("src/navsphere/content/navigation.json");
    const data = JSON.parse(raw) as { navigationItems: NavNode[] };
    const entry = findNavEntry(data.navigationItems, "nav-c9117d4ee05c");
    expect(entry).toBeDefined();
    expect(entry!.title).toBe("文心");
    expect(entry!.href).toBe("https://wenxin.baidu.com");
    expect(raw).not.toContain("文心一言");
  });
});
