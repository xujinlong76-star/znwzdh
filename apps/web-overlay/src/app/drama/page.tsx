/**
 * 短剧专区 (/drama)：独立专区页。
 * 骨架照抄 /videos：服务端组件取数 + 客户端岛交互 + revalidate = 60。
 * - 平台区：collectDramaSites (lib/drama-sites，已过滤 broken / disabled)。
 * - 剧目/榜单/日历区：客户端岛内拉 GET /api/drama/unified（统一 JSON，
 *   2026-11-30 短剧重构 P2-4）；热门剧 featured.json 不再是页面数据源。
 * 首屏“短剧影院”只是平台入口聚合 (海报是通用装饰图)，这里才是专区页。
 */
import { cache } from "react";
import type { Metadata } from "next";
import { DramaContentLazy } from "./drama-content-lazy";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { Container } from "@/components/ui/container";
import { Footer } from "@/components/footer";
import { collectDramaSites, type DramaSite } from "@/lib/drama-sites";
import { getFileContent } from "@/lib/github";
import baselineNavigation from "@/navsphere/content/navigation.json";

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

const NAVIGATION_PATH = "src/navsphere/content/navigation.json";

export interface DramaPageData {
  sites: DramaSite[];
}

const getDramaData = cache(async (): Promise<DramaPageData> => {
  let navigationItems: unknown = baselineNavigation.navigationItems;
  try {
    const navRaw = (await getFileContent(NAVIGATION_PATH)) as unknown as {
      navigationItems?: unknown;
    };
    if (Array.isArray(navRaw?.navigationItems)) {
      navigationItems = navRaw.navigationItems;
    }
  } catch {
    // Hub 读不到时回退到构建期基线（与 /videos 的口径一致），页面不挂。
  }
  const sites = collectDramaSites(navigationItems);
  if (sites.length === 0 && navigationItems !== baselineNavigation.navigationItems) {
    // 中枢文档非空但算不出任何短剧入口（短剧段缺失/平台 id 已变）时回落
    // 构建期基线：基线里有完整短剧段，页面不该渲染「0 个短剧平台入口」
    // （2026-12-12 手机端实测）。与 getFileContent 的基线回落同一降级哲学。
    return { sites: collectDramaSites(baselineNavigation.navigationItems) };
  }
  return { sites };
});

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
  return {
    title: "短剧专区",
    description:
      `短剧平台入口与热门剧追剧清单：红果、抖音、快手等 ${audienceCount} 个平台；部分平台的短剧只在 App 内播。`,
  };
}

/**
 * 短剧专区页：短剧平台入口与热门剧清单。
 * 数据来自 getDramaData。
 */
export default async function DramaPage() {
  const { sites } = await getDramaData();
  return (
    <>
      <Container className="pt-4 sm:pt-6">
        <Breadcrumbs
          items={[
            { label: "首页", path: "/" },
            { label: "短剧专区", path: "/drama" },
          ]}
        />
      </Container>
      <main id="main-content">
        <DramaContentLazy sites={sites} />
      </main>
      <Container>
        <Footer />
      </Container>
    </>
  );
}
