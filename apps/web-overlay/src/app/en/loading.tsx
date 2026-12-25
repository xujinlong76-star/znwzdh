import { RouteSkeleton } from "@/components/route-skeleton";

/** 路由级骨架屏：英文入口静态文案页用 list 形态占位 */
export default function Loading() {
  return <RouteSkeleton variant="list" count={4} />;
}
