import { RouteSkeleton } from "@/components/route-skeleton";

/** 路由级骨架屏：英文入口 /en 用 list 形态占位（2026-12-29 C 组补齐，慢网不白屏） */
export default function Loading() {
  return <RouteSkeleton variant="list" count={4} />;
}
