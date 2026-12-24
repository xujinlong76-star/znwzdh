/**
 * dnd-kit 重型层：DragDropProvider + 可拖拽/可落下/可排序包装器。
 *
 * 本文件是唯一直接 import @dnd-kit/* 的地方（导航卡片只 import 轻量的
 * diy-drag-context）。包体实测：dnd-kit（react + dom + sortable）
 * 约 133 KB minified——
 *   - 导航侧：provider 与包装器由 navigation-content（coordinator 接线）
 *     与 navigation-category-section 在**进入编辑态时动态 import**，
 *     首页 / 首屏不付这笔钱；
 *   - 画布侧：modular-canvas 本身已是 ssr:false 的动态 chunk，
 *     这里静态 import 不影响任何首屏路由。
 *
 * 传感器（实测自已装包的类型定义）：
 *   - PointerSensor / KeyboardSensor 只从 @dnd-kit/react import——
 *     它把两个传感器都重新导出了；@dnd-kit/dom 不是直接依赖，
 *     pnpm 下直接 import 它会让构建失败（见下 sensors 的注释）；
 *   - KeyboardSensor 默认键位：Space/Enter 开始、Esc 取消、方向键移动、
 *     Space/Enter/Tab 结束；
 *   - 其余插件（Accessibility / AutoScroller / Cursor / Feedback /
 *     PreventSelection）走 defaultPreset，不在这里重复配。
 *
 * 读屏播报只有一套中文：dnd-kit Accessibility 插件的英文默认播报被
 * plugins={(defaults) => withoutAccessibilityPlugin(defaults)} 排除掉
 * 了（W2-8），中文 live-region 是唯一播报源。排除它也会去掉它注入的
 * tabindex/role/aria-roledescription——拖拽手柄本身是原生 <button>，
 * 带显式 aria-label + 指向中文说明的 aria-describedby，不丢信息。
 */
'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  DragDropProvider,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/react'
import { useSortable } from '@dnd-kit/react/sortable'
import { Folder, GripVertical, Globe } from 'lucide-react'
import {
  getHomeDiySelectionSnapshot,
  useDiyActiveDragLayer,
  useHomeDIY,
} from '@/lib/modular/use-home-diy'
import { createCustomSiteId } from '@/lib/modular/custom-site-input'
import { isSafeSiteHref } from '@/lib/modular/diy-presets'
import { toast } from '@/components/ui/use-toast'
import { cn } from '@/lib/utils'
import {
  MERGE_HOVER_DELAY_MS,
  buildDragAnnouncement,
  canMergeDragNodes,
  classifyCardHoverZone,
  DIY_DRAG_INSTRUCTIONS_ID,
  KEYBOARD_DRAG_INSTRUCTIONS,
  readDiyDragData,
  resolveCardSortDrop,
  setDiyDragActive,
  withoutAccessibilityPlugin,
  type DiyCardDragData,
  type DiyCategoryDropData,
  type DiyPaletteDragData,
  type DiyWidgetDragData,
} from '@/lib/modular/diy-drag'
import { flushPendingLayoutSyncMessages } from '@/lib/modular/use-home-diy-grid'
import {
  DiyDragActiveContext,
  DiyDragHandleContext,
  bentoSpanGridClass,
  getDiyMergeTarget,
  setDiyMergeTarget,
  type DiyMergeTargetState,
} from './diy-drag-context'

/** readDiyDragData 的唯一来源是轻量层 diy-drag.ts，这里只 re-export 供旧调用方用 */
export { readDiyDragData } from '@/lib/modular/diy-drag'

interface DiyDragProviderProps {
  children: ReactNode
  /**
   * 是否启用内置的卡片落点处理（导航首页用；画布关掉，改走 onDragEnd）。
   * 默认 true。
   */
  enableCardDrops?: boolean
  /**
   * 画布等调用方自己的落点处理（小组件排序、调色板拖入）。
   * 与内置卡片处理可并存：先调外部，再调内置。
   */
  onDragEnd?: (event: DragEndEvent) => void
}

/**
 * 读取 @dnd-kit/react/sortable 乐观排序后挂在 operation.source 上的投影索引与分组。
 * 当 OptimisticSortingPlugin 在 dragOver 阶段把被拖卡片移到新位置后，
 * dragEnd 时的 event.operation.target 往往指向 source 自身；此时通过
 * initialIndex / index / initialGroup / group 可精准还原最终落位。
 */
interface SortableProjection {
  index: number
  initialIndex: number
  group?: string
  initialGroup?: string
}

// 从未知原始数据读排序投影：字段类型不对返回 null
function readSortableProjection(raw: unknown): SortableProjection | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.index !== 'number' || typeof rec.initialIndex !== 'number') return null
  return {
    index: rec.index,
    initialIndex: rec.initialIndex,
    group: rec.group != null ? String(rec.group) : undefined,
    initialGroup: rec.initialGroup != null ? String(rec.initialGroup) : undefined,
  }
}

/**
 * 拖拽叠层徽章图标：真实 favicon 优先，无 favicon 或加载失败换 lucide 图标，绝不留字母。
 * 约定：site 卡 icon 非空走 favicon，folder 卡无 icon 走 Folder；加载失败按 state 式兜底。
 * @param icon site 卡 favicon URL（folder 卡传 undefined）
 * @param nodeKind 节点类型（'folder' 时强制走 Folder 图标）
 * @returns 图标节点（h-7 w-7 适配叠层徽章）
 */
function DiyDragOverlayIcon({
  icon,
  nodeKind,
}: {
  icon?: string
  nodeKind?: 'site' | 'folder'
}) {
  const [imgFailed, setImgFailed] = useState(false)
  const isFolder = (nodeKind ?? 'site') === 'folder'
  const src = isFolder ? undefined : icon
  const showImg = !imgFailed && !!src
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
      {showImg ? (
        <img
          src={src}
          alt=""
          aria-hidden="true"
          className="h-7 w-7 rounded-lg"
          onError={() => setImgFailed(true)}
        />
      ) : isFolder ? (
        <Folder className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Globe className="h-4 w-4" aria-hidden="true" />
      )}
    </span>
  )
}

/**
 * DIY 拖拽 Provider：卡片 / 分类拖拽排序、拖入合并成文件夹与读屏播报。
 * @param children 子元素
 * @param enableCardDrops 是否允许卡片投放，默认 true
 * @param onDragEnd 外部拖拽结束回调
 * @returns 拖拽上下文 Provider
 */
export function DiyDragProvider({
  children,
  enableCardDrops = true,
  onDragEnd: externalOnDragEnd,
}: DiyDragProviderProps) {
  const [announcement, setAnnouncement] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [activeCard, setActiveCard] = useState<DiyCardDragData | null>(null)
  const lastOverTargetRef = useRef<string | null>(null)
  const lastCardDropTargetRef = useRef<DiyCardDragData | DiyCategoryDropData | null>(null)
  const mergeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingMergeKeyRef = useRef<string | null>(null)
  const pendingMergeRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null)
  const activeCardRef = useRef<DiyCardDragData | null>(null)
  activeCardRef.current = activeCard
  const {
    isEditingLayout,
    customCategories,
    addSiteToCustomCategory,
    reorderSiteInCategory,
    reorderBlockItemNodes,
    moveSiteToCategoryAtIndex,
    moveBatchSitesToCategory,
    mergeSiteIntoTarget,
    setActiveDragLayer,
  } = useHomeDIY()

  const clearMergeTimerAndIntent = useCallback(() => {
    if (mergeTimerRef.current !== null) {
      clearTimeout(mergeTimerRef.current)
      mergeTimerRef.current = null
    }
    pendingMergeKeyRef.current = null
    pendingMergeRectRef.current = null
    setDiyMergeTarget(null)
  }, [])

  /**
   * 评估当前指针是否落在某个目标卡片/文件夹的中心 50% 合并热区（25% 左重排 / 50% 中合并 / 25% 右重排）。
   * 关键避坑：使用目标卡片未平移时的布局 Rect（`shape.boundingRectangle` 优先）并在锁定期保持该 Rect，
   * 避免 `@dnd-kit/react/sortable` 在 dragOver 视觉让位时把目标卡移走导致计时器误清除。
   */
  const evaluateMergeHotzoneAt = useCallback(
    (
      clientX: number,
      clientY: number,
      collidedTarget?: {
        data?: unknown
        element?: Element | null
        shape?: { boundingRectangle?: { left: number; top: number; width: number; height: number } } | null
      } | null,
    ) => {
      const active = activeCardRef.current
      if (!active) {
        clearMergeTimerAndIntent()
        return
      }
      const isSingleSiteDrag =
        (active.nodeKind ?? 'site') === 'site' &&
        !(active.batchSiteIds && active.batchSiteIds.length > 1)
      if (!isSingleSiteDrag) {
        clearMergeTimerAndIntent()
        return
      }

      // 1) 若已锁定某个合并候选目标且指针仍驻留其中心 50% 区域内，直接维持计时器/激活态
      if (pendingMergeKeyRef.current && pendingMergeRectRef.current) {
        const lockedRect = pendingMergeRectRef.current
        const insideY = clientY >= lockedRect.top - 4 && clientY <= lockedRect.top + lockedRect.height + 4
        const insideX = clientX >= lockedRect.left && clientX <= lockedRect.left + lockedRect.width
        if (insideX && insideY && classifyCardHoverZone(clientX, lockedRect) === 'center') {
          return
        }
      }

      // 2) 优先从 dnd-kit 碰撞目标提取候选（含未受 CSS transform 干扰的 boundingRectangle）
      let hitNodeId = ''
      let hitKind: 'site' | 'folder' = 'site'
      let hitContainerId = ''
      let hitRect: { left: number; top: number; width: number; height: number } | null = null

      const targetData = readDiyDragData(collidedTarget)
      if (targetData?.kind === 'card') {
        const nid = targetData.nodeId ?? targetData.siteId
        const nkind: 'site' | 'folder' = targetData.nodeKind === 'folder' ? 'folder' : 'site'
        const cid = targetData.containerId ?? targetData.sourceCategoryId ?? ''
        if (nid && nid !== (active.nodeId ?? active.siteId) && cid) {
          const shapeRect = collidedTarget?.shape?.boundingRectangle
          const elRect =
            collidedTarget?.element instanceof Element ? collidedTarget.element.getBoundingClientRect() : null
          const r = shapeRect && shapeRect.width > 0 ? shapeRect : elRect
          if (r && r.width > 0 && r.height > 0) {
            const insideY = clientY >= r.top - 6 && clientY <= r.top + r.height + 6
            const insideX = clientX >= r.left && clientX <= r.left + r.width
            if (insideX && insideY) {
              hitNodeId = nid
              hitKind = nkind
              hitContainerId = cid
              hitRect = { left: r.left, top: r.top, width: r.width, height: r.height }
            }
          }
        }
      }

      // 3) 回退：通过 elementsFromPoint 命中指针下方的卡片或文件夹 DOM
      if (!hitRect) {
        const elements = document.elementsFromPoint(clientX, clientY)
        for (const el of elements) {
          if (!(el instanceof HTMLElement)) continue
          if (el.closest('[data-diy-drag-overlay="true"]')) continue
          const folderEl = el.closest<HTMLElement>('[data-dnd-folder]')
          if (folderEl) {
            const fid = folderEl.getAttribute('data-dnd-folder') || ''
            if (fid && fid !== active.nodeId) {
              const r = folderEl.getBoundingClientRect()
              hitNodeId = fid
              hitKind = 'folder'
              hitContainerId =
                folderEl.getAttribute('data-diy-container') ||
                folderEl.closest<HTMLElement>('[data-diy-container]')?.getAttribute('data-diy-container') ||
                ''
              hitRect = { left: r.left, top: r.top, width: r.width, height: r.height }
              break
            }
          }
          const cardEl = el.closest<HTMLElement>('[data-dnd-card]')
          if (cardEl) {
            const sid = cardEl.getAttribute('data-dnd-card') || ''
            if (sid && sid !== active.siteId) {
              const r = cardEl.getBoundingClientRect()
              hitNodeId = sid
              hitKind = 'site'
              hitContainerId = cardEl.getAttribute('data-diy-container') || ''
              hitRect = { left: r.left, top: r.top, width: r.width, height: r.height }
              break
            }
          }
        }
      }

      if (!hitRect || !hitNodeId || !hitContainerId || !canMergeDragNodes(active.nodeKind, hitKind)) {
        clearMergeTimerAndIntent()
        return
      }

      const zone = classifyCardHoverZone(clientX, hitRect)
      if (zone !== 'center') {
        clearMergeTimerAndIntent()
        return
      }

      const candidateKey = `${hitContainerId}::${hitKind}::${hitNodeId}`
      if (pendingMergeKeyRef.current === candidateKey) return

      clearMergeTimerAndIntent()
      pendingMergeKeyRef.current = candidateKey
      pendingMergeRectRef.current = hitRect
      const nextTarget: DiyMergeTargetState = {
        nodeId: hitNodeId,
        nodeKind: hitKind,
        containerId: hitContainerId,
      }
      mergeTimerRef.current = setTimeout(() => {
        mergeTimerRef.current = null
        if (pendingMergeKeyRef.current === candidateKey) {
          setDiyMergeTarget(nextTarget)
        }
      }, MERGE_HOVER_DELAY_MS)
    },
    [clearMergeTimerAndIntent],
  )

  useEffect(() => {
    if (!isDragging || !activeCard) {
      clearMergeTimerAndIntent()
      return
    }
    // 拖拽中指针移动时评估是否落在合并热区
    const onPointerMove = (e: PointerEvent) => {
      evaluateMergeHotzoneAt(e.clientX, e.clientY)
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true, capture: true })
    return () => {
      window.removeEventListener('pointermove', onPointerMove, { capture: true })
      clearMergeTimerAndIntent()
    }
  }, [isDragging, activeCard, evaluateMergeHotzoneAt, clearMergeTimerAndIntent])

  const sensors = useMemo(
    () => [
      // Phase 1：为卡片本体自由拖拽定制 preventActivation：
      // @dnd-kit/dom 默认 preventActivation 会拦截 <a> 覆盖层上的 pointerdown，
      // 导致整卡拖拽无法激活。在 DIY 编辑态下 <a> 跳转已被拦截，因此卡片拖拽
      // 仅排除浮动编辑胶囊条与原生按钮/输入框，让整卡任意空白/标题区域按住即拖。
      PointerSensor.configure({
        // 拖拽激活守卫：点到按钮、输入框等交互元素时不启动拖拽
        preventActivation(event, source) {
          // Alt+起手是框选意图（bento-marquee-overlay 的 Alt 任意位置起手）：
          // 传感器一旦激活，document 级 pointermove 会 stopPropagation，
          // 框选的 window 级监听被饿死、选框永不出现（#335 DIY CI 3.3 红：
          // 起手点落在拖拽把手时卡片拖拽抢先激活，本地 Chrome 渠道偶过、
          // CI headless shell 恒败）。Alt 按下时拖拽一律让行框选。
          if (event.altKey) return true
          const target = event.target
          if (!(target instanceof Element)) return false
          if (source.type === 'card') {
            if (target.closest('[data-diy-card-capsule="true"]')) return true
            if (target.closest('button, input, textarea, select, [role="menuitem"]')) return true
            return false
          }
          if (source.type === 'widget') {
            // §4.2：模块化画布整卡拖拽（旧 RGL 鼠标通道的等价面）：
            // 交互元素与缩放手柄不启动拖拽；左上角排序手柄本身可拖
            if (target.closest('[data-diy-sort-handle]')) return false
            if (target.closest('button, a, input, textarea, select, [data-resize-handle], [role="menuitem"]')) return true
            return false
          }
          if (target === source.element || target === source.handle) return false
          if (source.handle?.contains(target)) return false
          return Boolean(target.closest('button, a, input, textarea, select, [role="button"]'))
        },
      }),
      KeyboardSensor.configure({}),
    ],
    [],
  )

  /**
   * 播报里拖拽源的显示名：分类拖拽源的 data 里有 title（手柄传的分类名），
   * 没有就回退 categoryId——绝不能把「cat-xxx」这种 id 念给读屏用户。
   */
  const displayTitle = useCallback((source: NonNullable<ReturnType<typeof readDiyDragData>>) => {
    return source.kind === 'category' ? (source.title ?? source.categoryId) : source.title
  }, [])

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const source = readDiyDragData(event.operation.source)
    lastOverTargetRef.current = null
    lastCardDropTargetRef.current = null
    clearMergeTimerAndIntent()
    if (!source) return
    setIsDragging(true)
    if (source.kind === 'card') {
      const curSelected = getHomeDiySelectionSnapshot().selectedItems
      const isPartOfMultiSelect =
        (source.nodeKind ?? 'site') === 'site' &&
        curSelected.length > 1 &&
        curSelected.some((it) => it.itemId === source.siteId)
      const enriched: DiyCardDragData = isPartOfMultiSelect
        ? { ...source, batchSiteIds: curSelected.map((it) => it.itemId) }
        : source
      setActiveCard(enriched)
      // Phase 2 双层拖拽全局互斥锁：拖卡片时锁死外层 Bento 网格，避免误拖整个分类区块
      setActiveDragLayer('card')
    } else {
      setActiveCard(null)
    }
    // 模块级标记与 isDragging 同步：跨标签通道回调在 React 渲染之外，
    // 读这份标记决定远端改动是合并还是排队（见 diy-drag.ts）。
    setDiyDragActive(true)
    const title = displayTitle(source)
    setAnnouncement(buildDragAnnouncement('start', { title }))
  }, [displayTitle, setActiveDragLayer, clearMergeTimerAndIntent])

  const handleDragMove = useCallback(
    (event: DragMoveEvent) => {
      const pos = event.operation.position?.current
      if (!pos) return
      evaluateMergeHotzoneAt(pos.x, pos.y, event.operation.target as never)
    },
    [evaluateMergeHotzoneAt],
  )

  const handleDragOver = useCallback((event: DragOverEvent) => {
    const pos = event.operation.position?.current
    if (pos) {
      evaluateMergeHotzoneAt(pos.x, pos.y, event.operation.target as never)
    }
    const source = readDiyDragData(event.operation.source)
    const target = readDiyDragData(event.operation.target)
    if (!source || !target) return
    if (source.kind === 'card') {
      if (target.kind === 'card' && (target.nodeId ?? target.siteId) !== (source.nodeId ?? source.siteId)) {
        lastCardDropTargetRef.current = target
      } else if (target.kind === 'category') {
        // 仅在尚未命中该分类内具体卡片时记录分类级落点，避免覆盖精准索引
        const prev = lastCardDropTargetRef.current
        const prevContainer =
          prev?.kind === 'card' ? (prev.containerId ?? prev.sourceCategoryId) : prev?.categoryId
        if (!prev || prev.kind !== 'card' || prevContainer !== target.categoryId) {
          lastCardDropTargetRef.current = target
        }
      }
    }
    // 同一落点反复播报会吵死读屏用户：只在落点变化时报一次。
    const targetKey = target.kind === 'category' ? `category:${target.categoryId}` : target.kind
    if (lastOverTargetRef.current === targetKey) return
    lastOverTargetRef.current = targetKey
    const title = displayTitle(source)
    const toLabel =
      target.kind === 'category'
        ? `「${target.title ?? target.categoryId}」分类`
        : target.kind === 'widget'
          ? `「${target.title}」小组件`
          : undefined
    setAnnouncement(buildDragAnnouncement('over', { title, toLabel }))
  }, [displayTitle, evaluateMergeHotzoneAt])

  const handleDragEndInner = useCallback(
    (event: DragEndEvent) => {
      const source = readDiyDragData(event.operation.source)
      const rawTarget = readDiyDragData(event.operation.target)
      const projection = readSortableProjection(event.operation.source)
      const lastRecordedTarget = lastCardDropTargetRef.current
      const activeMergeIntent = getDiyMergeTarget()
      const draggedSnapshot = activeCardRef.current
      lastOverTargetRef.current = null
      lastCardDropTargetRef.current = null
      clearMergeTimerAndIntent()
      setIsDragging(false)
      setActiveCard(null)
      if (externalOnDragEnd) externalOnDragEnd(event)

      if (!source) return
      const title = displayTitle(source)
      if (event.canceled) {
        setAnnouncement(buildDragAnnouncement('cancel', { title }))
        return
      }

      if (enableCardDrops && source.kind === 'card') {
        const sourceContainerId = source.containerId ?? source.sourceCategoryId ?? ''
        const sourceNodeId = source.nodeId ?? source.siteId
        const effectiveTarget: DiyCardDragData | DiyCategoryDropData | null =
          rawTarget &&
          (rawTarget.kind === 'category' ||
            (rawTarget.kind === 'card' && (rawTarget.nodeId ?? rawTarget.siteId) !== sourceNodeId))
            ? rawTarget
            : lastRecordedTarget

        // 0. Phase 3 悬停合并意图：在目标卡片/文件夹中心热区持续驻留 >=400ms 后松手 → 原子合并
        // 落点复核：合并意图由悬停计时器设置，但 pointermove 在主线程繁忙时会被浏览器
        // 合并/延迟，指针已离开中心区而意图未及时清除的残留会误合并。松手时以最终坐标
        // 对目标当前视觉矩形重新判定中心区，不在中心区则按普通重排处理。
        const dropPos = event.operation.position?.current
        const mergeIntentStillCentered = (() => {
          if (!activeMergeIntent || !dropPos) return Boolean(activeMergeIntent)
          const selector =
            activeMergeIntent.nodeKind === 'folder'
              ? `[data-dnd-folder="${CSS.escape(activeMergeIntent.nodeId)}"]`
              : `[data-dnd-card="${CSS.escape(activeMergeIntent.nodeId)}"]`
          const el = document.querySelector<HTMLElement>(selector)
          if (!el) return false
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return false
          const insideY = dropPos.y >= r.top - 6 && dropPos.y <= r.top + r.height + 6
          const insideX = dropPos.x >= r.left && dropPos.x <= r.left + r.width
          return (
            insideX &&
            insideY &&
            classifyCardHoverZone(dropPos.x, { left: r.left, width: r.width }) === 'center'
          )
        })()
        if (
          isEditingLayout &&
          activeMergeIntent &&
          mergeIntentStillCentered &&
          canMergeDragNodes(source.nodeKind, activeMergeIntent.nodeKind) &&
          !(draggedSnapshot?.batchSiteIds && draggedSnapshot.batchSiteIds.length > 1)
        ) {
          const targetContainerId = activeMergeIntent.containerId
          const targetCardsInDom = Array.from(
            document.querySelectorAll<HTMLElement>(
              `[data-diy-container="${CSS.escape(targetContainerId)}"][data-dnd-card]`,
            ),
          )
            .map((el) => el.getAttribute('data-dnd-card') || '')
            .filter(Boolean)

          const targetCardData =
            effectiveTarget?.kind === 'card' && (effectiveTarget.nodeId ?? effectiveTarget.siteId) === activeMergeIntent.nodeId
              ? effectiveTarget
              : null
          const sharedTag = source.tags?.find((t) => targetCardData?.tags?.includes(t))
          const defaultFolderTitle = sharedTag ? `${sharedTag}精选` : '新建工具组'

          const merged = mergeSiteIntoTarget({
            sourceSiteId: source.siteId,
            sourceContainerId,
            targetCategoryId: targetContainerId,
            targetContainerId,
            targetNodeId: activeMergeIntent.nodeId,
            sourceDisplayedIds: source.displayedSiteIds ?? source.displayedIds ?? [source.siteId],
            targetDisplayedIds:
              targetCardData?.displayedSiteIds ??
              targetCardData?.displayedIds ??
              (targetCardsInDom.length > 0 ? targetCardsInDom : [activeMergeIntent.nodeId]),
            defaultFolderTitle,
          })
          if (merged) {
            toast({
              title: merged.created ? '📁 已合并为微型文件夹' : '📁 已移入文件夹',
              description: merged.created
                ? `已将「${title}」合并为「${defaultFolderTitle}」，点击可展开或重命名（按 Ctrl+Z 可撤销）`
                : `已将「${title}」加入该文件夹（按 Ctrl+Z 可撤销）`,
            })
            setAnnouncement(buildDragAnnouncement('end', { title, toLabel: '微型文件夹' }))
            return
          }
        }

        // 0.5 Phase 3 多选批量原子拖拽：带走全部 selectedItems 一次性插入目标分类
        const batchSiteIds = draggedSnapshot?.batchSiteIds
        if (isEditingLayout && batchSiteIds && batchSiteIds.length > 1 && effectiveTarget) {
          const targetContainerId =
            effectiveTarget.kind === 'category'
              ? effectiveTarget.categoryId
              : (effectiveTarget.containerId ?? effectiveTarget.sourceCategoryId ?? '')
          if (targetContainerId) {
            const targetDisplayed =
              effectiveTarget.kind === 'card'
                ? (effectiveTarget.displayedSiteIds ?? effectiveTarget.displayedIds ?? [])
                : Array.from(
                    document.querySelectorAll<HTMLElement>(
                      `[data-diy-container="${CSS.escape(targetContainerId)}"][data-dnd-card]`,
                    ),
                  )
                    .map((el) => el.getAttribute('data-dnd-card') || '')
                    .filter(Boolean)
            const targetIndex =
              effectiveTarget.kind === 'card'
                ? Math.max(0, targetDisplayed.indexOf(effectiveTarget.siteId))
                : 0
            const sourceContainerMap = new Map<string, { containerId: string; displayedIds: readonly string[] }>()
            // 源容器列表优先用拖拽锚点的全量 displayedSiteIds：DOM 查询只能拿到
            // 折叠渲染窗口，用窗口当全量写回会丢站（1.2/3.3 同根因）。多容器选中
            // 时只有锚点所在容器有全量，其余容器仍用 DOM 窗口（写回层会再与已存
            // 全量顺序合并兜底）。
            const anchorContainerId =
              draggedSnapshot?.containerId ?? draggedSnapshot?.sourceCategoryId ?? ''
            const anchorFullIds =
              draggedSnapshot?.displayedSiteIds ?? draggedSnapshot?.displayedIds ?? []
            for (const sel of getHomeDiySelectionSnapshot().selectedItems) {
              if (sel.blockId === anchorContainerId && anchorFullIds.length > 0) {
                sourceContainerMap.set(sel.itemId, {
                  containerId: sel.blockId,
                  displayedIds: anchorFullIds,
                })
                continue
              }
              const containerIds = Array.from(
                document.querySelectorAll<HTMLElement>(
                  `[data-diy-container="${CSS.escape(sel.blockId)}"][data-dnd-card]`,
                ),
              )
                .map((el) => el.getAttribute('data-dnd-card') || '')
                .filter(Boolean)
              sourceContainerMap.set(sel.itemId, {
                containerId: sel.blockId,
                displayedIds: containerIds.length > 0 ? containerIds : [sel.itemId],
              })
            }
            const ok = moveBatchSitesToCategory({
              siteIds: batchSiteIds,
              sourceContainerMap,
              targetCategoryId: targetContainerId,
              targetContainerId,
              targetIndex,
              targetDisplayedIds: targetDisplayed,
            })
            if (ok) {
              toast({
                title: `🔄 已批量移动 ${batchSiteIds.length} 张卡片`,
                description: '已按原相对顺序原子落位（按 Ctrl+Z 可一次性全部撤回）',
              })
              setAnnouncement(buildDragAnnouncement('end', { title: `${batchSiteIds.length} 张卡片`, toLabel: '目标分类' }))
              return
            }
          }
        }

        // 1. 优先识别 useSortable 乐观重排结果：
        //    同容器内拖动后 OptimisticSortingPlugin 可能将 target 置为 source 自身，
        //    此时 projection.initialIndex -> projection.index 是最精准的最终槽位。
        const projectedSameGroup =
          projection != null &&
          sourceContainerId !== '' &&
          (!projection.group || !projection.initialGroup || projection.group === projection.initialGroup)
        const targetIsDifferentContainer =
          effectiveTarget != null &&
          ((effectiveTarget.kind === 'category' && effectiveTarget.categoryId !== sourceContainerId) ||
            (effectiveTarget.kind === 'card' &&
              (effectiveTarget.containerId ?? effectiveTarget.sourceCategoryId ?? '') !== sourceContainerId))

        if (
          projectedSameGroup &&
          !targetIsDifferentContainer &&
          projection.index !== projection.initialIndex &&
          source.displayedIds &&
          source.displayedIds.length > 1
        ) {
          const fromIdx = source.displayedIds.indexOf(sourceNodeId)
          const clampedTo = Math.max(0, Math.min(projection.index, source.displayedIds.length - 1))
          if (fromIdx !== -1 && fromIdx !== clampedTo) {
            const nextOrder = [...source.displayedIds]
            const [moved] = nextOrder.splice(fromIdx, 1)
            nextOrder.splice(clampedTo, 0, moved)
            if (source.displayedSiteIds) {
              reorderBlockItemNodes(sourceContainerId, nextOrder, source.displayedSiteIds)
            } else {
              reorderSiteInCategory(sourceContainerId, nextOrder)
            }
            setAnnouncement(buildDragAnnouncement('end', { title, toLabel: `第 ${clampedTo + 1} 位` }))
            return
          }
        }

        if (effectiveTarget) {
          const resolvedTarget: DiyCardDragData | DiyCategoryDropData =
            effectiveTarget.kind === 'card' &&
            projection &&
            projection.group &&
            projection.group === (effectiveTarget.containerId ?? effectiveTarget.sourceCategoryId)
              ? { ...effectiveTarget, index: projection.index }
              : effectiveTarget

          const targetCatId =
            resolvedTarget.kind === 'category'
              ? resolvedTarget.categoryId
              : (resolvedTarget.containerId ?? resolvedTarget.sourceCategoryId ?? '')
          const targetCustomCat = customCategories.find((c) => c.id === targetCatId)
          const targetHasSite = Boolean(
            targetCustomCat?.items.some(
              (item) => item.href === source.href || item.title === source.title || item.id === source.siteId,
            ),
          )
          const plan = resolveCardSortDrop({
            source: { ...source, siteId: sourceNodeId },
            target:
              resolvedTarget.kind === 'card'
                ? { ...resolvedTarget, siteId: resolvedTarget.nodeId ?? resolvedTarget.siteId }
                : resolvedTarget,
            isEditing: isEditingLayout,
            targetHasSite,
          })

          if (plan.action === 'reorder') {
            if (source.displayedSiteIds) {
              reorderBlockItemNodes(plan.containerId, plan.orderedIds, source.displayedSiteIds)
            } else {
              reorderSiteInCategory(plan.containerId, plan.orderedIds)
            }
            setAnnouncement(buildDragAnnouncement('end', { title, toLabel: `第 ${plan.toIndex + 1} 位` }))
            return
          }

          // 文件夹不支持跨分类单卡移动/收录，仅同分类内重排
          if (source.nodeKind === 'folder') {
            setAnnouncement(buildDragAnnouncement('nochange', { title }))
            return
          }

          if (plan.action === 'collect') {
            if (!isSafeSiteHref(source.href)) {
              toast({
                title: '⚠️ 拖拽收录已拦截',
                description: '该卡片地址不安全，仅允许 http/https 或站内路径。',
              })
              setAnnouncement(`「${title}」的地址不安全，已拦截收录。`)
              return
            }
            const outcome = addSiteToCustomCategory(plan.targetCategoryId, {
              id: createCustomSiteId(),
              title: source.title,
              href: source.href,
              description: source.description || undefined,
              icon: source.icon || undefined,
            })
            if (outcome === 'missing') {
              toast({ title: 'ℹ️ 目标分类已不存在', description: '收录未执行，请重新选择目标分类。' })
              setAnnouncement(`「${title}」未收录：目标分类已不存在。`)
            } else if (outcome === 'failed') {
              toast({
                title: '这一下没能保存',
                description: '浏览器拒绝写入本地存储（隐私模式或空间已满），刷新后这条收录会消失。',
                variant: 'destructive',
              })
              setAnnouncement(`「${title}」收录失败，浏览器拒绝写入本地存储。`)
            } else if (outcome === 'duplicate') {
              toast({ title: 'ℹ️ 站点已存在', description: `「${title}」已在目标分类中。` })
              setAnnouncement(`「${title}」已在目标分类中，没有重复收录。`)
            } else {
              toast({
                title: '📥 拖拽收录成功',
                description: `已成功将站点「${title}」收录进专属分类！`,
              })
              setAnnouncement(buildDragAnnouncement('end', { title, toLabel: plan.targetLabel ?? '目标分类' }))
            }
            return
          }

          if (plan.action === 'move-to-index') {
            moveSiteToCategoryAtIndex({
              siteId: source.siteId,
              sourceContainerId: plan.sourceContainerId,
              targetCategoryId: plan.targetCategoryId,
              targetContainerId: plan.targetContainerId,
              targetIndex: plan.targetIndex,
              sourceDisplayedIds: source.displayedSiteIds ?? plan.sourceDisplayedIds,
              targetDisplayedIds:
                resolvedTarget.kind === 'card'
                  ? (resolvedTarget.displayedSiteIds ?? plan.targetDisplayedIds)
                  : plan.targetDisplayedIds,
            })
            toast({
              title: '🔄 跨分类精准落位成功',
              description: `已将「${title}」移至目标分组第 ${plan.targetIndex + 1} 位（按 Ctrl+Z 可撤销）`,
            })
            setAnnouncement(
              buildDragAnnouncement('end', {
                title,
                toLabel: `${plan.targetLabel ?? '目标分类'}第 ${plan.targetIndex + 1} 位`,
              }),
            )
            return
          }

          setAnnouncement(buildDragAnnouncement('nochange', { title }))
          return
        }
      }

      setAnnouncement(buildDragAnnouncement('end', { title }))
    },
    [
      externalOnDragEnd,
      enableCardDrops,
      customCategories,
      isEditingLayout,
      addSiteToCustomCategory,
      reorderSiteInCategory,
      reorderBlockItemNodes,
      moveSiteToCategoryAtIndex,
      moveBatchSitesToCategory,
      mergeSiteIntoTarget,
      clearMergeTimerAndIntent,
      displayTitle,
    ],
  )

  /**
   * 拖拽结束的收尾（W2-6）：本地落点提交（分类重排 / 卡片收录 / 重归类）
   * 都在 inner 里同步完成，finally 再清拖拽标记、放出拖拽中排队的远端
   * 改动——合并发生在最终本地状态之上，不会被拖拽提交盖掉；取消的拖拽
   * 同样走这里（inner 里 early return 也会进 finally）。
   */
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      try {
        handleDragEndInner(event)
      } finally {
        setActiveDragLayer('none')
        setDiyDragActive(false)
        flushPendingLayoutSyncMessages()
      }
    },
    [handleDragEndInner, setActiveDragLayer],
  )

  // provider 卸载时拖拽不可能再继续：清标记、放出排队的远端改动，
  // 避免标记卡在 true 让此后的跨标签合并永远排队。
  useEffect(() => {
    return () => {
      setActiveDragLayer('none')
      setDiyDragActive(false)
      flushPendingLayoutSyncMessages()
    }
  }, [setActiveDragLayer])

  return (
    <DragDropProvider
      sensors={sensors}
      plugins={(defaults) => withoutAccessibilityPlugin(defaults)}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
    >
      <DiyDragActiveContext.Provider value={isDragging}>
        {children}
      </DiyDragActiveContext.Provider>
      {/* Phase 1 & 2 & 3：DragOverlay 脱离文档流并置于顶层（z-[9999]），纯位移零 scaleX/scaleY 拉伸；批量拖拽展示叠层与计数徽章 */}
      <DragOverlay dropAnimation={null} className="z-[9999]">
        {activeCard ? (
          <div className="relative pointer-events-none">
            {activeCard.batchSiteIds && activeCard.batchSiteIds.length > 1 && (
              <>
                <div
                  aria-hidden="true"
                  className="absolute inset-0 translate-x-2 translate-y-2 rounded-xl border border-primary/35 bg-card/75 shadow-lg"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 translate-x-1 translate-y-1 rounded-xl border border-primary/45 bg-card/85 shadow-xl"
                />
              </>
            )}
            <div
              data-diy-drag-overlay="true"
              className="pointer-events-none relative z-[9999] flex max-w-[260px] items-center gap-2.5 rounded-xl border-2 border-primary/60 bg-card/95 px-3 py-2.5 shadow-2xl backdrop-blur-md ring-2 ring-primary/20"
            >
              {activeCard.batchSiteIds && activeCard.batchSiteIds.length > 1 && (
                <span
                  data-testid="drag-overlay-badge"
                  className="absolute -right-2.5 -top-2.5 z-10 rounded-full bg-destructive px-2 py-0.5 text-[10px] font-bold text-destructive-foreground shadow-md"
                >
                  已选 {activeCard.batchSiteIds.length} 项
                </span>
              )}
              <DiyDragOverlayIcon icon={activeCard.icon} nodeKind={activeCard.nodeKind} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-foreground">{activeCard.title}</div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {activeCard.batchSiteIds && activeCard.batchSiteIds.length > 1
                    ? '松手批量移至目标分类'
                    : (activeCard.nodeKind ?? 'site') === 'folder'
                      ? '松手调整文件夹顺序'
                      : '松手排序 · 悬停卡片中心合并文件夹'}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </DragOverlay>
      {/* 读屏拖拽说明（全页一份）与操作播报（aria-live） */}
      <p id={DIY_DRAG_INSTRUCTIONS_ID} className="sr-only">
        {KEYBOARD_DRAG_INSTRUCTIONS}
      </p>
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </DragDropProvider>
  )
}

/* ------------------------------------------------------------------ *
 * 导航卡片：可拖拽包装器（section 在编辑态动态 import 本模块后使用）
 * ------------------------------------------------------------------ */

interface DiyDraggableCardProps {
  data: DiyCardDragData
  className?: string
  children: ReactNode
}

/**
 * 过滤掉 @dnd-kit/dom/sortable 默认的 OptimisticSortingPlugin：
 * 该插件在跨容器 dragOver 时直接调用 insertAdjacentElement 把 React 管理的
 * DOM 节点私自挪进目标容器，导致 React 在 dragEnd 提交状态更新卸载源卡片时抛出
 * `NotFoundError: Failed to execute 'removeChild' on 'Node'`。
 * 保留 SortableKeyboardPlugin（无障碍键盘排序），视觉拖拽与占位由 DragOverlay + React 状态驱动。
 */
const CARD_SORTABLE_PLUGINS: NonNullable<Parameters<typeof useSortable>[0]['plugins']> = (defaults) =>
  defaults.filter((plugin) => !String(plugin).includes('initialGroup'))

/**
 * 可拖拽 DIY 卡片：sortable 排序容器，拖拽中半透明并禁用外层区块交互。
 * @param data 卡片拖拽数据
 * @param className 附加类名
 * @param children 卡片内容
 * @returns 可拖拽卡片容器
 */
export function DiyDraggableCard({ data, className, children }: DiyDraggableCardProps) {
  const activeDragLayer = useDiyActiveDragLayer()
  const isOuterBlockInteracting =
    activeDragLayer === 'block' || activeDragLayer === 'resize' || activeDragLayer === 'marquee'
  const containerId = data.containerId ?? data.sourceCategoryId ?? 'default'
  const nodeId = data.nodeId ?? data.siteId
  // Phase 1 & 2 & 3：useSortable 纯位移无 scaleX/scaleY 拉伸，配合 bentoSpanGridClass 与 grid-flow-dense 实现异形卡流畅混排
  const { ref, handleRef, isDragging, isDropTarget } = useSortable({
    id: `card:${nodeId}`,
    index: data.index ?? 0,
    group: containerId,
    type: 'card',
    accept: ['card'],
    disabled: isOuterBlockInteracting,
    // 卡片碰撞优先级高于外层分类区块（1），确保悬停在目标卡片上时精准命中索引，
    // 悬停在空分类或留白处时才回落到分类级落点。
    collisionPriority: 3,
    plugins: CARD_SORTABLE_PLUGINS,
    data,
  })
  return (
    <div
      ref={ref}
      data-dnd-card={data.nodeKind === 'folder' ? undefined : data.siteId}
      data-dnd-folder={data.nodeKind === 'folder' ? nodeId : undefined}
      data-diy-draggable={nodeId}
      data-diy-container={containerId}
      data-bento-span={data.span ?? '1x1'}
      data-diy-dragging={isDragging ? 'true' : undefined}
      onMouseDown={(e) => {
        // 阻止 mousedown 冒泡至外层 react-grid-layout（react-draggable 监听 mousedown）
        e.stopPropagation()
      }}
      style={{ touchAction: 'manipulation' }}
      className={cn(
        'js-block-no-drag relative h-full select-none transition-shadow duration-150 hover:z-30 focus-within:z-30',
        bentoSpanGridClass(data.span),
        isOuterBlockInteracting
          ? 'pointer-events-none'
          : 'cursor-grab active:cursor-grabbing',
        isDragging && 'opacity-35 rounded-xl ring-2 ring-dashed ring-primary/50',
        !isDragging &&
          isDropTarget &&
          'rounded-xl ring-2 ring-info/80 ring-offset-1 before:pointer-events-none before:absolute before:-left-2 before:top-1.5 before:bottom-1.5 before:z-40 before:w-1 before:rounded-full before:bg-info before:shadow-sm',
        className,
      )}
    >
      <DiyDragHandleContext.Provider value={handleRef}>{children}</DiyDragHandleContext.Provider>
    </div>
  )
}

/**
 * 分类拖拽手柄：按住拖到别的分类落点上重排。由 category-in-situ-controls
 * 以组件 prop 接入（该文件绝不能静态 import 本文件，否则 133KB 进首屏）。
 * 调用方只在 dnd-kit chunk 已加载时传（dragKit?.DiyCategoryDragGrip）。
 */
export function DiyCategoryDragGrip({
  categoryId,
  isCustom,
  title,
}: {
  categoryId: string
  isCustom: boolean
  title: string
}) {
  const { ref: dragRef } = useDraggable({
    id: `category:${categoryId}`,
    type: 'category',
    // title 进 data：provider 播报念分类名，不念 categoryId
    data: { kind: 'category', categoryId, isCustom, title },
  })
  return (
    <button
      type="button"
      ref={dragRef}
      // 原生 button：自带按钮语义；tabIndex={0} 让它进 Tab 序列——
      // KeyboardSensor 只在手柄元素本身收到 keydown 时才激活（它监听的是
      // handle 元素上的 keydown，event.target 必须是手柄自己），
      // 不可聚焦的 div 按 Space 永远到不了传感器。
      tabIndex={0}
      style={{ touchAction: 'none' }}
      aria-label={`拖动排序分类：${title}（聚焦后按空格开始，方向键移动，回车放下，Esc 取消）`}
      aria-describedby={DIY_DRAG_INSTRUCTIONS_ID}
      title={`按住拖拽调整「${title}」在页面上的排列位置`}
      className="flex items-center justify-center h-8 w-8 rounded-md cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
    >
      <GripVertical className="w-3.5 h-3.5" />
    </button>
  )
}

/* ------------------------------------------------------------------ *
 * 分类区块：可落下目标（section 在编辑态动态 import 本模块后使用）
 *
 * 刻意渲染 null：落点就是 section 本身（element 传 section 的 ref），
 * 不包一层 div——包一层会打断父级网格的 col-span（section 必须是
 * 网格的直接子元素）。isDropTarget 经回调回传给 section 做高亮。
 * ------------------------------------------------------------------ */

interface DiyCategoryDropTargetProps {
  data: DiyCategoryDropData
  element: React.RefObject<Element | null>
  onDropTargetChange: (isDropTarget: boolean) => void
}

/**
 * 分类投放目标探针：监听卡片是否悬停在本分类上，变化时通知父组件；自身不渲染。
 * @param data 分类投放数据
 * @param element 目标元素 ref
 * @param onDropTargetChange 悬停态变化回调
 * @returns null
 */
export function DiyCategoryDropTarget({
  data,
  element,
  onDropTargetChange,
}: DiyCategoryDropTargetProps) {
  const { isDropTarget } = useDroppable({
    id: `category:${data.categoryId}`,
    accept: ['card', 'category'],
    collisionPriority: 1,
    data,
    element,
  })
  const prevRef = useRef(isDropTarget)
  useEffect(() => {
    if (prevRef.current !== isDropTarget) {
      prevRef.current = isDropTarget
      onDropTargetChange(isDropTarget)
    }
  }, [isDropTarget, onDropTargetChange])
  return null
}

/* ------------------------------------------------------------------ *
 * 画布小组件：可排序包装器（§4.2 后为画布唯一拖拽通道）
 *
 * 位置关系：CSS grid 单元格（DiyCssGrid 的 wrapper）只管 span 定位，
 * useSortable 的 ref 挂在内层 div 上管拖拽 transform，互不抢。
 * 指针整卡可拖（provider 的 preventActivation 排除交互元素与
 * 缩放手柄）；左上角手柄按钮是键盘通道的聚焦入口。
 * ------------------------------------------------------------------ */

interface DiySortableWidgetProps {
  data: DiyWidgetDragData
  group: string
  disabled?: boolean
  className?: string
  children: ReactNode
}

/**
 * 可排序小组件：带拖动手柄，键盘聚焦后空格开始、方向键移动、回车放下、Esc 取消。
 * @param data 小组件拖拽数据
 * @param group 排序分组
 * @param disabled 是否禁用拖拽
 * @param className 附加类名
 * @param children 组件内容
 * @returns 可排序小组件容器
 */
export function DiySortableWidget({
  data,
  group,
  disabled = false,
  className,
  children,
}: DiySortableWidgetProps) {
  const { ref, handleRef, isDragging, isDropTarget } = useSortable({
    id: `widget:${data.widgetId}`,
    index: data.index,
    group,
    data,
    disabled,
  })
  return (
    <div
      ref={ref}
      data-diy-sortable={data.widgetId}
      className={cn(
        'relative h-full',
        !disabled && 'cursor-grab active:cursor-grabbing',
        isDragging && 'opacity-50',
        isDropTarget && 'ring-2 ring-primary ring-offset-2 rounded-2xl',
        className,
      )}
    >
      {!disabled && (
        <button
          type="button"
          ref={handleRef}
          data-diy-sort-handle=""
          style={{ touchAction: 'none' }}
          aria-label={`拖动排序：${data.title}`}
          aria-describedby={DIY_DRAG_INSTRUCTIONS_ID}
          title="拖动排序（按住拖动；键盘：聚焦后按空格开始，方向键移动，回车放下，Esc 取消）"
          className="absolute -top-2 -left-2 z-30 inline-flex h-7 w-7 items-center justify-center rounded-full border border-border/70 bg-background/95 text-muted-foreground shadow-md backdrop-blur-md hover:text-foreground hover:border-primary/60 cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </button>
      )}
      {children}
    </div>
  )
}

/** 通用可落下区（画布容器接调色板拖入用；id/data 由调用方定） */
interface DiyDroppableZoneProps {
  id: string
  data: DiyCategoryDropData | { kind: 'canvas-grid' }
  className?: string
  children: ReactNode
}

/**
 * 可投放区容器：注册为 droppable 并透传子元素。
 * @param id 投放区 id
 * @param data 投放数据
 * @param className 附加类名
 * @param children 子元素
 * @returns 投放区容器
 */
export function DiyDroppableZone({ id, data, className, children }: DiyDroppableZoneProps) {
  const { ref } = useDroppable({ id, data })
  return (
    <div ref={ref} data-diy-droppable={id} className={className}>
      {children}
    </div>
  )
}

export type { DiyCardDragData, DiyCategoryDropData, DiyPaletteDragData, DiyWidgetDragData }
