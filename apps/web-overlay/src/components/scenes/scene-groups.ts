import type { HubSceneSummary, SceneCost, SceneGroupId, SceneLevel } from '@/lib/server/scenes'

/**
 * 场景分类的展示口径（客户端与详情页共用）。
 *
 * 分类本身由中枢 `/api/scenes` 下发（`group` 字段，单一事实源在 SCENE_PACKS 旁的
 * SCENE_META）。这里的 `LEGACY_GROUP_BY_ID` **只为一件事**：本机/预发还连着旧版
 * 中枢（P2 上线窗口内 /api/scenes 不返回 group）时，Tab 不能让 26 个场景全落进
 * 「生活娱乐」。上线后中枢字段齐了，这张表自然失效，届时可整块删除——
 * 它不是第二份场景清单，只是 26 个 id 到 5 个分类的兼容映射。
 */

interface SceneGroupTab {
  id: SceneGroupId | 'all'
  title: string
}

/** Tab 顺序与中枢 SCENE_GROUPS 一致，`all` 只在页面出现 */
export const SCENE_GROUP_TABS: SceneGroupTab[] = [
  { id: 'all', title: '全部' },
  { id: 'ai', title: 'AI 创作' },
  { id: 'office', title: '职场办公' },
  { id: 'media', title: '内容媒体' },
  { id: 'study', title: '学习编程' },
  { id: 'life', title: '生活娱乐' },
]

export const LEGACY_GROUP_BY_ID: Record<string, SceneGroupId> = {
  'make-drama': 'ai',
  'make-manga-drama': 'ai',
  'generate-video': 'ai',
  'make-music': 'ai',
  'build-agent': 'ai',
  'make-ppt': 'office',
  'data-sheets': 'office',
  'meeting-notes': 'office',
  'translate-doc': 'office',
  'make-resume': 'office',
  'job-interview': 'office',
  'mind-map': 'office',
  'edit-video': 'media',
  'design-poster': 'media',
  'photo-retouch': 'media',
  'write-novel': 'media',
  'write-paper': 'study',
  'learn-english': 'study',
  'learn-coding': 'study',
  'write-code': 'study',
  'exam-prep': 'study',
  'watch-drama': 'life',
  'travel-plan': 'life',
  'online-shopping': 'life',
  'gov-service': 'life',
  'elder-life': 'life',
}

/** 兼容映射派生的前端兜底场景包总数（单一事实源，禁各处硬编码数字） */
export const SCENE_PACK_COUNT = Object.keys(LEGACY_GROUP_BY_ID).length

const KNOWN_GROUP_IDS: ReadonlySet<string> = new Set(['ai', 'office', 'media', 'study', 'life'])

// 取场景所属分组：中枢 group 须在已知集内（版本错位/脏值不得直达样式表），
// 未分组按旧 id 映射（hasOwn 防原型键），兜底 life 分组
export function groupOfScene(scene: Pick<HubSceneSummary, 'id' | 'group'>): SceneGroupId {
  if (scene.group && KNOWN_GROUP_IDS.has(scene.group)) return scene.group
  return (Object.hasOwn(LEGACY_GROUP_BY_ID, scene.id) ? LEGACY_GROUP_BY_ID[scene.id] : undefined) ?? 'life'
}

// 分组 id 转中文标题，找不到兜底「生活娱乐」
export function groupTitle(id: SceneGroupId): string {
  return SCENE_GROUP_TABS.find((t) => t.id === id)?.title ?? '生活娱乐'
}

/** 成本标签：宁可少说，不承诺具体网站的价格 */
export function costLabel(cost: SceneCost | undefined): string | null {
  if (cost === 'free') return '可全程免费'
  if (cost === 'mixed') return '含免费方案'
  if (cost === 'paid') return '部分需付费'
  return null
}

// 难度档位转中文标签：零基础 / 5 分钟上手 / 需动手实操，未知返回 null
export function levelLabel(level: SceneLevel | undefined): string | null {
  if (level === 'starter') return '零基础'
  if (level === 'quick') return '5 分钟上手'
  if (level === 'pro') return '需动手实操'
  return null
}

/** 「第一步：找灵感看热门榜」→「找灵感看热门榜」：卡片上是流程胶囊，不重复序号（中文/阿拉伯数字都认） */
export function stepShortLabel(label: string): string {
  return label.replace(/^第[一二三四五六七八九十百0-9]+步[：:]\s*/, '').trim() || label
}

/** 搜索命中：标题/说明/intro/步骤名/分类名/成本/门槛，大小写与全半角不敏感即可（中文无需分词） */
export function matchesSceneQuery(scene: Pick<HubSceneSummary, 'id' | 'group' | 'title' | 'description' | 'intro' | 'stepLabels' | 'cost' | 'level'>, rawQuery: string): boolean {
  const q = normalizeQuery(rawQuery)
  if (!q) return true
  const cost = costLabel(scene.cost)
  const level = levelLabel(scene.level)
  const haystack = [
    scene.id,
    scene.title,
    scene.description,
    scene.intro,
    ...scene.stepLabels,
    groupTitle(groupOfScene(scene)),
    cost,
    level,
    // 用户搜的是意图，不是我们的小标题：把「免费」「新手」这类说法也铺进检索面，
    // 否则搜「免费」永远命中不了成本口径里的「含免费方案」以外的场景。
    scene.cost === 'free' || scene.cost === 'mixed' ? '免费' : null,
    scene.level === 'starter' || scene.level === 'quick' ? '新手 小白' : null,
  ]
    .filter((x): x is string => Boolean(x))
    .join(' ')
  return normalizeQuery(haystack).includes(q)
}

/** 全半角、大小写、空格都不该影响「搜得到」：ＰＰＴ 与 ppt、make ppt 与 makeppt 视为同一个词 */
function normalizeQuery(input: string): string {
  return input.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}
