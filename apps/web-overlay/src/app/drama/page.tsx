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
import { hubGet } from "@/lib/server/hub";
import { pageShareMetadata } from "@/lib/seo/metadata";
import {
  projectDramaUnifiedInitial,
  type DramaUnifiedResponse,
} from "@/lib/drama-unified";
import { JsonLd } from "@/components/json-ld";
import { configuredSiteOrigin } from "@/lib/seo/origin";
import { itemListLd } from "@/lib/seo/json-ld";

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
  // 中枢文档非空但观众入口为 0 / 只剩 creators（分类结构漂移、短剧段
  // 缺失、平台 id 已变，2026-12-12 手机端实测）：与「读不到」同等对待，
  // 回退构建期基线收集——宁可展示基线平台，也不要整区空白或
  // 「0 个短剧平台入口」。基线本身不比现结果更好时保留现结果。
  if (
    (sites.length === 0 || sites.every((s) => s.group === "creators")) &&
    navigationItems !== baselineNavigation.navigationItems
  ) {
    const baselineSites = collectDramaSites(baselineNavigation.navigationItems);
    if (sites.length === 0 || baselineSites.some((s) => s.group !== "creators")) {
      return { sites: baselineSites };
    }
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
  const description =
    `短剧平台入口与热门剧追剧清单：红果、抖音、快手等 ${audienceCount} 个平台；部分平台的短剧只在 App 内播。`;
  return {
    title: "短剧专区",
    description,
    alternates: { canonical: "/drama" },
    // 观众入口为 0（导航结构漂移/基线亦空）时页面只剩空壳与
    // 「0 个平台」描述：noindex,follow 不收录（与 /scenes、/tags、
    // /category 空壳同口径）；入口恢复后自动回到可索引。
    ...(audienceCount === 0
      ? { robots: { index: false, follow: true } }
      : {}),
    ...(await pageShareMetadata({
      url: "/drama",
      title: "短剧专区",
      description,
    })),
  };
}

/**
 * 短剧专区页：短剧平台入口与热门剧清单。
 * 数据来自 getDramaData。
 */
export default async function DramaPage() {
  const { sites } = await getDramaData();
  // SSR 预取统一快照（每日快照，缓存 300s）：首屏真渲染热门剧，
  // 不再只出 39KB 空壳等客户端。取不到为 null，客户端再取/诚实空态，
  // 不拿假骨架或旧基线冒充当日数据。
  const unifiedSnapshot = await hubGet<DramaUnifiedResponse>(
    "/api/drama/unified",
    300,
  ).catch(() => { /* 快照取不到可吞：客户端再取/诚实空态，不冒充当日数据 */ return null; });
  // 首屏只下发投影（剥零消费/可回落字段，见 projectDramaUnifiedInitial）
  const initialUnified = unifiedSnapshot
    ? projectDramaUnifiedInitial(unifiedSnapshot)
    : null;
  // ItemList 只列观众入口（与 generateMetadata 平台数同口径，创作者入口
  // 不混入）；origin 只认配置口径（NAVHUB_SITE_URL，生产为 www），
  // 缺失/空榜不输出空清单；不读请求头取 origin，避免拖成动态渲染。
  const origin = configuredSiteOrigin();
  const audienceSites = sites.filter((s) => s.group !== "creators");
  return (
    <>
      {origin && audienceSites.length > 0 ? (
        <JsonLd
          data={itemListLd(
            origin,
            audienceSites.map((s) => ({ id: s.id, title: s.title })),
            "短剧平台",
          )}
        />
      ) : null}
      <Container className="pt-4 sm:pt-6">
        <Breadcrumbs
          // 空观众入口降级壳（metadata 已 noindex）同步关闭面包屑
          // BreadcrumbList，不给不进索引的空壳留结构化数据（仿 /scenes）。
          jsonLd={audienceSites.length > 0}
          items={[
            { label: "首页", path: "/" },
            { label: "短剧专区", path: "/drama" },
          ]}
        />
      </Container>
      <main id="main-content">
        <DramaContentLazy sites={sites} initialUnified={initialUnified} />
      </main>
      <Container>
        <Footer />
      </Container>
    </>
  );
}
