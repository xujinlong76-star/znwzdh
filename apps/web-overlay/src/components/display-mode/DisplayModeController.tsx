'use client'

import {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import {
  useInitialViewMode,
  useIsBelowMd,
  useIsMobileViewport,
} from '@/components/initial-view-mode-context'
import { useHomeDIY, setHomeDiyPreview } from '@/lib/modular/use-home-diy'
import {
  getCardDisplayModeMeta,
  normalizeCardDisplayMode,
  VIEW_MODE_REGISTRY,
} from '@/lib/modular/card-display-modes'
import { useDensity } from '@/components/density-provider'
import { useToast } from '@/components/ui/use-toast'
import { cn } from '@/lib/utils'
import { resolveEffectiveView } from '@/lib/display-mode/resolver'
import { useDisplayMode } from '@/lib/modular/use-display-mode'
import { useScrollAnchor } from '@/hooks/useScrollAnchor'
import type { DensityId, LayoutId, SurfaceId } from '@/lib/display-mode/types'
import { DENSITY_META, LAYOUT_META, LAYOUT_ORDER, SURFACE_META, SURFACE_ORDER } from './display-mode-meta'
import { AdaptiveContainer } from './AdaptiveContainer'
import { DisplayPanelContent } from './DisplayPanelContent'
import { TriggerButton } from './TriggerButton'

/** hover 预览延迟：110ms → 120ms（规格 2）。 */
const PREVIEW_DELAY_MS = 120
/** 离开后的缓冲回退：旧实现立即清除预览，现加 80ms 缓冲（规格 2）。 */
const PREVIEW_RESTORE_DELAY_MS = 80

export interface DisplayModeControllerProps {
  /** `toolbar` = 顶栏弹出式面板（桌面 Popover / 移动端 Bottom Sheet）；`inline` = 外观设置小窗内直接平铺 */
  variant?: 'toolbar' | 'inline'
  className?: string
  defaultOpen?: boolean
  /** 面板开合回调（顶栏据此在面板关闭后收起「更多」菜单） */
  onOpenChange?: (open: boolean) => void
}

/**
 * 展示模式控制器（从 SiteDisplayModeSwitcher 拆出，唯一持有预览定时器/
 * 焦点逻辑的地方——不许出现第二套）。
 *
 * 状态机：
 * - open：面板开合（Popover / Sheet 受控）；
 * - hoveredLayout/hoveredSurface：悬停预览（120ms 延时进入、离开 80ms
 *   缓冲回退；预览走 DiyPreviewPatch + display store previewPatch，
 *   永不落盘；Esc/确认/关闭/卸载时立即清除）；
 * - focusedLayoutIndex/focusedSurfaceIndex：两组 radiogroup 的 roving
 *   tabindex 游标（方向键/Home/End/Enter/Space/Esc，旧键盘模型保留，
 *   只是选项从 11 个旧风格收敛为 5 骨架 + 4 质感两组）。
 *
 * 提交时抓滚动锚点、提交后推回（useScrollAnchor）：骨架/质感/密度/
 * 字段提交都会让网格重排，锚点回正让用户感觉不到页面跳动。
 */
export function DisplayModeController({
  variant = 'toolbar',
  className,
  defaultOpen = false,
  onOpenChange,
}: DisplayModeControllerProps) {
  const initialViewMode = useInitialViewMode()
  const isBelowMd = useIsBelowMd()
  const isMobileViewport = useIsMobileViewport()
  const { mounted, cardDisplayMode } = useHomeDIY()
  const { density } = useDensity()
  const { toast } = useToast()
  const display = useDisplayMode()
  const { capture: captureAnchor, restore: restoreAnchor } = useScrollAnchor()

  const [open, setOpenState] = useState(defaultOpen)
  const setOpen = useCallback(
    (nextOpen: boolean) => {
      setOpenState(nextOpen)
      onOpenChange?.(nextOpen)
    },
    [onOpenChange],
  )
  const [hoveredLayout, setHoveredLayout] = useState<LayoutId | null>(null)
  const [hoveredSurface, setHoveredSurface] = useState<SurfaceId | null>(null)
  const [focusedLayoutIndex, setFocusedLayoutIndex] = useState(0)
  const [focusedSurfaceIndex, setFocusedSurfaceIndex] = useState(0)
  const [fieldsOpen, setFieldsOpen] = useState(true)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const layoutOptionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const surfaceOptionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const anchorSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 水合安全：挂载前消费服务端 Cookie 注入的初始模式，确保顶栏按钮文案与 SSR 100% 一致
  const currentMode = mounted
    ? normalizeCardDisplayMode(cardDisplayMode)
    : initialViewMode
  const currentMeta = getCardDisplayModeMeta(currentMode)
  const committed = display.config
  // 自定义态按分层配置算（比旧的 currentMode !== 'standard' 更准：
  // card×frosted 等组合反向映射仍是 standard，但分层配置已不是默认）。
  const isCustomMode =
    committed.layout !== 'card' ||
    committed.surface !== 'minimal' ||
    committed.density !== 'standard' ||
    !committed.fields.showDesc ||
    !committed.fields.showTags ||
    !committed.fields.showHealth
  // 字段置灰只认提交态的骨架能力，不认预览（预览是瞬时的，开关不应跟着跳）。
  const committedResolved = resolveEffectiveView({
    global: committed,
    categoryOverrides: {},
    previewPatch: null,
  })
  const mobileFallbackMeta =
    mounted && isMobileViewport && currentMeta.mobileFallbackId
      ? VIEW_MODE_REGISTRY[currentMeta.mobileFallbackId]
      : null

  const cancelPreviewTimer = useCallback(() => {
    if (previewTimerRef.current !== null) {
      clearTimeout(previewTimerRef.current)
      previewTimerRef.current = null
    }
  }, [])

  const cancelRestoreTimer = useCallback(() => {
    if (restoreTimerRef.current !== null) {
      clearTimeout(restoreTimerRef.current)
      restoreTimerRef.current = null
    }
  }, [])

  const cancelAnchorSettleTimer = useCallback(() => {
    if (anchorSettleTimerRef.current !== null) {
      clearTimeout(anchorSettleTimerRef.current)
      anchorSettleTimerRef.current = null
    }
  }, [])

  const clearPreviewNow = useCallback(() => {
    cancelPreviewTimer()
    cancelRestoreTimer()
    setHoveredLayout(null)
    setHoveredSurface(null)
    startTransition(() => {
      display.clearPreview()
      setHomeDiyPreview(null)
    })
  }, [cancelPreviewTimer, cancelRestoreTimer, display])

  const restoreTriggerFocus = useCallback((force = false) => {
    window.requestAnimationFrame(() => {
      const active = document.activeElement
      if (force || !active || active === document.body || active === document.documentElement) {
        triggerRef.current?.focus()
      }
    })
  }, [])

  useEffect(() => {
    return () => {
      cancelPreviewTimer()
      cancelRestoreTimer()
      cancelAnchorSettleTimer()
      setHomeDiyPreview(null)
    }
  }, [cancelPreviewTimer, cancelRestoreTimer, cancelAnchorSettleTimer])

  // 打开面板时把两组键盘漫游游标对准当前已提交的骨架/质感
  useEffect(() => {
    if (!open) return
    const layoutIdx = LAYOUT_ORDER.indexOf(committed.layout)
    const surfaceIdx = SURFACE_ORDER.indexOf(committed.surface)
    const targetLayoutIdx = layoutIdx >= 0 ? layoutIdx : 0
    const targetSurfaceIdx = surfaceIdx >= 0 ? surfaceIdx : 0
    setFocusedLayoutIndex(targetLayoutIdx)
    setFocusedSurfaceIndex(targetSurfaceIdx)
    const rafId = window.requestAnimationFrame(() => {
      layoutOptionRefs.current[targetLayoutIdx]?.focus()
    })
    return () => window.cancelAnimationFrame(rafId)
    // 只在开合时对准游标；提交中途 committed 变化不抢焦点。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen)
      if (!nextOpen) {
        clearPreviewNow()
      }
    },
    [clearPreviewNow, setOpen],
  )

  const handlePreviewLayout = useCallback(
    (layout: LayoutId) => {
      cancelRestoreTimer()
      cancelPreviewTimer()
      setHoveredLayout(layout)
      setHoveredSurface(null)
      previewTimerRef.current = setTimeout(() => {
        previewTimerRef.current = null
        startTransition(() => display.setPreview({ layout }))
      }, PREVIEW_DELAY_MS)
    },
    [cancelPreviewTimer, cancelRestoreTimer, display],
  )

  const handlePreviewSurface = useCallback(
    (surface: SurfaceId) => {
      cancelRestoreTimer()
      cancelPreviewTimer()
      setHoveredSurface(surface)
      setHoveredLayout(null)
      previewTimerRef.current = setTimeout(() => {
        previewTimerRef.current = null
        startTransition(() => display.setPreview({ surface }))
      }, PREVIEW_DELAY_MS)
    },
    [cancelPreviewTimer, cancelRestoreTimer, display],
  )

  /** 面板整体 mouse-leave：80ms 缓冲回退，不是立即清除。 */
  const scheduleClearPreview = useCallback(() => {
    cancelPreviewTimer()
    if (restoreTimerRef.current !== null) return
    restoreTimerRef.current = setTimeout(() => {
      restoreTimerRef.current = null
      setHoveredLayout(null)
      setHoveredSurface(null)
      startTransition(() => display.clearPreview())
    }, PREVIEW_RESTORE_DELAY_MS)
  }, [cancelPreviewTimer, display])

  /** 提交后把滚动锚点推回原视口位置（双 rAF：等 React 提交 + 布局完成）。
   *  2026-11-30 电脑实测：一次回正会残留 -13.5px——双 rAF 时锚点上方
   *  的 `.cv-auto-section`（content-visibility: auto）仍是占位高度，
   *  回正滚动后它们才展开成真实高度、把锚点又顶上去 13.5px；沉降台阶
   *  是离散的、可落在固定 180ms/360ms 补刀窗口之后（Phase D 复现：
   *  残留 25.75px，容差 3px），固定两刀覆盖不完全。因此补刀改自适应：
   *  每 120ms 补一刀并重读残留（restore 返回回正后残留），连续两次
   *  残留 <1px（约 240ms 无台阶）才算滚动稳定、停刀；3s 上限兜底
   *  （超时停刀、不无限轮询；残留已消时补刀是空操作）。新提交先取消旧补刀。 */
  const restoreScrollAnchor = useCallback(
    (anchor: { siteId: string; viewportTop: number } | null) => {
      if (!anchor) return
      cancelAnchorSettleTimer()
      const startedAt = Date.now()
      let stableTicks = 0
      const tick = () => {
        const residual = restoreAnchor(anchor)
        if (residual === null || residual < 1) {
          stableTicks += 1
        } else {
          stableTicks = 0
        }
        if (stableTicks >= 2 || Date.now() - startedAt >= 3000) {
          anchorSettleTimerRef.current = null
          return
        }
        anchorSettleTimerRef.current = setTimeout(tick, 120)
      }
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          tick()
        })
      })
    },
    [cancelAnchorSettleTimer, restoreAnchor],
  )

  const handleSelectLayout = useCallback(
    (layout: LayoutId, shouldRestoreFocus = false) => {
      const anchor = captureAnchor()
      clearPreviewNow()
      display.setLayout(layout)
      setOpen(false)
      const meta = LAYOUT_META[layout]
      toast({
        title: `已切换为「${meta.name}」展示模式`,
        description:
          mounted && isMobileViewport && currentMeta.mobileFallbackId
            ? `手机端已自动适配为「${VIEW_MODE_REGISTRY[currentMeta.mobileFallbackId].name}」，切回桌面端自动恢复。`
            : `${meta.description} · ${SURFACE_META[committed.surface].name}质感 · ${DENSITY_META[committed.density].name}间距`,
      })
      restoreScrollAnchor(anchor)
      if (shouldRestoreFocus) {
        restoreTriggerFocus(true)
      }
    },
    [
      captureAnchor,
      clearPreviewNow,
      display,
      toast,
      mounted,
      isMobileViewport,
      currentMeta,
      committed,
      restoreScrollAnchor,
      restoreTriggerFocus,
      setOpen,
    ],
  )

  const handleSelectSurface = useCallback(
    (surface: SurfaceId) => {
      const anchor = captureAnchor()
      clearPreviewNow()
      display.setSurface(surface)
      restoreScrollAnchor(anchor)
    },
    [captureAnchor, clearPreviewNow, display, restoreScrollAnchor],
  )

  const handleSelectDensity = useCallback(
    (densityId: DensityId) => {
      const anchor = captureAnchor()
      display.setDensity(densityId)
      restoreScrollAnchor(anchor)
    },
    [captureAnchor, display, restoreScrollAnchor],
  )

  const handleToggleField = useCallback(
    (key: 'showDesc' | 'showTags' | 'showHealth', value: boolean) => {
      const anchor = captureAnchor()
      display.setField(key, value)
      restoreScrollAnchor(anchor)
    },
    [captureAnchor, display, restoreScrollAnchor],
  )

  const handleResetDefault = useCallback(() => {
    const anchor = captureAnchor()
    clearPreviewNow()
    // resetToDefault 一次提交内完成 V2 写回 + legacy 同步 + mask 同步，不另调 setCardDisplayMode。
    display.resetToDefault()
    toast({ title: '已恢复默认展示模式', description: '图文卡片 · 极简质感 · 标准间距 · 字段全开' })
    restoreScrollAnchor(anchor)
    restoreTriggerFocus(true)
  }, [captureAnchor, clearPreviewNow, display, restoreScrollAnchor, restoreTriggerFocus, setOpen, toast])

  /**
   * 完整 WAI-ARIA radiogroup 键盘导航（两组共用同一模型）：
   * - ↑/↓/←/→：组内漫游并触发实时预览；
   * - Home / End：直达首/尾项；
   * - Enter / Space：确认选中（骨架确认后关闭面板并归还焦点；质感确认后面板保持打开）；
   * - Esc：关闭面板、清除预览并归还焦点。
   */
  const handleLayoutKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const total = LAYOUT_ORDER.length
    let nextIndex: number | null = null

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (index + 1) % total
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (index - 1 + total) % total
    } else if (e.key === 'Home') {
      nextIndex = 0
    } else if (e.key === 'End') {
      nextIndex = total - 1
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const layout = LAYOUT_ORDER[index]
      if (layout) handleSelectLayout(layout, variant === 'toolbar')
      return
    } else if (e.key === 'Escape' && variant === 'toolbar') {
      e.preventDefault()
      clearPreviewNow()
      setOpen(false)
      restoreTriggerFocus()
      return
    }

    if (nextIndex !== null) {
      e.preventDefault()
      setFocusedLayoutIndex(nextIndex)
      const target = LAYOUT_ORDER[nextIndex]
      if (target) {
        layoutOptionRefs.current[nextIndex]?.focus()
        handlePreviewLayout(target)
      }
    }
  }

  const handleSurfaceKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const total = SURFACE_ORDER.length
    let nextIndex: number | null = null

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (index + 1) % total
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (index - 1 + total) % total
    } else if (e.key === 'Home') {
      nextIndex = 0
    } else if (e.key === 'End') {
      nextIndex = total - 1
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const surface = SURFACE_ORDER[index]
      if (surface) handleSelectSurface(surface)
      return
    } else if (e.key === 'Escape' && variant === 'toolbar') {
      e.preventDefault()
      clearPreviewNow()
      setOpen(false)
      restoreTriggerFocus()
      return
    }

    if (nextIndex !== null) {
      e.preventDefault()
      setFocusedSurfaceIndex(nextIndex)
      const target = SURFACE_ORDER[nextIndex]
      if (target) {
        surfaceOptionRefs.current[nextIndex]?.focus()
        handlePreviewSurface(target)
      }
    }
  }

  const layoutButtonRef = useCallback(
    (index: number) => (el: HTMLButtonElement | null) => {
      layoutOptionRefs.current[index] = el
    },
    [],
  )

  const surfaceButtonRef = useCallback(
    (index: number) => (el: HTMLButtonElement | null) => {
      surfaceOptionRefs.current[index] = el
    },
    [],
  )

  const panel = (
    <DisplayPanelContent
      sheet={variant === 'toolbar' && mounted && isBelowMd}
      currentLayout={committed.layout}
      currentSurface={committed.surface}
      currentDensity={committed.density}
      fields={committed.fields}
      disabledControls={committedResolved.disabledControls}
      hoveredLayout={hoveredLayout}
      hoveredSurface={hoveredSurface}
      mobileFallbackMeta={mobileFallbackMeta}
      currentMeta={currentMeta}
      density={density}
      isCustomMode={isCustomMode}
      fieldsOpen={fieldsOpen}
      onToggleFieldsOpen={() => setFieldsOpen((prev) => !prev)}
      focusedLayoutIndex={focusedLayoutIndex}
      focusedSurfaceIndex={focusedSurfaceIndex}
      layoutButtonRef={layoutButtonRef}
      surfaceButtonRef={surfaceButtonRef}
      onPreviewLayout={handlePreviewLayout}
      onPreviewSurface={handlePreviewSurface}
      onLeavePreview={scheduleClearPreview}
      onSelectLayout={(layout) => handleSelectLayout(layout, false)}
      onSelectSurface={handleSelectSurface}
      onSelectDensity={handleSelectDensity}
      onToggleField={handleToggleField}
      onResetDefault={handleResetDefault}
      onLayoutKeyDown={handleLayoutKeyDown}
      onSurfaceKeyDown={handleSurfaceKeyDown}
    />
  )

  if (variant === 'inline') {
    return (
      <div className={cn('rounded-xl border border-border/70 bg-card/70 p-3', className)}>
        {panel}
      </div>
    )
  }

  const trigger = (
    <TriggerButton
      currentMode={currentMode}
      currentMeta={currentMeta}
      isCustomMode={isCustomMode}
      open={open}
      triggerRef={triggerRef}
      onClick={mounted && isBelowMd ? () => handleOpenChange(true) : undefined}
      className={className}
    />
  )

  return (
    <AdaptiveContainer
      open={open}
      onOpenChange={handleOpenChange}
      isMobile={mounted && isBelowMd}
      trigger={trigger}
      tooltipLabel={`切换网址展示样式（当前：${currentMeta.name} · 5 种骨架可选）`}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        restoreTriggerFocus()
      }}
    >
      {panel}
    </AdaptiveContainer>
  )
}
