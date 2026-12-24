'use client'

import React, { useState, useRef } from 'react'
import { useDraggable } from '@dnd-kit/react'
import { WIDGET_REGISTRY } from '@/lib/modular/registry'
import {
  X,
  Search,
  Plus,
  GripVertical,
  LayoutGrid,
  Sparkles,
  Clock,
  Wrench,
  TrendingUp,
  GitCompare,
  Zap,
  FileText,
  Activity,
  Bookmark,
  Folder,
  GitCommit,
  CloudSun,
  ExternalLink
} from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { useOverlayBehavior } from '@/components/ui/overlay'

interface ModuleLibraryModalProps {
  isOpen: boolean
  onClose: () => void
  onAddModule: (type: string) => void
}

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  Clock,
  Wrench,
  TrendingUp,
  GitCompare,
  Zap,
  FileText,
  Activity,
  Bookmark,
  Folder,
  Search,
  GitCommit,
  CloudSun,
  ExternalLink,
}

const CATEGORIES = [
  { id: 'all', label: '全部模块' },
  { id: 'efficiency', label: '⚡ 效率与启动' },
  { id: 'tools', label: '🛠️ 极客工具' },
  { id: 'analytics', label: '📊 趋势与分析' },
  { id: 'ai', label: '🤖 前沿与平替' },
  { id: 'content', label: '📝 内容与备忘' },
]

/**
 * 模块库条目（dnd-kit 拖拽源）：按住右上角手柄拖到画布上添加；
 * 点「添加」按钮仍是等价操作（WCAG 2.2 2.5.7 非拖拽替代）。
 * 本文件随 modular-canvas 一起进 ssr:false 动态 chunk，
 * 静态 import @dnd-kit/react 不影响任何首屏路由。
 * 拖拽源与画布落点（canvas-grid）共用 modular-canvas 里抬高的
 * DiyDragProvider；弹窗关闭时不渲染，手柄不会无 provider 调用。
 */
function ModuleLibraryItem({
  m,
  onAddModule,
  onClose,
}: {
  m: (typeof WIDGET_REGISTRY)[string]
  onAddModule: (type: string) => void
  onClose: () => void
}) {
  const Icon = (Object.hasOwn(ICON_MAP, m.icon) ? ICON_MAP[m.icon] : undefined) || Sparkles
  const { ref, handleRef, isDragging } = useDraggable({
    id: `palette:${m.type}`,
    data: { kind: 'palette-widget', widgetType: m.type, title: m.title },
  })
  return (
    <div
      ref={ref}
      className={`group relative p-3.5 rounded-xl border border-border/70 hover:border-primary/50 bg-card/70 hover:bg-card transition-all flex flex-col justify-between space-y-3 shadow-xs${isDragging ? ' opacity-60' : ''}`}
    >
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary group-hover:scale-105 transition-transform">
              <Icon className="w-3.5 h-3.5" />
            </div>
            <span className="font-semibold text-xs text-foreground">{m.title}</span>
          </div>
          <div className="flex items-center gap-1">
            {m.badge && (
              <span className="text-xs font-mono px-1.5 py-0.5 rounded-full bg-muted border font-medium text-muted-foreground">
                {m.badge}
              </span>
            )}
            <div
              ref={handleRef}
              title={`按住拖到画布上添加「${m.title}」`}
              className="flex items-center justify-center h-6 w-6 rounded-md cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors touch-none"
            >
              <GripVertical className="w-3.5 h-3.5" />
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed line-clamp-2">
          {m.description}
        </p>
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-border/40 text-xs text-muted-foreground gap-2">
        <span className="font-mono text-[11px] sm:text-xs truncate">
          默认跨度: {m.defaultColSpan}格宽 / {m.defaultRowSpan}格高
        </span>
        <Button
          size="sm"
          className="h-7 px-2.5 text-xs rounded-lg gap-1 shadow-xs shrink-0"
          onClick={() => {
            onAddModule(m.type)
            onClose()
          }}
        >
          <Plus className="w-3 h-3" />
          <span>添加</span>
        </Button>
      </div>
    </div>
  )
}

/**
 * 模块库弹窗：按分类与关键词搜索可添加的小组件，打开即聚焦搜索框。
 * @param isOpen 是否打开
 * @param onClose 关闭回调
 * @param onAddModule 添加模块回调
 * @returns 模块库弹窗；未打开时返回 null
 */
export function ModuleLibraryModal({ isOpen, onClose, onAddModule }: ModuleLibraryModalProps) {
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedCat, setSelectedCat] = useState('all')
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const { containerProps, scrim } = useOverlayBehavior({
    open: isOpen,
    onClose,
    // 名称指向可见标题，读屏打开时立刻知道进的是模块库
    ariaLabelledBy: 'navhub-module-library-modal-title',
    // 打开即聚焦搜索框：这个弹窗的主任务就是搜索（交给 hook，自己 focus 会被面板聚焦抢走）
    initialFocusRef: searchInputRef,
  })

  if (!isOpen) return null

  const modules = Object.values(WIDGET_REGISTRY).filter((m) => {
    const matchCat = selectedCat === 'all' || m.category === selectedCat
    const matchSearch =
      m.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
      m.description.toLowerCase().includes(searchTerm.toLowerCase())
    return matchCat && matchSearch
  })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4">
      {scrim}
      <div
        {...containerProps}
        className="relative w-full max-w-2xl bg-background border border-border/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85dvh] outline-none"
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-border/50 bg-muted/20">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
              <LayoutGrid className="w-4 h-4" />
            </div>
            <div>
              <h2 id="navhub-module-library-modal-title" className="text-base font-bold text-foreground">添加独立功能模块</h2>
              <p className="text-xs text-muted-foreground">从模块库选择并添加至你的自定义排版工作台</p>
            </div>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="关闭" title="关闭" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        {/* 检索与分类过滤器 */}
        <div className="p-3 sm:p-4 border-b border-border/40 space-y-3 bg-card/40">
          <div className="relative">
            <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              aria-label="搜索模块名称或核心功能描述"
              type="text"
              placeholder="搜索模块名称或核心功能描述..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full text-xs pl-9 pr-9 py-2 rounded-xl border border-border/70 bg-background outline-none focus:border-primary/50"
            />
            {searchTerm !== '' && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                aria-label="清空搜索"
                title="清空搜索"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-6 min-w-6 p-1 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer flex items-center justify-center"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar touch-pan-x pb-1 text-xs">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                onClick={() => setSelectedCat(cat.id)}
                className={`px-2.5 py-1 min-h-6 rounded-full whitespace-nowrap transition-colors text-xs font-medium ${
                  selectedCat === cat.id
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'bg-muted/40 hover:bg-muted text-muted-foreground hover:text-foreground'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {/* 模块列表卡片流 */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
          {modules.length === 0 ? (
            <div className="col-span-full py-10 text-center space-y-2 border border-dashed border-border/60 rounded-xl bg-muted/15">
              <div className="w-10 h-10 rounded-xl bg-muted/50 mx-auto flex items-center justify-center text-muted-foreground">
                <Search className="w-5 h-5" />
              </div>
              <p className="text-xs font-semibold text-foreground">
                {searchTerm.trim() !== ''
                  ? `没有找到匹配「${searchTerm.trim()}」的模块`
                  : '该分类下暂无模块'}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {searchTerm.trim() !== '' ? '换个关键词试试，或清空搜索查看全部模块。' : '换个分类看看，或清空搜索查看全部模块。'}
              </p>
              {(searchTerm.trim() !== '' || selectedCat !== 'all') && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-3 text-xs rounded-lg"
                  onClick={() => {
                    setSearchTerm('')
                    setSelectedCat('all')
                  }}
                >
                  清空搜索与分类筛选
                </Button>
              )}
            </div>
          ) : (
            modules.map((m) => (
              <ModuleLibraryItem key={m.type} m={m} onAddModule={onAddModule} onClose={onClose} />
            ))
          )}
        </div>

        {/* 底部信息提示 */}
        <div className="px-4 sm:px-6 py-2.5 bg-muted/30 border-t border-border/40 text-xs text-muted-foreground flex flex-wrap gap-1 items-center justify-between">
          <span>共 {modules.length} 个可用独立业务模块</span>
          <span className="font-mono">支持自由拖拽与双轴无级缩放</span>
        </div>
      </div>
    </div>
  )
}
