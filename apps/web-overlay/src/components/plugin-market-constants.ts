import type { CountSortDegenerateKind } from '@/lib/plugins/marketplace-filters'

/** plugin-market-board 常量（行数棘轮拆分）。 */
export const PAGE_SIZE = 24

export const HERO_BUTTON_FOCUS_VISIBLE =
  'focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2'

export const SORT_DEGENERATE_NOTE: Record<CountSortDegenerateKind, string> = {
  install: '当前列表中安装量均为 0，安装最多排序结果与最新发布一致',
  star: '当前列表中星标均为 0，星标最多排序结果与最新发布一致',
  review: '当前列表中评价均为 0，评分排序结果与最新发布一致',
  trending: '当前列表中安装量、星标、评价与举报均为 0，飙升排序结果与最新发布一致',
}

export const TOPIC_COLLECTIONS = [
  { id: 'all', title: '全部插件', icon: '🌐' },
  { id: 'trending', title: '🔥 飙升榜', sort: 'trending' },
  { id: 'geek', title: '🚀 极客全栈装备', q: '极客' },
  { id: 'search', title: '🔍 快捷直达引擎', kind: 'search-pack' },
  { id: 'devops', title: '📊 生产力工作台', kind: 'workspace-preset' },
  { id: 'theme', title: '🎨 赛博与暗黑美学', kind: 'theme' },
] as const
