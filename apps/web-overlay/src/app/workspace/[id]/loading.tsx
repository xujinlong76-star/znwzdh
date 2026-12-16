import { RouteSkeleton } from "@/components/route-skeleton";

/**
 * 工作台页级骨架屏：复用统一的 RouteSkeleton。
 */
export default function Loading() {
  return <RouteSkeleton variant="grid" count={9} />;
}
