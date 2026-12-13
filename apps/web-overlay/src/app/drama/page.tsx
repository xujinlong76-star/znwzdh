/**
 * 短剧专区 (/drama)：独立专区页。
 * 骨架照抄 /videos：服务端组件取数 + 客户端岛交互 + revalidate = 60。
 * - 平台区：collectDramaSites (lib/drama-sites，已过滤 broken / disabled)。
 * - 剧目/榜单/日历区：客户端岛内拉 GET /api/drama/unified（统一 JSON，
 *   2026-11-30 短剧重构 P2-4）；热门剧 featured.json 不再是页面数据源。
 * 首屏“短剧影院”只是平台入口聚合 (海报是通用装饰图)，这里才是专区页。
 */
import { cache } from "react";
import { cacheLife, cacheTag } from "next/cache";
import type { Metadata } from "next";
import { DramaContentLazy } from "./drama-content-lazy";
import { collectDramaSites, type DramaSite } from "@/lib/drama-sites";
import { loadNavigationCatalog, repairCatalogWithDoc } from "@/lib/navigation-catalog-read";
import { HUB_CACHE_TAG } from "@/lib/server/hub-cache";
import { pageShareMetadata } from "@/lib/seo/metadata";
import { HUB_KEYWORDS } from "@/lib/seo/keywords";
import { configuredSiteOrigin } from "@/lib/seo/origin";
import { breadcrumbLd, collectionPageLd } from "@/lib/seo/json-ld";
import { JsonLd } from "@/components/json-ld";
import baselineNavigation from "@/navsphere/content/navigation.json";

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（use cache 60s + 分片读）。

export interface DramaPageData {
  sites: DramaSite[];
}

async function loadDramaDataCached(): Promise<DramaPageData> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 60, expire: 600 });
  cacheTag(HUB_CACHE_TAG);
  let navigationItems: unknown = baselineNavigation.navigationItems;
  try {
    // 性能优化（2026-12-13）：改走分片读 + 缺根补齐，避免直读 3.2MB 整包 navigation.json 撞碎 Next Data Cache 2MB 上限。
    const loaded = await loadNavigationCatalog({ fresh: true });
    const repaired = await repairCatalogWithDoc(loaded);
    if (Array.isArray(repaired.data?.navigationItems)) {
      navigationItems = repaired.data.navigationItems;
    }
  } catch {
    // Hub 读不到时回退到构建期基线（与 /videos 的口径一致），页面不挂。
  }
  return {
    sites: collectDramaSites(navigationItems),
  };
}

const getDramaData = cache(async (): Promise<DramaPageData> => loadDramaDataCached());

/**
 * 短剧专区元数据：平台数取自 getDramaData 实际条数。
 */
export async function generateMetadata(): Promise<Metadata> {
  // 与页面同取数（React cache 去重，同一请求只读一次导航）：文案里的平台数
  // 跟随 collectDramaSites 的实际条数，补站不再让数字漂移（U-282/U-265）。
  // 只计观众入口（audience）：片方与创作者入口另有专区，不计入这里
  // （2026-11-30 短剧重构 P1-1，与 DramaContent 页头计数同口径）。
  const { sites } = await getDramaData();
  const audienceCount = sites.filter((s) => s.group !== "creators").length;
  const title = "热门短剧网站大全与追剧平台入口";
  const description = audienceCount > 0
    ? `短剧平台入口与热门剧追剧清单：红果、抖音、快手等 ${audienceCount} 个平台；部分平台的短剧只在 App 内播。`
    : "短剧平台入口与热门剧追剧清单：汇总红果、抖音、快手等主流短剧平台与每日更新榜单；部分平台的短剧只在 App 内播。";
  return {
    title: title,
    description: description,
    keywords: HUB_KEYWORDS.drama,
    alternates: { canonical: "/drama" },
    ...(await pageShareMetadata({ url: "/drama", title, description })),
  };
}

/**
 * 短剧专区页：短剧平台入口与热门剧清单。
 * 数据来自 getDramaData。
 */
export default async function DramaPage() {
  const { sites } = await getDramaData();
  const origin = configuredSiteOrigin();
  const audienceCount = sites.filter((s) => s.group !== "creators").length;
  const desc = audienceCount > 0
    ? `短剧平台入口与热门剧追剧清单：红果、抖音、快手等 ${audienceCount} 个平台。`
    : "短剧平台入口与热门剧追剧清单：汇总红果、抖音、快手等主流短剧平台与每日更新榜单。";
  return (
    <main id="main-content">
      {origin ? (
        <JsonLd
          data={[
            breadcrumbLd(origin, [
              { label: "首页", path: "/" },
              { label: "短剧专区", path: "/drama" },
            ]),
            collectionPageLd(origin, { name: "短剧专区", path: "/drama", description: desc }),
          ]}
        />
      ) : null}
      <DramaContentLazy sites={sites} />
    </main>
  );
}
