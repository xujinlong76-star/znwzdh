'use client'

import { cn } from '@/lib/utils'

/**
 * navigation-card 支持件（棘轮真提取，2026-12-25 fixall）：
 * 「只看失效」开关与空态文案自 navigation-card.tsx 原样移出，
 * navigation-card.tsx 以 re-export 保原导入面，行为不变。
 */

/**
 * 「只看失效」开关（03 §7，show-failing-only）：默认关闭，只在用户主动
 * 打开时生效；开关状态不进 URL、不持久化（纯视图筛选，刷新即复位）。
 * 列表方持有 `checked` 状态、把 `showFailingOnly` 透传给每张卡片；
 * 开关打开且无失败时，列表方显示空态文案 `ALL_SITES_ACCESSIBLE_EMPTY_TEXT`。
 */
export function FailingOnlyToggle({
  checked,
  onChange,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  "use memo"
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="只看失效站点"
      title="只显示巡检异常的站点"
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background/60 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
    >
      <span
        aria-hidden="true"
        className={cn('h-2 w-2 rounded-full', checked ? 'bg-rose-500' : 'bg-muted-foreground/50')}
      />
      <span>只看失效</span>
    </button>
  )
}

/** 「只看失效」开关打开且无失败时的空态文案（03 §7）。 */
export const ALL_SITES_ACCESSIBLE_EMPTY_TEXT = '全部站点均可访问'
