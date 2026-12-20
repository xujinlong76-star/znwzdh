/**
 * 分类引用解析与匹配（纯函数，分类页与 proxy 存在性闸共用同一口径）。
 *
 * 原实现在 category-board.tsx；A-03 v2 把真 404 判定前移到 proxy 后，
 * 两处必须逐字同口径，故抽到这里单源维护（改这里等于同时改两处）。
 */

/** ref 既可能是 slug，也可能是还没被 301 干净的 uuid（历史行甚至没有 slug） */
export function resolveCategoryAliasRef(ref: string): string {
  // 与中枢同口径大小写不敏感：大写 slug 外链（/category/AI-CHAT）此前页面 404、
  // 中枢却能解析。slug/id 均为小写形态，归一不影响 uuid。
  const normalized = ref.trim().toLowerCase()
  // 注册表 id 是 reg-{slug} 形、整包分类只有 id 没有 slug：内链若退回 id，
  // 首页 64 条分类链全走 /category/reg-* 非规范形态（2026-12-20 豆包深扫
  // P0 实测，靠 308 跳转兜底、权重与抓取预算白白损耗）。剥 reg- 前缀得
  // slug 再走别名表，内链与 canonical 同形；reg- 本身不是任何现行 slug。
  const bare = normalized.startsWith('reg-') ? normalized.slice(4) : normalized
  return (Object.hasOwn(CATEGORY_SLUG_ALIASES, bare) ? CATEGORY_SLUG_ALIASES[bare] : undefined) ?? bare
}

/**
 * 历史 slug → 中枢现行 slug（A2 实测：9 个一级分类旧 slug 直达 404）。
 * 旧形态来自导航整包/注册表的 reg-* 派生 slug（design-creative 等），
 * 中枢 categories.slug 已是另一套现行 slug（design-and-creative 等）；
 * 首页目录带与已发出的外链仍可能带旧形态。别名只做解析层归一：
 * 页面、proxy 存在性闸、站点取数共用这一处口径，canonical 仍写现行 slug。
 */
export const CATEGORY_SLUG_ALIASES: Record<string, string> = {
  duanju: 'short-drama',
  // ai-chat 是策展数据里链出的旧名，权威注册表里对话助手的 slug 是
  // chat-assistants（2026-12-12 手机端实测 /category/ai-chat 返回 404）。
  'ai-chat': 'chat-assistants',
  'design-creative': 'design-and-creative',
  'productivity-office': 'office-productivity',
  'learning-and-research': 'learning-growth',
  'news-media': 'news-and-media',
  'jobs-and-careers': 'jobs-and-career',
  'media-entertainment': 'entertainment',
  'news-creation': 'content-creation',
  'lifestyle-consumption': 'consumer-life',
  'finance-investing': 'finance-and-investing',
}

/** 在中枢分类列表里按 slug→id 顺序匹配 ref（停用类目不算命中） */
export function matchCategory<T extends { id: string; slug?: string | null; enabled?: boolean }>(
  categories: T[] | null,
  ref: string,
): T | null {
  if (!categories) return null
  const resolved = resolveCategoryAliasRef(ref)
  const normalizedRef = ref.trim().toLowerCase()
  return (
    categories.find((c) => (c.slug === normalizedRef || c.slug === resolved) && c.enabled !== false) ??
    categories.find((c) => (c.id === normalizedRef || c.id === resolved) && c.enabled !== false) ??
    null
  )
}
