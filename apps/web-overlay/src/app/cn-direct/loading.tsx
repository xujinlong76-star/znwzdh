import { RouteSkeleton } from "@/components/route-skeleton";

/**
 * 路由级骨架屏：服务端渲染期间立即出占位，避免切页白屏。
 * 国内直连承接页是工具卡片列表，形状接近 grid 形态。
 */
export default function Loading() {
  return <RouteSkeleton variant="grid" count={6} />;
}
