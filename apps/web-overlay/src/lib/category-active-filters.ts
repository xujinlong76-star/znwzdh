/**
 * 分类页已生效筛选项（走查 A6-①）的纯函数层。
 *
 * 分类 FilterBar 有三个筛选维度——关键词、标签、子分区——它们是交集关系，
 * 但旧版只在各控件自身的高亮上体现，叠加时没有任何地方汇总“当前生效了什么、
 * 是同时满足”。这里把“当前生效的筛选项”算成一张芯片清单，组件只负责渲染与
 * 逐个清除；芯片的清除动作也是纯函数（只清自己那一维），单测钉住。
 *
 * 注意：本文件不碰 DOM（FilterBar 的列表过滤仍是直接操作 #category-sites-list），
 * 只算芯片与清除后的新状态。
 */

export type ActiveCategoryFilterKey = 'query' | 'tag' | 'subcategory'

export interface ActiveCategoryFilterChip {
  key: ActiveCategoryFilterKey
  label: string
}

export interface CategoryFilterState {
  query: string
  tag: string | null
  subcategoryId: string | null
}

/** 当前生效的筛选项（按 关键词 → 标签 → 分区 的固定顺序）；无筛选时为空。 */
export function activeCategoryFilters(
  state: CategoryFilterState,
  subcategoryTitle: string | null,
): ActiveCategoryFilterChip[] {
  const chips: ActiveCategoryFilterChip[] = []
  const q = state.query.trim()
  if (q) chips.push({ key: 'query', label: `关键词「${q}」` })
  if (state.tag) chips.push({ key: 'tag', label: `标签 #${state.tag}` })
  if (state.subcategoryId && subcategoryTitle) {
    chips.push({ key: 'subcategory', label: `分区 ${subcategoryTitle}` })
  }
  return chips
}

/** 只清除一维筛选，其余维度原样保留；清除关键词时一并去掉首尾空白。 */
export function removeActiveCategoryFilter(
  state: CategoryFilterState,
  key: ActiveCategoryFilterKey,
): CategoryFilterState {
  if (key === 'query') return { ...state, query: '' }
  if (key === 'tag') return { ...state, tag: null }
  return { ...state, subcategoryId: null }
}
