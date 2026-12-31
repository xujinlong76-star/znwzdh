/**
 * 整包写元素校验：navigation / videos 两整包入口共用。
 *
 * 此前两入口只验请求体顶层是 JSON 对象，不验数组元素：
 * - videos 整包 PUT/POST 带 `items:[null]` 时，缩水计数把 null 计为 1 条
 *   反而抬高计数，中枢 writeVideosData 原样落库污染正本，读路径逐个
 *   取字段随之 500；
 * - navigation 整包 `items:[null]` 在类目校验 filter 里取 item.id 直接
 *   抛 TypeError，web 层回 500（应为 400）。
 *
 * 口径只拦结构性污染：类目 / 子类目 / 条目必须是 非 null 对象，
 * items / subCategories 若出现必须是数组。不验 id/title 等业务字段，
 * 避免误伤管理端合法保存（业务校验各入口已有）。
 * 返回错误文案（调用方回 400 不写），合法返回 null。
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateItems(items: unknown, path: string): string | null {
  if (items === undefined) return null
  if (!Array.isArray(items)) return `${path} 必须是数组`
  for (let i = 0; i < items.length; i++) {
    if (!isRecord(items[i])) return `${path}[${i}] 必须是对象`
  }
  return null
}

export function validateNavigationElements(data: unknown): string | null {
  if (!isRecord(data)) return null // 顶层形状由调用方既有校验负责
  const categories = data.navigationItems
  if (categories === undefined) return null
  if (!Array.isArray(categories)) return 'navigationItems 必须是数组'
  for (let i = 0; i < categories.length; i++) {
    const category = categories[i]
    if (!isRecord(category)) return `navigationItems[${i}] 必须是对象`
    const itemError = validateItems(category.items, `navigationItems[${i}].items`)
    if (itemError) return itemError
    const subs = category.subCategories
    if (subs === undefined) continue
    if (!Array.isArray(subs)) return `navigationItems[${i}].subCategories 必须是数组`
    for (let j = 0; j < subs.length; j++) {
      const sub = subs[j]
      if (!isRecord(sub)) return `navigationItems[${i}].subCategories[${j}] 必须是对象`
      const subItemError = validateItems(
        sub.items,
        `navigationItems[${i}].subCategories[${j}].items`,
      )
      if (subItemError) return subItemError
    }
  }
  return null
}
