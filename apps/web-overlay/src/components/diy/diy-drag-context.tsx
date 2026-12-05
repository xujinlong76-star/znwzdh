/**
 * 拖拽手柄上下文（轻量层，不 import dnd-kit）。
 *
 * 分层原因：dnd-kit 实测约 133 KB（minified），直接 import 进
 * navigation-card 会吃掉首页 / 预算的大半 headroom。所以：
 *   - 卡片 / 分区只 import 这一层（React context + 一个 ref 回调），
 *     零拖拽依赖；
 *   - 真正的 dnd-kit 逻辑在 components/diy/diy-drag-kit.tsx，
 *     由编辑态进入时动态 import（navigation-category-section 里
 *     import()，navigation-content 里由 coordinator 接线 provider）。
 * 没有 provider 时 context 是 null，卡片不渲染拖拽手柄，只留 ⋯ 菜单。
 */
'use client'

import { createContext, useContext, useSyncExternalStore } from 'react'

/**
 * Phase 3：悬停合并文件夹热区目标（模块级外部存储）。
 * 使用 useSyncExternalStore 按 nodeId 精确订阅布尔值，确保 4,500+ 站点下
 * 悬停计时器触发高亮时仅重渲染 1 个目标卡片，零无关分类重渲染。
 */
export interface DiyMergeTargetState {
  nodeId: string
  nodeKind: 'site' | 'folder'
  containerId: string
}

let currentMergeTarget: DiyMergeTargetState | null = null
const mergeListeners = new Set<() => void>()

/**
 * 设置当前 DIY 合并目标：与现值相同时不通知，避免重复渲染。
 * @param next 新的合并目标；null 表示清除
 */
export function setDiyMergeTarget(next: DiyMergeTargetState | null): void {
  if (
    currentMergeTarget?.nodeId === next?.nodeId &&
    currentMergeTarget?.nodeKind === next?.nodeKind &&
    currentMergeTarget?.containerId === next?.containerId
  ) {
    return
  }
  currentMergeTarget = next
  for (const listener of mergeListeners) listener()
}

// 取当前 DIY 合并目标
export function getDiyMergeTarget(): DiyMergeTargetState | null {
  return currentMergeTarget
}

// 订阅合并目标变化，返回取消订阅函数
function subscribeMergeTarget(listener: () => void): () => void {
  mergeListeners.add(listener)
  return () => {
    mergeListeners.delete(listener)
  }
}

/**
 * 判断某节点是否为当前合并目标（订阅外部合并目标状态）。
 * @param nodeId 节点 id，可空
 * @returns 是合并目标返回 true
 */
export function useIsDiyMergeTarget(nodeId: string | undefined): boolean {
  return useSyncExternalStore(
    subscribeMergeTarget,
    () => Boolean(nodeId && currentMergeTarget?.nodeId === nodeId),
    () => false,
  )
}

/**
 * Bento 异形卡 CSS Grid 跨列/跨行类（配合父容器 `@container` + `grid-flow-dense`）：
 * 仅在容器真实宽度 >= 420px（必为 ≥2 列网格）时才启用 col-span-2；
 * 当外层区块缩窄至 390px 移动单列或 4/12 窄区块（<420px）时，自动降级为 col-span-1，严禁撑破边框或横向溢出。
 */
export function bentoSpanGridClass(span: '1x1' | '2x1' | '2x2' | undefined): string {
  if (span === '2x2') return '@[420px]:col-span-2 @[420px]:row-span-2'
  if (span === '2x1') return '@[420px]:col-span-2'
  return ''
}

/**
 * 拖拽手柄的 ref 回调：重型层（DiyDraggableCard）从 useDraggable 拿到
 * handleRef 后经这个 context 交给卡片里的手柄按钮。
 * 卡片渲染手柄按钮时把这个回调挂到 ref 上即可。
 */
type DiyDragHandleRef = (element: Element | null) => void

export const DiyDragHandleContext = createContext<DiyDragHandleRef | null>(null)

/** 卡片里调用：返回 null = 当前没有拖拽会话（不渲染手柄） */
export function useDiyDragHandleRef(): DiyDragHandleRef | null {
  return useContext(DiyDragHandleContext)
}

/**
 * 一次 dnd-kit 拖拽是否正在进行（指针/键盘皆算）。
 *
 * 用途：卡片操作区的方向键漫游（navigation-card 的 handleActionsKeyDown）
 * 必须知道这件事——键盘拖拽进行中（Space 已拿起卡片），←/→/Esc 要交给
 * dnd-kit KeyboardSensor（它在 document 捕获阶段监听），漫游再
 * preventDefault + 挪焦点，方向键就只动焦点、拖不动卡片了。
 * 默认 false（provider 外渲染的卡片沿用旧漫游行为）。
 */
export const DiyDragActiveContext = createContext<boolean>(false)

/** 卡片操作区调用：当前是否有拖拽正在进行 */
export function useDiyDragActive(): boolean {
  return useContext(DiyDragActiveContext)
}

/**
 * 共享重型 diy-drag-kit 模块上下文：
 * 由顶层 NavigationContent 进入 DIY 时动态 import 一次并下发，
 * 避免 18+ 个 NavigationCategorySection 各自触发重复 import() + setState 二次整树重渲染。
 */
type SharedDiyDragKit = typeof import('./diy-drag-kit')
export const DiyDragKitContext = createContext<SharedDiyDragKit | null>(null)

// 取共享 DIY 拖拽工具包上下文（未包 Provider 时返回 null）
export function useSharedDiyDragKit(): SharedDiyDragKit | null {
  return useContext(DiyDragKitContext)
}
