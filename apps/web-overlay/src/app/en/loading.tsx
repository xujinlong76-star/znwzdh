import { RouteSkeleton } from "@/components/route-skeleton";

/** 路由级骨架屏：静态文案页用 list 形态占位（与 about/privacy/terms 同款） */
export default function Loading() {
  return <RouteSkeleton variant="list" count={4} />;
}
