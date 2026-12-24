/**
 * 插件市场主板常量与专题高亮判定
 * （从 plugin-market-board.tsx 拆出，文件行数棘轮真实拆分；逻辑原样移动）。
 */
import type { CountSortDegenerateKind, MarketplaceSort } from '@/lib/plugins/marketplace-filters'

export const PAGE_SIZE = 24

// P2-8：hero 6 按钮是 shadcn Button，基底自带 focus-visible:outline-none，
// 会盖掉 globals.css 里 :focus-visible 的 2px solid 焦点框（WCAG 2.4.7，
// Tab 到这 6 个最显眼的入口时键盘用户看不见焦点）。这里显式补回与跳链 /
// 胶囊一致的 solid 2px 焦点框；经 twMerge（cn）实测，outline-solid 会把
// 基底的 outline-none 从最终 class 里合并掉，不是简单叠加。
export const HERO_BUTTON_FOCUS_VISIBLE =
  'focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2'

// 排序退化注明文案：按退化键分四档，只说当前列表里该排序自己的键。
// install/star/review 各只提一键；trending 的键是四项全 0 才注明，故四项并提。
export const SORT_DEGENERATE_NOTE: Record<CountSortDegenerateKind, string> = {
  install: '当前列表中安装量均为 0，安装最多排序结果与最新发布一致',
  star: '当前列表中星标均为 0，星标最多排序结果与最新发布一致',
  review: '当前列表中评价均为 0，评分排序结果与最新发布一致',
  trending: '当前列表中安装量、星标、评价与举报均为 0，飙升排序结果与最新发布一致',
}

// 专题胶囊的 q 必须在种子数据上命中 > 0（listPlugins 按名称 / 简介 / slug / 清单
// 内容子串匹配；命中数为 0 的胶囊点开即空列表，是死入口）。守卫见 apps/api/test/seed-plugins.test.ts
// 「专题胶囊」describe；改 q 前先实测命中数。2026-11-17 B 批复核：q '武器库' 实测 0 命中
// （只剩 2026-11-15 已卸载网址包「前端武器库」的名字残留），改为 '极客'（实测 13 命中）。
export const TOPIC_COLLECTIONS = [
  { id: 'all', title: '全部插件', icon: '🌐' },
  { id: 'trending', title: '🔥 飙升榜', sort: 'trending' },
  { id: 'geek', title: '🚀 极客全栈装备', q: '极客' },
  { id: 'search', title: '🔍 快捷直达引擎', kind: 'search-pack' },
  { id: 'devops', title: '📊 生产力工作台', kind: 'workspace-preset' },
  { id: 'theme', title: '🎨 赛博与暗黑美学', kind: 'theme' },
] as const

/**
 * 按当前筛选条件反推应高亮的专题 id：搜索词优先，其次是类型，再次是排序。
 * @param kind 当前插件类型筛选
 * @param q 当前搜索词
 * @param sort 当前排序
 * @returns 匹配到的专题 id；匹配不到返回空串
 */
export function resolveActiveTopicId(kind: string, q: string, sort: MarketplaceSort): string {
  if (q) {
    const qTopic = TOPIC_COLLECTIONS.find((t) => 'q' in t && t.q === q)
    if (qTopic && (!('kind' in qTopic) || qTopic.kind === kind)) {
      return qTopic.id
    }
    return ''
  }

  if (kind) {
    const kindTopic = TOPIC_COLLECTIONS.find((t) => 'kind' in t && t.kind === kind && !('q' in t))
    if (kindTopic) {
      return kindTopic.id
    }
    return ''
  }

  if (sort === 'trending') {
    return 'trending'
  }

  return 'all'
}

// 热门标签：种子目录真实存在的标签（R2A-2）。旧 7 枚是写死文案，在种子里
// 根本不存在，点开全部返回 0；现每枚都命中真实插件，点击走 q='#tag' 的真实标签查询（R2A-1）。
// 标签云与 0 结果空态共用同一份，避免两处各写一套 drift。
export const HOT_TAGS = ['主题', '组合包', '深色', '工作台', '搜索', 'AI', '生活'] as const
