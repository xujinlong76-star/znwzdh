import type { MarketplaceSort } from '@/lib/plugins/marketplace-filters'

const TOPIC_COLLECTIONS = [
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
