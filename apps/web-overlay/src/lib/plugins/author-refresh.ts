/**
 * 作者页静默刷新合并（D3#12）：以新首屏为准，已下架/改名条目不再靠旧
 * 列表续命；已加载的更多页（超出新首屏长度的尾部）保留，但与新首屏
 * 同 id 的尾部条目剔除（新数据已在首屏）；total 以服务端为准。
 * 无旧数据时直接用新响应。
 */
export function mergeAuthorRefresh<T extends { id: string }, R extends { items: T[]; total: number }>(
  prev: R | null,
  res: R,
): R {
  if (!prev) return res
  const freshIds = new Set(res.items.map((i) => i.id))
  const extra = prev.items.slice(res.items.length).filter((i) => !freshIds.has(i.id))
  const freshById = new Map(res.items.map((i) => [i.id, i]))
  return {
    ...res,
    items: [...res.items, ...extra.map((i) => freshById.get(i.id) ?? i)],
    total: res.total,
  }
}
