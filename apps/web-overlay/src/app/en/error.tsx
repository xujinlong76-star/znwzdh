"use client";

import { RouteError } from "@/components/route-error";

/** 局部错误边界：/en 崩溃只替换内容区，保留站内外壳（2026-12-29 C 组补齐） */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError error={error} reset={reset} scope="English page" />;
}
