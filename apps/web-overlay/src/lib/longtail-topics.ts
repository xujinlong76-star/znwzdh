import type { LongtailTopic } from './longtail-topics-types'
import { LONGTAIL_TOPICS_BATCH1 } from './longtail-topics-batch1'
import { LONGTAIL_TOPICS_BATCH2 } from './longtail-topics-batch2'

/**
 * 长尾任务专题总表（2026-12-25 长期C 阶段2：首批 5 + 扩充 15 = 20 专题）。
 */
export const LONGTAIL_TOPICS: readonly LongtailTopic[] = [
  ...LONGTAIL_TOPICS_BATCH1,
  ...LONGTAIL_TOPICS_BATCH2,
]

export function getTopicBySlug(slug: string): LongtailTopic | null {
  const norm = slug.trim().toLowerCase()
  return LONGTAIL_TOPICS.find((t) => t.slug === norm) ?? null
}

export function getRelatedTopics(topic: LongtailTopic): readonly LongtailTopic[] {
  const bySlug = new Map(LONGTAIL_TOPICS.map((t) => [t.slug, t]))
  return topic.relatedSlugs
    .map((s) => bySlug.get(s))
    .filter((t): t is LongtailTopic => Boolean(t) && t!.slug !== topic.slug)
}
