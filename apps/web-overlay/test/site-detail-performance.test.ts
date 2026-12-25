import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 站点详情性能守卫（2026-10-22）。
 *
 * 详情页是 sitemap 里数量最多的一族（千级）：每个请求四路取数
 * （详情 + 同分类 + 分类表 + 计数），不缓存就会被爬虫反复打穿。
 * 这里锁住三条口径：
 *   1. 页面与首屏取数同为 60s 增量缓存，HTML 命中后不再重新渲染；
 *   2. 不得恢复 loading.tsx——骨架屏边界会让 notFound() 变成流式 200；
 *   3. 图标类图片必须带显式尺寸 + 异步解码，避免列表页布局抖动。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayPath(rel: string): string | null {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  return (
    candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p)) ?? null
  );
}

function overlayFile(rel: string): string {
  const path = overlayPath(rel);
  if (!path) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(path, "utf8");
}

describe("站点详情性能", () => {
  it("详情页数据层 60s 缓存，首屏取数与缓存窗口一致", () => {
    // Cache Components：段级 revalidate 已移除，60s 缓存由 hubGetProbe 的
    // fetch 级 TTL 承担；未缓存段在请求时流式补齐。
    const page = overlayFile("src/app/site/[id]/page.tsx");
    expect(page).not.toContain("export const revalidate");
    expect(page).toContain("hubGetProbeWithRetry<HubSite>('/api/sites/'");
    // #496：探针 revalidate 0→60——'use cache' 内探针 fetch 不进 Data Cache
    // 会被 Cache Components 判为运行时数据，整页永不进 ISR 缓存（线上抽查 no-store）。
    // 60s 与 ok/miss 档 cacheLife 一致。
    // 2026-12-26 详情 SSR 壳化修复：探针改 hubGetProbeWithRetry 并加
    // timeoutMs=4000 race 界定，断言随新行为更新（60s 档不变、界定新增）。
    expect(page).toMatch(/encodeURIComponent\(safeId\),\s*60,\s*4000\)/);
  });

  it("动态段提供非空 generateStaticParams（Cache Components 下空数组报错）", () => {
    const page = overlayFile("src/app/site/[id]/page.tsx");
    expect(page).toMatch(/export async function generateStaticParams\(\)/);
    expect(page).not.toMatch(/generateStaticParams\(\)\s*\{\s*return \[\]/);
  });

  it("详情页没有 loading.tsx（否则软 404 会退化成 200）", () => {
    expect(overlayPath("src/app/loading.tsx")).toBeNull();
    expect(overlayPath("src/app/site/[id]/loading.tsx")).toBeNull();
  });

  it("SiteFavicon 图片具备懒加载、异步解码与显式尺寸", () => {
    const favicon = overlayFile("src/components/site-favicon.tsx");
    expect(favicon).toContain('loading="lazy"');
    expect(favicon).toContain('decoding="async"');
    expect(favicon).toContain("width={24}");
    expect(favicon).toContain("height={24}");
  });

  it("搜索下拉与插件详情图标补齐显式尺寸", () => {
    const searchBar = overlayFile("src/components/search-bar.tsx");
    const sized = searchBar.match(/width=\{32\}[\s\S]{0,40}height=\{32\}/g) ?? [];
    expect(sized.length).toBe(2);

    const pluginDetail = ["plugin-detail-view.tsx", "detail-tab-panels.tsx", "detail-modals.tsx"]
      .map((f) => overlayFile(`src/app/marketplace/[slug]/${f}`))
      .join(String.fromCharCode(10));
    expect(pluginDetail).toContain("width={16}");
    expect(pluginDetail).toContain("height={16}");
  });
});
