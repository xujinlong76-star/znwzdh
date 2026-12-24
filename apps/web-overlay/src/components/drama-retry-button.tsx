"use client";

/**
 * 短剧各区失败 / 空快照时的原地重试按钮（2026-12-10 58q8 巡检修复）。
 * onRetry 必须绑 useDramaData 的 reload（失效缓存 + 重发请求）；
 * 修复前各区只有「刷新页面再试」文案、没有按钮，用户点了没反应。
 */
export function DramaRetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <button
      type="button"
      onClick={onRetry}
      className="mt-3 inline-flex min-h-[44px] items-center rounded-full border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
    >
      重试
    </button>
  );
}
