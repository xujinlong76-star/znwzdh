"use client";

import dynamic from "next/dynamic";

/**
 * 展示模式变体局部错误边界：与首页共用主体，崩溃时留在壳内可重试，
 * 统一走 components/route-error.tsx（文案与全局 error.tsx 共用一套口径）。
 *
 * RouteError 改动态加载：错误界面只在崩溃时才渲染，把它静态拉进 /vm/[mode]
 * 首屏 JS 等于让每位访客为「可能发生的错误」预付约 7KB（2026-12-02 实测
 * /vm/[mode] 首屏预算超限的全部增量正来自这条 chunk）。动态 chunk 在错误
 * 发生时才下载；下载间隙先出下面这份极简兜底（保留 main 地标与重试按钮，
 * 与 RouteError 同口径的最低可用形态），chunk 到达后无缝替换为完整界面。
 */
const RouteError = dynamic(
  () => import("@/components/route-error").then((m) => m.RouteError),
  {
    ssr: false,
    loading: () => (
      <main id="main-content" tabIndex={-1} className="container mx-auto px-4 py-16 max-w-xl outline-none">
        <div role="alert" className="rounded-2xl border border-destructive/25 bg-destructive/5 p-6 space-y-4 text-center">
          <p className="text-sm font-medium">展示模式变体加载失败</p>
          <p className="text-sm text-muted-foreground">正在准备恢复界面…</p>
        </div>
      </main>
    ),
  },
);

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError error={error} reset={reset} scope="展示模式变体" />;
}
