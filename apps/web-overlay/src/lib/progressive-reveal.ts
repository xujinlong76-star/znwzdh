/**
 * 分类展开态渐进渲染的纯逻辑（深度研究前端 P1-3，2026-12-04）。
 *
 * 背景：分类区「展开全部」原先一次渲染整组卡片——大组数百张卡在同一帧
 * 挂载，DOM 节点一次增加数千个，长任务直接打在点击的 INP 上。这里把
 * 展开改成「首帧露出首屏量级、余量按帧分片补齐」：
 *
 *   - 首帧张数 = max(预览张数, 一片)，保证点开立刻有可见增量；
 *   - 每帧追加一片，片大小按真实列数取整行倍数（不产生孤儿行，
 *     与 data-grid-folded 的孤儿行断言同口径）；
 *   - 最终张数恒等于组内总数：站数、顺序、筛选语义与一次全量展开逐字一致，
 *     渐进只改变「第几帧出现」，不改变「出现什么」。
 *
 * 本模块只放纯函数：组件负责状态与帧调度，测试在 node 环境直接锁口径。
 */

/** 每帧追加的目标卡片数（深研提案口径：每帧 24 张） */
export const PROGRESSIVE_CHUNK_CARDS = 24

/**
 * 一帧追加的卡片数：目标片大小向上取整到列数的整倍数。
 * 列数未知（<=0）时退回目标值本身——此时网格列数还没落地，
 * 孤儿行断言对 cols=0 本就豁免（见 first-screen.mjs 的同源口径）。
 */
export function progressiveChunkSize(cols: number, target: number = PROGRESSIVE_CHUNK_CARDS): number {
  const safeTarget = Math.max(1, Math.floor(target) || PROGRESSIVE_CHUNK_CARDS)
  if (!Number.isFinite(cols) || cols <= 0) return safeTarget
  const safeCols = Math.max(1, Math.floor(cols))
  return Math.ceil(safeTarget / safeCols) * safeCols
}

/**
 * 展开首帧露出的卡片数：预览张数与一片取大，且不超过总数。
 * 预览张数本身是列数整倍数（computePreviewCountForMode），一片也是，
 * 两者取大仍是整行——首帧不产生孤儿行。
 */
export function initialRevealCount(total: number, previewLimit: number, cols: number): number {
  const safeTotal = Math.max(0, Math.floor(total) || 0)
  if (safeTotal === 0) return 0
  const preview = Number.isFinite(previewLimit) ? Math.max(0, Math.floor(previewLimit)) : 0
  return Math.min(safeTotal, Math.max(preview, progressiveChunkSize(cols)))
}

/** 下一帧的露出张数：当前 + 一片，封顶总数；已达总数时原样返回 */
export function nextRevealCount(current: number, total: number, cols: number): number {
  const safeTotal = Math.max(0, Math.floor(total) || 0)
  const safeCurrent = Math.min(safeTotal, Math.max(0, Math.floor(current) || 0))
  if (safeCurrent >= safeTotal) return safeTotal
  return Math.min(safeTotal, safeCurrent + progressiveChunkSize(cols))
}

/**
 * 完整露出计划：从首帧到全量，每帧的露出张数序列。
 * DOM 预算门禁与测试共用这一份口径——计划里相邻两项的差就是
 * 「单帧最多新增卡片数」，旧实现（一次全量）等价于 [预览, 总数] 两项。
 */
export function revealPlan(total: number, previewLimit: number, cols: number): number[] {
  const safeTotal = Math.max(0, Math.floor(total) || 0)
  if (safeTotal === 0) return [0]
  const plan: number[] = []
  let current = initialRevealCount(safeTotal, previewLimit, cols)
  plan.push(current)
  while (current < safeTotal) {
    current = nextRevealCount(current, safeTotal, cols)
    plan.push(current)
  }
  return plan
}

/** 计划中单帧最大新增卡片数（首帧相对预览的增量也算一帧） */
export function maxFrameCards(plan: readonly number[], previewLimit: number): number {
  const preview = Number.isFinite(previewLimit) ? Math.max(0, Math.floor(previewLimit)) : 0
  let prev = Math.min(preview, plan[0] ?? 0)
  let max = 0
  for (const count of plan) {
    max = Math.max(max, count - prev)
    prev = count
  }
  return max
}
