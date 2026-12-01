'use client'

import { FolderPlus, ArrowRightLeft, EyeOff, X, CheckSquare } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/new-york/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useDiySelectedItems } from '@/lib/modular/use-home-diy'

export interface DiyBatchActionBarProps {
  selectedCount?: number
  categories: Array<{ id: string; title: string }>
  onPackToFolder: () => void
  onMoveToCategory: (targetCategoryId: string) => void
  onHideSelected: () => void
  onClearSelection: () => void
}

/**
 * Phase 3 模块 C：DIY 多选上下文批处理浮条（悬停在底部 DIY 工具栏上方）。
 * 自主细粒度订阅 useDiySelectedItems，避免多选变化触发外层 NavigationContent 重渲染。
 */
export function DiyBatchActionBar({
  selectedCount: propSelectedCount,
  categories,
  onPackToFolder,
  onMoveToCategory,
  onHideSelected,
  onClearSelection,
}: DiyBatchActionBarProps) {
  const storeSelectedItems = useDiySelectedItems()
  const selectedCount = propSelectedCount ?? storeSelectedItems.length
  if (selectedCount <= 0) return null

  return (
    <div
      data-testid="batch-toolbar"
      data-count={selectedCount}
      data-diy-batch-bar="true"
      role="toolbar"
      aria-label="已选卡片批量操作"
      className={cn(
        'fixed left-1/2 -translate-x-1/2 z-[52] pointer-events-auto',
        'bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px)+4.75rem)] sm:bottom-[5.1rem]',
        'max-w-[94vw] rounded-2xl border border-primary/40 bg-popover/98 px-2.5 py-1.5 shadow-xl',
        'flex flex-wrap items-center gap-1.5 animate-in fade-in slide-in-from-bottom-2 duration-150',
      )}
    >
      <span
        data-testid="diy-batch-count"
        className="inline-flex items-center gap-1.5 rounded-xl bg-primary/12 px-2.5 py-1 text-xs font-bold text-primary"
      >
        <CheckSquare className="h-3.5 w-3.5" />
        <span>已选 {selectedCount} 项</span>
      </span>

      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="batch-btn-pack-folder"
        disabled={selectedCount < 2}
        onClick={onPackToFolder}
        className="h-8 rounded-xl px-2.5 text-xs gap-1.5 border-border/70 hover:border-primary/50"
        title={selectedCount < 2 ? '至少选中 2 张卡片才能打包为文件夹' : '将所选卡片打包为微型文件夹'}
      >
        <FolderPlus className="h-3.5 w-3.5 text-primary" />
        <span>打包为文件夹</span>
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="batch-btn-move"
            className="h-8 rounded-xl px-2.5 text-xs gap-1.5 border-border/70 hover:border-primary/50"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-category" />
            <span>批量移至分类…</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="max-h-64 w-52 overflow-y-auto p-1">
          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            选择目标分类（支持一键 Ctrl+Z 撤回）
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {categories.map((cat) => (
            <DropdownMenuItem
              key={cat.id}
              data-testid={`batch-move-target-${cat.id}`}
              onClick={() => onMoveToCategory(cat.id)}
              className="cursor-pointer text-xs"
            >
              <span className="truncate">{cat.title}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="batch-btn-hide"
        onClick={onHideSelected}
        className="h-8 rounded-xl px-2.5 text-xs gap-1.5 border-destructive/30 text-destructive-text hover:bg-destructive/15"
      >
        <EyeOff className="h-3.5 w-3.5" />
        <span>批量隐藏</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="batch-btn-clear"
        onClick={onClearSelection}
        className="h-8 rounded-xl px-2 text-xs gap-1 text-muted-foreground hover:text-foreground"
        title="取消全选 (Esc)"
      >
        <X className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">取消全选</span>
      </Button>
    </div>
  )
}
