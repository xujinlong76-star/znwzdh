/**
 * 替换历史的**服务端分页**口径（纯函数，客户端/服务端共用）。
 *
 * 为什么必须分页（2026-12-12 实测）：替换历史独立文件已累积 5969 条，
 * 弹窗一次性 `history.map(...)` 全量渲染 —— 约 1.1 MB DOM、6145 个元素，
 * 打开弹窗即卡死主线程。数据本身不该删（回滚要能查到旧记录），
 * 所以改「服务端分页 + 前端翻页」：首屏只渲染一页（默认 20 条）。
 *
 * 口径一致性：`total` 由服务端按同一份权威历史（独立文件优先）算出，
 * 管理端徽标与弹窗条数都读它，不再一个读内联截断历史、一个读独立文件。
 */

/** 每页条数默认值 */
export const HISTORY_PAGE_SIZE_DEFAULT = 20
/** 每页条数上限：再大就失去分页意义（一页 100 条 ≈ 110 KB DOM，仍可接受） */
export const HISTORY_PAGE_SIZE_MAX = 100

export interface HistoryPagination {
  page: number
  pageSize: number
}

export interface HistoryPage<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

/** URL 查询参数的只读形状（Next 的 request.url 与 URLSearchParams 都满足） */
export interface QueryLike {
  get: (name: string) => string | null
}

// 把任意输入钳成安全的整数页码：非数字/负数/0 一律回落到 fallback
function clampPageInt(raw: string | null, min: number, max: number, fallback: number): number {
  if (raw === null) return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

/**
 * 解析分页参数：`page` 从 1 开始，`pageSize` 钳在 1..HISTORY_PAGE_SIZE_MAX。
 * 非法值一律回落到默认，不报 400 —— 管理端翻页不该因为一个坏参数整页失败。
 */
export function parseHistoryPagination(query: QueryLike): HistoryPagination {
  return {
    page: clampPageInt(query.get('page'), 1, Number.MAX_SAFE_INTEGER, 1),
    pageSize: clampPageInt(query.get('pageSize'), 1, HISTORY_PAGE_SIZE_MAX, HISTORY_PAGE_SIZE_DEFAULT),
  }
}

/**
 * 切出一页并给出总数/总页数。
 *
 * 页码越界（例如回滚后记录变少）不返回空页：钳到最后一页，
 * 否则用户会看到「第 9/8 页、0 条」这种自相矛盾的界面。
 */
export function paginateHistory<T>(records: readonly T[], pagination: HistoryPagination): HistoryPage<T> {
  const total = records.length
  const pageSize = Math.min(HISTORY_PAGE_SIZE_MAX, Math.max(1, Math.floor(pagination.pageSize) || HISTORY_PAGE_SIZE_DEFAULT))
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const page = Math.min(totalPages, Math.max(1, Math.floor(pagination.page) || 1))
  const start = (page - 1) * pageSize
  return {
    items: records.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    totalPages,
  }
}
