'use client'

import React, { useState, useRef, useEffect, useLayoutEffect, useId, Suspense } from 'react'
import { createPortal } from 'react-dom'
import type { WidgetInstance } from '@/types/modular'
import { WIDGET_REGISTRY, WIDGET_COMPONENTS } from '@/lib/modular/registry'
import { ModuleErrorBoundary } from './module-error-boundary'
import dynamic from 'next/dynamic'

/**
 * 模块缩放手柄（Bundle 瘦身第三刀 a）：见 navigation-category-section.tsx
 * 同款注释——dynamic + `isEditing &&` 门，工作台异步 chunk 不再常含手柄。
 * module-resize-store.ts 零改动。
 */
const ModuleResizeHandles = dynamic(
  () => import('./module-resize-handles').then((m) => m.ModuleResizeHandles),
  { ssr: false, loading: () => null },
)
import { 
  Trash2, 
  MoveHorizontal,
  ArrowUp,
  ArrowDown,
  Settings,
  AlertTriangle
} from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'

interface ModularItemProps {
  widget: WidgetInstance
  index: number
  totalWidgets: number
  isEditing: boolean
  onRemove: (id: string) => void
  onResize: (id: string, colSpan: number, rowSpan?: number, recordHistory?: boolean) => void
  /** 一次连续交互（拖拽/缩放）开始时调用：只压入一份历史快照，保证拖拽流畅且可整体撤销 */
  onBeginInteraction?: () => void
  onShiftPosition?: (index: number, direction: 'up' | 'down') => void
  onOpenConfig?: (widget: WidgetInstance) => void
}

// 快速尺寸预设选项
const COL_PRESETS = [
  { label: '1/4', value: 3, description: '紧凑卡片' },
  { label: '1/3', value: 4, description: '标准小组件' },
  { label: '1/2', value: 6, description: '半屏展示' },
  { label: '2/3', value: 8, description: '宽幅展示' },
  { label: '全宽', value: 12, description: '全景通栏' },
]

// 模块化画布单个小组件卡片：渲染小组件本体，编排态提供尺寸菜单与移动 / 删除入口
function ModularItemImpl({
  widget,
  index,
  totalWidgets,
  isEditing,
  onRemove,
  onResize,
  onBeginInteraction,
  onShiftPosition,
  onOpenConfig,
}: ModularItemProps) {
  const def = Object.hasOwn(WIDGET_REGISTRY, widget.type) ? WIDGET_REGISTRY[widget.type] : undefined
  const [showSizeMenu, setShowSizeMenu] = useState(false)
  const itemRef = useRef<HTMLDivElement>(null)
  const sizeBtnRef = useRef<HTMLButtonElement | null>(null)
  const sizeMenuRef = useRef<HTMLDivElement | null>(null)
  // 每张卡片各一份 id：aria-controls 不能指到一个可能同时存在多个的同名 id
  const sizeMenuId = useId()
  const [sizeMenuPos, setSizeMenuPos] = useState<{ top: number; left: number } | null>(null)

  /**
   * 尺寸菜单用 portal 挂到 body 上，位置按触发器实测。
   *
   * 为什么不能像以前那样 `absolute top-full`：卡片自带 `overflow-hidden`（内圆角裁切
   * 内容需要），下拉会被卡片下边缘直接切掉 —— rowSpan=1 的矮卡片上「高度跨度 1x/2x/3x」
   * 整行点不到，缩放功能废一半。portal + fixed 既躲开裁剪，也不受画布 transform 影响。
   */
  useLayoutEffect(() => {
    if (!showSizeMenu) {
      setSizeMenuPos(null)
      return
    }
    const MENU_H = 240
    const MENU_W = 120
    // 按触发按钮实测位置摆放尺寸菜单：下方放不下翻到上方，左右夹进视口
    const place = () => {
      const btn = sizeBtnRef.current
      if (!btn) return
      const r = btn.getBoundingClientRect()
      const spaceBelow = window.innerHeight - r.bottom
      // 下方放不下就翻到上方；左右都往视口内夹，避免贴边被裁
      const top = spaceBelow < MENU_H + 12 && r.top > MENU_H + 12 ? r.top - MENU_H - 6 : r.bottom + 6
      const left = Math.max(8, Math.min(r.right - MENU_W, window.innerWidth - MENU_W - 8))
      setSizeMenuPos({ top, left })
    }
    place()
    // 滚动/缩放时跟着重新定位（捕获阶段：画布内部容器滚动也要能收到）
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [showSizeMenu])

  // 尺寸菜单打开后，点击菜单外部区域自动收起（挂载延迟一帧，
  // 避免触发菜单的那一次 pointerdown 被自己立刻关掉）。
  // 菜单已 portal 到 body，"外部"要同时排除触发按钮和菜单本身。
  useEffect(() => {
    if (!showSizeMenu) return
    // 点尺寸菜单外部时收起菜单（触发按钮与菜单本身除外）
    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (sizeBtnRef.current?.contains(target) || sizeMenuRef.current?.contains(target)) return
      setShowSizeMenu(false)
    }
    const timer = setTimeout(() => {
      document.addEventListener('pointerdown', handleOutsidePointerDown)
    }, 0)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerdown', handleOutsidePointerDown)
    }
  }, [showSizeMenu])

  // Esc 关菜单：捕获阶段拦截，避免同时触发全局快捷键
  useEffect(() => {
    if (!showSizeMenu) return
    // 尺寸菜单打开时 Esc 关闭（交由 document 捕获监听处理）
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setShowSizeMenu(false)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [showSizeMenu])

  /**
   * 尺寸菜单是 portal 到 body 的 role="menu"：DOM 顺序里它排在文档末尾，
   * 所以从触发按钮按 Tab 根本进不来。打开时把焦点直接交给第一项，
   * 关闭时再还给触发按钮；↑↓/Home/End 在项之间移动，Tab 在菜单内圈养。
   *
   * 只在本轮开合里聚焦一次（sizeMenuPos 会随滚动持续变化，
   * 否则每滚一格焦点就被抢回第一项）。
   */
  const sizeMenuFocusedRef = useRef(false)
  useEffect(() => {
    if (!showSizeMenu) {
      if (sizeMenuFocusedRef.current) {
        sizeMenuFocusedRef.current = false
        sizeBtnRef.current?.focus()
      }
      return
    }
    if (sizeMenuFocusedRef.current) return
    const first = sizeMenuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')
    if (first) {
      sizeMenuFocusedRef.current = true
      first.focus()
    }
  }, [showSizeMenu, sizeMenuPos])

  // 尺寸菜单键盘导航：方向键移动焦点，Home/End 跳头尾，Tab 循环
  const handleSizeMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') return // 交给上面的 document 捕获监听，避免两套口径
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])'),
    )
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLElement)
    // 把焦点移到尺寸菜单的第 n 项（循环）
    const focusItem = (next: number) => {
      e.preventDefault()
      items[(next + items.length) % items.length]?.focus()
    }
    if (e.key === 'ArrowDown') focusItem(current + 1)
    else if (e.key === 'ArrowUp') focusItem(current - 1)
    else if (e.key === 'Home') focusItem(0)
    else if (e.key === 'End') focusItem(items.length - 1)
    else if (e.key === 'Tab') focusItem(current + (e.shiftKey ? -1 : 1))
  }

  // 缩放手柄拖拽状态（必须在任何提前 return 之前声明，保证 hook 顺序稳定）
  const isResizingRef = useRef(false)
  const currentColRef = useRef(widget.colSpan || 4)
  const currentRowRef = useRef(widget.rowSpan || 1)

  // widget 变化（菜单改尺寸 / 撤销）时同步 ref：拖拽过程中不覆盖。
  // 必须放在 `if (!def)` 提前返回之前，保证 hook 调用顺序稳定；
  // 同时不能在渲染期直接赋值（react-hooks/refs），故收进 effect。
  useEffect(() => {
    if (isResizingRef.current) return
    currentColRef.current = widget.colSpan || def?.defaultColSpan || 4
    currentRowRef.current = widget.rowSpan || def?.defaultRowSpan || 1
  }, [widget.colSpan, widget.rowSpan, def?.defaultColSpan, def?.defaultRowSpan])

  if (!def || !Object.hasOwn(WIDGET_COMPONENTS, widget.type)) {
    // 模块类型已不存在（多见于导入的旧版 JSON / 注册表改名）。
    // 不能直接 return null：卡片会变成没有删除入口的"僵尸占位"，
    // 用户没有任何办法把它从看板里清掉。这里渲染降级占位卡，
    // 保留卡片骨架与删除按钮，保证任何布局都可恢复。
    return (
      <div
        className="relative col-span-12 md:col-span-6 rounded-2xl border border-dashed border-amber-500/50 bg-amber-500/5 flex flex-col items-center justify-center gap-2 p-4 text-center min-h-[120px]"
      >
        <div className="w-8 h-8 rounded-xl bg-amber-500/10 text-amber-500 flex items-center justify-center">
          <AlertTriangle className="w-4 h-4" />
        </div>
        <div className="space-y-0.5">
          <div className="text-xs font-semibold text-foreground">模块已失效</div>
          <div className="text-xs text-muted-foreground">
            类型「{widget.type || '未知'}」已不在组件库中
          </div>
        </div>
        {isEditing ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs text-red-500 hover:bg-red-500/10 rounded-md"
            onClick={() => onRemove(widget.id)}
          >
            <Trash2 className="w-3 h-3 mr-1" />
            移除此模块
          </Button>
        ) : (
          <div className="text-xs text-muted-foreground">开启编辑模式后可移除此模块</div>
        )}
      </div>
    )
  }
  // 上方降级守卫已保证 hasOwn(WIDGET_COMPONENTS, widget.type)，此处恒有组件
  const LazyWidget = WIDGET_COMPONENTS[widget.type]!

  // 映射跨度到实际高度与网格类名
  const colSpan = widget.colSpan || def.defaultColSpan
  const rowSpan = widget.rowSpan || def.defaultRowSpan

  // Tailwind CSS 动态网格类映射
  const colSpanClass = {
    3: 'lg:col-span-3 md:col-span-3 col-span-12',
    4: 'lg:col-span-4 md:col-span-3 col-span-12',
    5: 'lg:col-span-5 md:col-span-3 col-span-12',
    6: 'lg:col-span-6 md:col-span-6 col-span-12',
    7: 'lg:col-span-7 md:col-span-6 col-span-12',
    8: 'lg:col-span-8 md:col-span-6 col-span-12',
    9: 'lg:col-span-9 md:col-span-6 col-span-12',
    10: 'lg:col-span-10 md:col-span-6 col-span-12',
    11: 'lg:col-span-11 md:col-span-6 col-span-12',
    12: 'lg:col-span-12 md:col-span-6 col-span-12',
  }[colSpan] || 'lg:col-span-4 md:col-span-3 col-span-12'

  const minHeightStyle = {
    1: 'min-h-[175px]',
    2: 'min-h-[290px]',
    3: 'min-h-[420px]',
    4: 'min-h-[540px]',
    5: 'min-h-[660px]',
    6: 'min-h-[780px]',
  }[rowSpan] || 'min-h-[175px]'

  return (
    <div
      ref={itemRef}
      className={`relative group @container rounded-2xl border transition-all duration-200 flex flex-col justify-between ${colSpanClass} ${minHeightStyle} ${
        isEditing
          ? 'cursor-grab active:cursor-grabbing border-primary/40 ring-1 ring-primary/20 hover:border-primary/80 bg-card/90 shadow-sm'
          : 'border-border/70 hover:border-primary/40 bg-card/85 dark:bg-card/45 backdrop-blur-xs shadow-xs hover:shadow-md'
      }`}
    >
      {/* 四向边框与双下角自由拖拉调整模块窗口大小手柄 */}
      {isEditing && (
        <ModuleResizeHandles
          moduleRef={itemRef}
          colSpan={colSpan}
          minColSpan={def.minColSpan ?? 3}
          maxColSpan={def.maxColSpan ?? 12}
          rowSpan={rowSpan}
          minRowSpan={def.minRowSpan ?? 1}
          maxRowSpan={Math.max(def.maxRowSpan ?? 4, 6)}
          rowUnitPx={115}
          isEditing={isEditing}
          onBeginResize={onBeginInteraction}
          onResizingStateChange={(resizing) => {
            isResizingRef.current = resizing
          }}
          onResizeChange={(next, isFinal) => {
            const targetCol = next.colSpan ?? colSpan
            const targetRow = next.rowSpan ?? rowSpan
            if (!isFinal && (targetCol !== currentColRef.current || targetRow !== currentRowRef.current)) {
              currentColRef.current = targetCol
              currentRowRef.current = targetRow
              onResize(widget.id, targetCol, targetRow, false)
            }
          }}
          onReset={() => {
            onResize(widget.id, def.defaultColSpan, def.defaultRowSpan, true)
          }}
        />
      )}

      {/* 顶部标题栏 / 编辑手柄 */}
      {isEditing && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-muted/60 border-b border-border/50 text-xs rounded-t-2xl">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-semibold text-foreground truncate text-xs">
              {widget.customTitle || def.title}
            </span>
            {def.badge && (
              <span className="text-xs font-mono px-1.5 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                {def.badge}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {/* 移动端与触控设备上移与下移快捷按钮 */}
            {onShiftPosition && (
              <div className="flex items-center gap-0.5 bg-background/80 rounded-md border border-border/60 p-0.5">
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => onShiftPosition(index, 'up')}
                  className="p-1 min-h-6 min-w-6 flex items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:pointer-events-none"
                  title="向前移动此模块"
                  aria-label={`向前移动小组件：${widget.customTitle || def.title}`}
                >
                  <ArrowUp className="w-2.5 h-2.5" />
                </button>
                <button
                  type="button"
                  disabled={index === totalWidgets - 1}
                  onClick={() => onShiftPosition(index, 'down')}
                  className="p-1 min-h-6 min-w-6 flex items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:pointer-events-none"
                  title="向后移动此模块"
                  aria-label={`向后移动小组件：${widget.customTitle || def.title}`}
                >
                  <ArrowDown className="w-2.5 h-2.5" />
                </button>
              </div>
            )}

            {/* 快速修改宽度 */}
            <div className="relative">
              <button
                ref={sizeBtnRef}
                type="button"
                onClick={() => setShowSizeMenu(!showSizeMenu)}
                aria-haspopup="menu"
                aria-expanded={showSizeMenu}
                aria-controls={showSizeMenu ? sizeMenuId : undefined}
                className="inline-flex min-h-9 items-center px-2 py-0.5 rounded text-xs bg-background/80 hover:bg-background border border-border/60 text-muted-foreground gap-1"
                title="调整网格尺寸"
              >
                <MoveHorizontal className="w-2.5 h-2.5" />
                <span>{colSpan}列×{rowSpan}行</span>
              </button>

              {/* portal 到 body：卡片 overflow-hidden 会把 absolute 下拉切掉 */}
              {showSizeMenu && sizeMenuPos && typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={sizeMenuRef}
                    id={sizeMenuId}
                    role="menu"
                    aria-label="调整模块尺寸"
                    tabIndex={-1}
                    onKeyDown={handleSizeMenuKeyDown}
                    style={{ position: 'fixed', top: sizeMenuPos.top, left: sizeMenuPos.left }}
                    className="z-[120] w-32 bg-background/95 backdrop-blur-md border border-border/80 rounded-xl shadow-xl p-1.5 flex flex-col gap-1 animate-in fade-in zoom-in-95"
                  >
                    <div role="presentation" className="text-xs text-muted-foreground px-1 pb-1 border-b">选择宽度跨度</div>
                    <div role="group" aria-label="宽度跨度" className="flex flex-col gap-1">
                    {COL_PRESETS.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={colSpan === preset.value}
                        onClick={() => {
                          onResize(widget.id, preset.value)
                          setShowSizeMenu(false)
                        }}
                        className={`text-left text-xs px-2 py-1 rounded-md transition-colors flex items-center justify-between ${
                          colSpan === preset.value
                            ? 'bg-primary/15 text-primary font-semibold'
                            : 'hover:bg-muted text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        <span>{preset.label}</span>
                        <span className="text-xs font-mono opacity-60">{preset.value}格</span>
                      </button>
                    ))}
                    </div>
                    <div role="presentation" className="text-xs text-muted-foreground px-1 pt-1 border-t">高度跨度</div>
                    <div role="group" aria-label="高度跨度" className="grid grid-cols-4 gap-1">
                      {[1, 2, 3, 4].map((r) => (
                        <button
                          key={r}
                          type="button"
                          role="menuitemradio"
                          aria-checked={rowSpan === r}
                          onClick={() => {
                            onResize(widget.id, colSpan, r)
                            setShowSizeMenu(false)
                          }}
                          className={`text-xs py-0.5 rounded font-mono ${
                            rowSpan === r ? 'bg-primary text-primary-foreground font-bold' : 'bg-muted/60 hover:bg-muted'
                          }`}
                        >
                          {r}x
                        </button>
                      ))}
                    </div>
                  </div>,
                  document.body,
                )}

            </div>

            {/* 独立配置参数按钮 */}
            {onOpenConfig && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground rounded-md"
                onClick={() => onOpenConfig(widget)}
                title="配置模块参数"
              >
                <Settings className="w-3 h-3" />
              </Button>
            )}

            {/* 删除按钮 */}
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0 text-muted-foreground hover:text-red-500 rounded-md"
              onClick={() => onRemove(widget.id)}
              title="删除此模块"
            >
              <Trash2 className="w-3 h-3" />
            </Button>
          </div>
        </div>
      )}

      {/* 模块内部独立内容 —— 用错误边界圈住：该模块崩溃时只降级这一张卡片 */}
      <div className="flex-1 w-full min-h-0 overflow-hidden rounded-2xl flex flex-col justify-between">
        <ModuleErrorBoundary
          title={widget.customTitle || def.title}
          isEditing={isEditing}
          onRemove={() => onRemove(widget.id)}
        >
          <Suspense
            fallback={
              <div
                className={`w-full ${minHeightStyle} animate-pulse bg-muted/40`}
                aria-hidden="true"
              />
            }
          >
            <LazyWidget config={widget.config} title={widget.customTitle || def.title} onConfigure={onOpenConfig ? () => onOpenConfig(widget) : undefined} />
          </Suspense>
        </ModuleErrorBoundary>
      </div>
    </div>
  )
}

/**
 * memo 包装：缩放/拖拽时 boards 每帧变化，若不 memo，12 栅格里所有卡片都会
 * 跟着重渲染。前提是 canvas 传入的回调引用稳定（handleDragStart/Over/End、
 * handleOpenConfig 均已 useCallback 化），widget/index 等 props 本身就是值比较。
 */
export const ModularItem = React.memo(ModularItemImpl)
