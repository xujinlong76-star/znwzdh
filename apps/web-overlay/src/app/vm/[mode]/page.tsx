import { VIEW_MODE_IDS, normalizeCardDisplayMode } from "@/lib/modular/card-display-modes";

/**
 * 展示模式预渲染变体（Zero-CLS 的 ISR 形态），轻量版（W8-02，2026-11-30）。
 *
 * `src/proxy.ts` 在 `/` 读到 `nav_view_mode` Cookie 命中非 standard 合法模式时，
 * 把请求透明重写到这里对应 `/vm/[mode]` 变体——构建期已按 revalidate=60 预渲染，
 * 服务端直接吐该模式的完整 HTML，客户端水合零跳变（Zero-CLS）。
 *
 * 为什么不放 `app/page.tsx` 里读 Cookie：await cookies() 会把首页整条路由动态化，
 * `/` 落成 ƒ、revalidate=60 静默作废（check-isr-routes.mjs 的 ISR 门禁直接红），
 * 且 3.1MB navigation.json 快照超 Data Cache 2MB 上限未缓存时每次请求都要重取。
 * 变体形态让「按 Cookie 出模式 HTML」与「首页 ISR」两份契约同时成立。
 *
 * 2026-11-30 拆分：此前这里直接重导出首页 default，与首页共用
 * 同一份页面实现、同一份客户端 chunk（预算文件里两者同值 1,486,848 B）。
 * 现在变体渲染独立的轻量客户端树（`VmLightContent`：站卡网格 + 搜索入口 +
 * 模式切换），取数仍与首页同源（`lib/server/home-data`），但不取影院海报、
 * 插件精选、今日徽章——变体不渲染影院区、精选区与今日中心，取了也是浪费。
 * 注意：这里绝不能 import 首页 page.tsx——它静态 import `NavigationContent`，
 * 一旦进变体路由的模块图，变体 chunk 又与首页同量，拆分等于没拆。
 */
import type { Metadata } from "next";
import { VmLightContent } from "@/components/vm-light-content";
import { getData, getHomeSeo, homeCardsPerGroup, homeInitialSsrCategories, loadDirectoryLinks } from "@/lib/server/home-data";

/**
 * 标题与首页同源（route-titles 守卫要求每个路由有**可见的**标题来源）：
 * 与首页共用同一份 `getHomeSeo` 搜索口径合成，title/description 都是运行时字段。
 */
export async function generateMetadata(): Promise<Metadata> {
  const seo = await getHomeSeo();
  return {
    title: seo.title,
    description: seo.description,
  };
}

/** 与 `/` 同款 ISR 节拍；变体快照同样 60s 自愈。 */
export const revalidate = 60;

/** 只允许 10 个非 standard 规范模式；非法值直接 404（不兜底动态渲染）。 */
export const dynamicParams = false;

export function generateStaticParams() {
  return VIEW_MODE_IDS.filter((mode) => mode !== "standard").map((mode) => ({ mode }));
}

export default async function VmLightPage({ params }: { params?: Promise<{ mode?: string }> }) {
  const initialCardDisplayMode = normalizeCardDisplayMode((await params)?.mode);
  const [{ navigationData, siteData }, directoryLinks] = await Promise.all([
    getData(),
    loadDirectoryLinks(),
  ]);
  return (
    <VmLightContent
      navigationData={navigationData}
      siteData={siteData}
      directoryLinks={directoryLinks}
      cardsPerGroup={homeCardsPerGroup()}
      initialCategoryLimit={homeInitialSsrCategories()}
      initialCardDisplayMode={initialCardDisplayMode}
    />
  );
}
