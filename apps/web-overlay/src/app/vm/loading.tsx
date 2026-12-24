import { RouteSkeleton } from "@/components/route-skeleton";

/**
 * 展示模式变体路由骨架屏：服务端渲染期间立即出占位，避免切页白屏。
 * 形状与真实首页同构（home 形态，见 components/route-skeleton.tsx）；
 * 与首页页内 Suspense 的 fallback 同形，两处不双闪。
 */
export default function Loading() {
  return <RouteSkeleton variant="home" />;
}
