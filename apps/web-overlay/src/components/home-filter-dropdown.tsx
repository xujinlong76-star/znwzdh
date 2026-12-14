'use client'

/**
 * 极简首页统一筛选下拉（网络访问模式 + 避坑属性筛选合一）。
 *
 * 设计原则（渐进披露 + 状态显性化）：
 *   - 默认未筛选态：仅呈现 1 枚极简「筛选 ▾」胶囊，零多余横条占屏，同时清晰告知用户具备筛选能力；
 *   - 筛选激活态：胶囊自动切为主色/直连绿并展示当前摘要（如「仅直连 ▾」「开源/免费 ▾」「筛选 · 2 ▾」）；
 *   - 展开菜单内支持连续多选不自动关窗（e.preventDefault），底部提供一键重置。
 */
import { Check, ChevronDown, Globe, RotateCcw, ShieldCheck, SlidersHorizontal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/new-york/ui/dropdown-menu'
import { useNetworkMode } from '@/lib/network-mode'
import { DECISION_FILTER_OPTIONS } from '@/lib/site-decision-badges'
import { useHomeDecisionFilters } from '@/lib/home-decision-filter-store'
import { cn } from '@/lib/utils'

interface HomeFilterDropdownProps {
  compact?: boolean
  className?: string
}

export function HomeFilterDropdown({ compact = false, className }: HomeFilterDropdownProps) {
  const { isCnDirectOnly, toggleMode, setMode } = useNetworkMode()
  const { filters, toggleFilter, resetFilters, activeCount } = useHomeDecisionFilters()

  const totalActive = activeCount + (isCnDirectOnly ? 1 : 0)
  const singleContentOpt =
    !isCnDirectOnly && activeCount === 1
      ? DECISION_FILTER_OPTIONS.find((o) => filters[o.key]) ?? null
      : null

  const triggerLabel =
    totalActive === 0
      ? '筛选'
      : isCnDirectOnly && activeCount === 0
        ? '仅直连'
        : singleContentOpt
          ? singleContentOpt.shortLabel
          : `筛选 · ${totalActive}`

  const handleResetAll = () => {
    resetFilters()
    if (isCnDirectOnly) setMode('all')
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="home-filter-dropdown-trigger"
          aria-label={totalActive > 0 ? `筛选条件（已启用 ${totalActive} 项）` : '打开网络与避坑筛选菜单'}
          title={
            totalActive > 0
              ? `当前已启用 ${totalActive} 项筛选（点击调整或重置）`
              : '筛选：国内直连 / 开源免费 / 免登录 / 原生中文'
          }
          className={cn(
            'inline-flex h-8 pointer-coarse:h-11 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer shrink-0 select-none',
            isCnDirectOnly
              ? 'border-success/40 bg-success/10 text-success-foreground hover:bg-success/15'
              : totalActive > 0
                ? 'border-primary/40 bg-primary/10 text-primary hover:bg-primary/15'
                : 'border-border/70 bg-background/80 text-muted-foreground hover:border-primary/40 hover:text-foreground',
            className,
          )}
        >
          {isCnDirectOnly ? (
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className={compact ? 'whitespace-nowrap' : 'whitespace-nowrap'}>
            {triggerLabel}
          </span>
          <ChevronDown className="h-3 w-3 opacity-60 shrink-0" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        data-testid="home-filter-dropdown-menu"
        className="w-64 p-1.5 bg-popover text-popover-foreground border border-border shadow-xl text-xs"
      >
        <DropdownMenuLabel className="px-2 py-1 text-[11px] font-semibold text-muted-foreground flex items-center justify-between">
          <span>网络访问模式</span>
          <span className="font-normal text-[10px]">{isCnDirectOnly ? '已开启直连' : '全部可见'}</span>
        </DropdownMenuLabel>
        <DropdownMenuItem
          onSelect={(e) => {
            e.preventDefault()
            toggleMode()
          }}
          role="menuitemcheckbox"
          aria-checked={isCnDirectOnly}
          data-testid="network-mode-toggle"
          className="flex items-start justify-between gap-2 px-2 py-2 rounded-md cursor-pointer hover:bg-accent"
        >
          <div className="flex items-start gap-2 min-w-0">
            {isCnDirectOnly ? (
              <ShieldCheck className="h-4 w-4 text-success-foreground shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <Globe className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <div className="font-medium text-foreground">仅国内直连</div>
              <div className="text-[10px] text-muted-foreground leading-snug mt-0.5">
                隐藏需海外代理的网站，搜索自动推国内平替
              </div>
            </div>
          </div>
          <span
            aria-hidden="true"
            className={cn(
              'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors',
              isCnDirectOnly
                ? 'border-success bg-success text-success-foreground'
                : 'border-border-strong bg-background',
            )}
          >
            {isCnDirectOnly && <Check className="h-3 w-3" strokeWidth={3} />}
          </span>
        </DropdownMenuItem>

        <DropdownMenuSeparator className="my-1.5" />

        <DropdownMenuLabel className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
          站点属性筛选（可多选）
        </DropdownMenuLabel>
        {DECISION_FILTER_OPTIONS.map((opt) => {
          const active = filters[opt.key]
          return (
            <DropdownMenuItem
              key={opt.key}
              onSelect={(e) => {
                e.preventDefault()
                toggleFilter(opt.key)
              }}
              role="menuitemcheckbox"
              aria-checked={active}
              className="flex items-start justify-between gap-2 px-2 py-1.5 rounded-md cursor-pointer hover:bg-accent"
            >
              <div className="min-w-0 pr-1">
                <div className="font-medium text-foreground">{opt.label}</div>
                <div className="text-[10px] text-muted-foreground leading-snug">{opt.hint}</div>
              </div>
              <span
                aria-hidden="true"
                className={cn(
                  'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border-strong bg-background',
                )}
              >
                {active && <Check className="h-3 w-3" strokeWidth={3} />}
              </span>
            </DropdownMenuItem>
          )
        })}

        {totalActive > 0 && (
          <>
            <DropdownMenuSeparator className="my-1.5" />
            <DropdownMenuItem
              onSelect={() => handleResetAll()}
              className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>重置全部筛选</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
