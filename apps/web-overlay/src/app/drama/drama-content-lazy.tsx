"use client";

import dynamic from "next/dynamic";
import type { DramaSite } from "@/lib/drama-sites";
import type { DramaUnifiedResponse } from "@/lib/drama-unified";

/**
 * /drama 客户端岛：DramaContent 含互动（关注按钮、弹窗菜单），
 * 用 next/dynamic 切出异步 chunk。SSR 预取的统一快照经 initialUnified
 * 直达首屏（真内容）；chunk 未到时只出诚实说明 + 服务端已知的真实
 * 平台名，不渲染假骨架卡片冒充内容（成熟度线5：SSR 空壳根治）。
 */
const DramaContent = dynamic(
  () => import("@/components/drama-content").then((m) => m.DramaContent),
  {
    loading: () => (
      <div className="mx-auto w-full max-w-7xl px-4 py-8" aria-busy="true">
        <p className="text-sm text-muted-foreground">正在加载短剧专区…</p>
      </div>
    ),
  },
);

/** 短剧内容懒加载包装：实际内容在 DramaContent，首屏带 SSR 快照。 */
export function DramaContentLazy({
  sites,
  initialUnified,
}: {
  sites: DramaSite[];
  initialUnified?: DramaUnifiedResponse | null;
}) {
  return <DramaContent sites={sites} initialUnified={initialUnified} />;
}
