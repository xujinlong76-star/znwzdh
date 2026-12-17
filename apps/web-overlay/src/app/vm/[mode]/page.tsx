import { VIEW_MODE_IDS } from "@/lib/modular/card-display-modes";

/**
 * 展示模式预渲染变体（Zero-CLS 的 ISR 形态）。
 *
 * `src/proxy.ts` 在 `/` 读到 `nav_view_mode` Cookie 命中非 standard 合法模式时，
 * 把请求透明重写到这里对应 `/vm/[mode]` 变体——构建期已按 revalidate=60 预渲染，
 * 服务端直接吐该模式的完整 HTML，客户端水合零跳变（Zero-CLS）。
 *
 * 为什么不放 `app/page.tsx` 里读 Cookie：await cookies() 会把首页整条路由动态化，
 * `/` 落成 ƒ、revalidate=60 静默作废（check-isr-routes.mjs 的 ISR 门禁直接红），
 * 且 3.1MB navigation.json 快照超 Data Cache 2MB 上限未缓存时每次请求都要重取。
 * 变体形态让「按 Cookie 出模式 HTML」与「首页 ISR」两份契约同时成立：
 * - 页面实现只有 `app/page.tsx` 一份（default/generateMetadata 从这里重导出）；
 * - `initialCardDisplayMode` 取路由参数，standard 变体就是 `/` 本页。
 */
import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import HomePage, { generateMetadata as homeGenerateMetadata } from "../../page";

/**
 * 非法模式守卫（Cache Components 下 dynamicParams 不受支持，原
 * `dynamicParams = false` 的路由层 404 改由页面内承担）：
 * params 在 Suspense 内 await，未列举路径先出壳再流式判定；
 * GSP 列举的 6 个合法模式照常预渲染，行为与迁移前一致。
 */
async function VmModeGuard({ params }: { params: Promise<{ mode: string }> }) {
  const { mode } = await params;
  if (!VIEW_MODE_IDS.includes(mode as (typeof VIEW_MODE_IDS)[number]) || mode === "standard") {
    notFound();
  }
  return <HomePage params={Promise.resolve({ mode })} />;
}

export default function VmPage({ params }: { params: Promise<{ mode: string }> }) {
  return (
    <Suspense fallback={null}>
      <VmModeGuard params={params} />
    </Suspense>
  );
}

/**
 * 标题与首页同源（route-titles 守卫要求每个路由有**可见的**标题来源，
 * 重导出 generateMetadata 它扫不到）：显式包装一层，
 * 返回对象的 title/description 都是运行时字段（站点配置决定）。
 */
export async function generateMetadata(): Promise<Metadata> {
  const base = await homeGenerateMetadata();
  return {
    title: base.title,
    description: base.description,
    // 变体是首页的展示模式副本（#844，2026-12-17）：canonical 恒回指 `/`
    // 收敛权重。此前只透传 title/description，/vm/* 可被直达抓取成
    // 首页近重复页。**不加 noindex**：本变体经 proxy 透明重写服务于
    // 带 Cookie 的 `/` 请求，noindex 会随 HTML 落到首页 URL 上；
    // 爬虫无 Cookie 只见标准首页，canonical 已足够归一。
    alternates: { canonical: "/" },
  };
}

/** 与 `/` 同款 ISR 节拍；变体快照同样 60s 自愈。 */
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/** 只允许 6 个非 standard 规范模式；非法值直接 404（不兜底动态渲染）。 */
// Cache Components：dynamicParams 不受支持已移除，非法参数由页面内 notFound 守卫承担。

// 展示模式变体静态参数：除 standard 外各模式预渲染。
export function generateStaticParams() {
  return VIEW_MODE_IDS.filter((mode) => mode !== "standard").map((mode) => ({ mode }));
}
