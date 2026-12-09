import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 爬虫面动态段 ISR 守卫（2026-10-22）。
 *
 * Cache Components 口径（2026-12-03 迁移）：段级 `revalidate` 已移除，
 * 空 `generateStaticParams` 数组直接报错。爬虫面动态段的缓存由数据层
 * 承担（hubGet fetch 级 TTL / 'use cache'），GSP 必须返回非空
 * （真实参数或哨兵），否则构建期报错或页面退化为逐请求打中枢。
 *
 * 分类页 `[id]` 不在此列：它读取 `searchParams.page` 做分页，属于动态 API，
 * 要 ISR 得先重构分页（拆路由或改客户端分页），不在本守卫范围内。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

const CRAWL_PAGES = ["src/app/tags/[slug]/page.tsx", "src/app/collections/[slug]/page.tsx"];

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("爬虫面动态段 ISR", () => {
  for (const rel of CRAWL_PAGES) {
    it(`${rel} 数据层 60s 缓存且提供非空 generateStaticParams（Cache Components 口径）`, () => {
      // Cache Components 下段级 revalidate 已移除、空 GSP 数组直接报错；
      // 守卫意图不变（爬虫重复抓取不打穿中枢）：数据取数带 60s 级缓存，
      // GSP 必须返回非空（真实参数或哨兵），未列路径请求时生成。
      const page = overlayFile(rel);
      expect(page).not.toContain("export const revalidate");
      expect(page).toMatch(/export async function generateStaticParams\(\)/);
      expect(page).not.toMatch(/generateStaticParams\(\)\s*\{\s*return \[\]/);
    });
  }

  it("标签页与合集页都直出站内详情内链（ISR 不能退化成空壳）", () => {
    expect(overlayFile("src/app/tags/[slug]/page.tsx")).toContain("TagResultsBoard");
    expect(overlayFile("src/app/collections/[slug]/page.tsx")).toContain(
      "initialCollection={collection}",
    );
  });
});

/**
 * 根布局挂在所有静态页的渲染树里：里面任何一次 no-store 取数都会让整棵树
 * 在运行时被判成动态（实测 /category/[slug]/p/[n] 500 "Page changed from
 * static to dynamic"，见 2026-10-29 的 ISR 抽查）。品牌配置因此必须走
 * 带标签的 Data Cache，「保存后刷新即见新值」由写侧 revalidateTag 保证。
 */
describe("根布局取数不得把静态页拖成动态", () => {
  it("品牌配置走缓存读（getFileContentWithStatus），不引入 readStorageFresh", () => {
    const source = overlayFile("src/lib/site-config-source.ts");
    expect(source).toContain("getFileContentWithStatus(SITE_CONTENT_PATH)");
    expect(source).not.toMatch(/import\s*\{[^}]*readStorageFresh[^}]*\}\s*from/);
  });

  it("读侧挂 HUB_CACHE_TAG，站点配置写成功后立即过期同一标签", () => {
    expect(overlayFile("src/lib/github.ts")).toContain("tags: [HUB_CACHE_TAG]");
    // 必须是 expire: 0（立即过期）。Next 16 带 profile 的 'max' 是 SWR：
    // 实测保存 logo 后第一次刷新仍是旧图，不符合「保存后刷新即见新值」。
    const route = overlayFile("src/app/api/site/route.ts");
    expect(route).toContain("revalidateTag(HUB_CACHE_TAG, { expire: 0 })");
    expect(route).not.toContain("revalidateTag(HUB_CACHE_TAG, 'max')");
  });
});
