"use client";

/**
 * 展示模式变体局部错误边界：与首页共用主体，崩溃时留在壳内可重试，
 * 统一走 components/route-error.tsx（文案与全局 error.tsx 共用一套口径）。
 *
 * 为什么不在顶层静态 import RouteError（W330）：
 * `/vm/[mode]` 与 `/` 是同一份 page.tsx 的同源重导出，首屏预算同值（1,486,848 B）。
 * 但错误边界是**只在该路由崩溃时**才需要渲染的代码：静态引用会让 RouteError
 * 整条组件树（图标 / 按钮 / 文案判定）进入本路由的首屏 client reference 集合，
 * 实测多带 7,304 B，把这条路由顶出预算（`/` 余量只有 4,601 B，故只有它越线）。
 * 改成渲染期按需 import 后，这段代码只在真的崩溃时才下载，首屏与 `/` 同量。
 *
 * 为什么自己管加载态、不用 next/dynamic 或 React.lazy：
 * 这两条都在渲染期同步抛——chunk 拉不到时异常直接冒给上层边界，用户连错误卡都
 * 看不到就被踢出站内外壳。这里在 effect 里 import + 状态，失败只落到本文件的
 * 兜底卡，「重试」语义仍然可用。
 *
 * 加载/失败兜底卡必须自己带 main#main-content 地标：页面自己的 main 已被本边界
 * 整体替换，「跳到主内容」的跳过链接不能指向一个不存在的锚点。
 */
import { useEffect, useState } from "react";
import type { ComponentType } from "react";

type RouteErrorComponent = ComponentType<{
  error: Error & { digest?: string };
  reset: () => void;
  scope?: string;
}>;

/**
 * 展示模式变体错误边界：懒加载错误卡，拉不到时停在兜底卡。
 *
 * @param error 捕获到的错误（含 digest）
 * @param reset Next.js 提供的重试回调
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [RouteError, setRouteError] = useState<RouteErrorComponent | null>(null);

  useEffect(() => {
    let alive = true;
    import("@/components/route-error")
      .then((m) => {
        // 存组件本身而不是调用结果：这里只标注「拿到了」，真正的渲染在下面
        if (alive) setRouteError(() => m.RouteError);
      })
      .catch(() => {
        // 错误卡代码拉不到（离线 / 资源过期）：停在兜底卡，不把异常再抛给上层边界
      });
    return () => {
      alive = false;
    };
  }, []);

  if (RouteError) {
    return <RouteError error={error} reset={reset} scope="展示模式变体" />;
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="container mx-auto px-4 py-16 max-w-xl outline-none"
    >
      <div
        role="alert"
        aria-labelledby="route-error-pending-title"
        className="rounded-2xl border border-destructive/25 bg-destructive/5 p-6 space-y-4 text-center"
      >
        <div className="space-y-1">
          <h2 id="route-error-pending-title" className="text-base font-semibold">
            展示模式变体加载失败
          </h2>
          <p className="text-sm text-muted-foreground">错误详情暂时没能取到，可以重试。</p>
        </div>
        {error?.digest && (
          <p className="text-[11px] font-mono text-muted-foreground">诊断编号：{error.digest}</p>
        )}
        <div className="flex items-center justify-center pt-1">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-11 items-center justify-center rounded-md border border-primary/20 bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            重试
          </button>
        </div>
      </div>
    </main>
  );
}
