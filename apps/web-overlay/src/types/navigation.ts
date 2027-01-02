export type VideoPlatformType = 'bilibili' | 'youtube' | 'vimeo' | 'ted' | 'dailymotion' | 'peertube' | 'custom'
// Raw types for JSON data (before validation)
export interface VideoStats {
  views?: number
  likes?: number
  coins?: number
  favorites?: number
  danmaku?: number
}

/**
 * 分类采集策略：只保留「真实生效」的字段。
 *
 * 入库门槛不由这里配：严标准写死在 `lib/video-harvest-guard.ts`
 *（播放 5 万 / 1 万+100 赞 / 5000+200 赞+50 弹幕 / 置顶人工精选），
 * 策略文件改数字也绕不过守卫。
 *
 * 删掉的两个死字段（2026-11-13）：
 *   - `minQualityScore`：多平台路径根本不读它（MultiPlatformHarvestOptions 里
 *     注明「仅兼容」），B 站路径拿它去比 qualityScore——而 qualityScore
 *     不可信（库里 4134 条正好都是 65 分）。已由守卫的真实数据判定取代。
 *   - `freshnessHalfLifeDays`：新入库条目的保鲜分在各采集分支里全部写死 90，
 *     策略值只影响「刷新既有条目」这一处；删掉后统一用 90，与新条目一致，
 *     默认策略（90 天）下的行为不变。
 */
export interface VideoHarvestPolicy {
  enabled: boolean
  keywords: string[]
  platforms?: VideoPlatformType[]
  maxItems?: number
  minDurationSec?: number
  autoReplaceOutdated?: boolean
}

export interface VideoReplacementRecord {
  id: string
  timestamp: number
  categoryId: string
  categoryTitle: string
  subCategoryId?: string
  subCategoryTitle?: string
  oldItem: NavigationSubItem
  newItem: NavigationSubItem
  reason: 'broken' | 'year_outdated' | 'freshness_decay' | 'hot_superseded' | 'manual_replace'
  scoreDiff: number
  trendKeyword?: string
  rolledBack?: boolean
}

/**
 * 视频章节。
 *
 * 历史问题：类型只有上游旧结构的 `timeSec`，而视频中心 / AI 摘要 / 采集器实际写入的是
 * `id + startTime + endTime + summary`。两套字段并存但类型只认其中一套，
 * 于是「按 timeSec 读 AI 生成的章节」拿到 undefined —— 章节跳转与代码对照静默失效，
 * 而 `ignoreBuildErrors: true` 让 tsc 从不报警。
 *
 * 现在声明为两套字段的超集。**读取方必须归一化**：`chapter.timeSec ?? chapter.startTime`。
 */
export interface VideoChapter {
  /** 旧上游结构的起始秒（与 startTime 同义） */
  timeSec?: number
  /** 章节 id（AI 生成 / 采集器写入） */
  id?: string
  /** 起始秒（AI 生成 / 采集器写入，与 timeSec 同义） */
  startTime?: number
  endTime?: number
  duration?: number
  title: string
  summary?: string
  codeSnippet?: string
  codeLanguage?: string
  keyPoints?: string[]
}

/**
 * 章节起始秒的统一读取口径（timeSec 与 startTime 两套字段并存，见 VideoChapter）。
 * chapters 来自采集/AI 写入的 JSON，形状不可信：null/非对象元素、NaN/Infinity/
 * 负数/字符串起始秒一律视为无有效值——timeSec 脏时回落 startTime，两者皆脏为 0，
 * 不让一条脏章节炸掉详情页渲染与 JSON-LD 生成。
 */
export function chapterStartSec(chapter: VideoChapter): number {
  if (!chapter || typeof chapter !== 'object') return 0
  for (const value of [chapter.timeSec, chapter.startTime]) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  }
  return 0
}

/** 章节是否有有效起始秒（区分合法 0 起点与脏值回落的 0，供 Clip 生成跳过脏章） */
export function hasValidChapterStart(chapter: VideoChapter): boolean {
  if (!chapter || typeof chapter !== 'object') return false
  return [chapter.timeSec, chapter.startTime].some(
    (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0,
  )
}

export interface VideoMirrorSource {
  platform: VideoPlatformType
  id: string
  /**
   * 播放地址。**可选**：`resolveAvailableMirrors()` 从不填它 —— 播放器用
   * `platform` + `sourceId` 现拼 URL（见 video-player-page 的 sourceId 读取）。
   * 声明成必填会逼调用方造一个假 URL，那正是「类型与实现长期分叉」的来源。
   */
  href?: string
  /** 平台内的稿件 ID（B 站 BV / YouTube 11 位）。线路探测与播放源都读它 */
  sourceId?: string
  /** 线路展示名，如「Bilibili 主线路」 */
  label?: string
  /** 切换优先级，0 最高；缺失按 10 处理 */
  priority?: number
  /** 是否直链流（非平台播放器） */
  isDirectStream?: boolean
  title?: string
  author?: string
}

export interface VideoDanmakuItem {
  id: string
  timeSec: number
  text: string
  color?: string
  isPitfallWarning?: boolean
  codeSnippet?: string
  author?: string
}

export interface VideoTranscriptItem {
  id: string
  startSec: number
  endSec: number
  text: string
  translation?: string
}

export interface VideoConfigRaw {
  type: string
  videoId?: string
  bvid?: string
  aid?: string
  cid?: string
  p?: number
  author?: string
  authorUrl?: string
  durationSec?: number
  publishedAt?: string | number
  harvestedAt?: number
  lastVerifiedAt?: number
  /** 连续探测失败次数：达到阈值才允许自动删除（见 video-deadlink-sweeper） */
  failStreak?: number
  /**
   * 章节树 / 字幕 / 测验是否由模板合成（而非视频真实内容）。
   * 为 true 时 UI 必须标注「示例大纲（非视频原字幕）」，不得呈现为 AI 提炼的真实内容。
   */
  synthetic?: boolean
  qualityScore?: number
  freshnessScore?: number
  sourceType?: 'manual' | 'auto_trend' | 'auto_topic' | 'webhook'
  trendKeyword?: string
  pinned?: boolean
  healthStatus?: 'healthy' | 'outdated' | 'broken' | 'unverified'
  stats?: VideoStats
  chapters?: VideoChapter[]
  mirrors?: VideoMirrorSource[]
  danmaku?: VideoDanmakuItem[]
  transcript?: VideoTranscriptItem[]
  seoSlug?: string
  seoTitle?: string
  seoDescription?: string
  seoKeywords?: string[]
  // 缺省语义：undefined = 可索引，消费方一律写 `indexable !== false`；
  // data-loader 只透传显式 false（省略 true/undefined 省首屏 payload）。
  indexable?: boolean
  lastIndexedAt?: number
  subCategoryId?: string
  subCategoryTitle?: string
  difficulty?: 'beginner' | 'intermediate' | 'advanced'
  tags?: string[]
}

export interface NavigationSubItemRaw {
  id: string
  /** 详情 URL 标识 /site/{slug}（2026-12-24）；缺省时卡片内链退 id 并靠 301 归一 */
  slug?: string
  title: string
  href: string
  url?: string
  description?: string
  /** 卡片悬停/速览长说明；缺省退回 description */
  hoverDescription?: string
  icon?: string
  useDefaultIcon?: boolean
  enabled: boolean
  videoConfig?: VideoConfigRaw
  /**
   * 站点标签（导航站自己的 taxonomy，与 hub 的 tags 同源）。
   */
  tags?: string[]
  /**
   * 中枢站点 id（03 §2.3 步骤 2）：情况一 hubId = id（W1 实测），
   * 由回填脚本写进 navigation.json，processNavigationSubItem 原样透传。
   * 卡片健康徽标靠它把分片条目与中枢巡检 health 对上。
   */
  hubId?: string
  /**
   * 服务端巡检的健康状态（原始文档形态）。
   * processNavigationSubItem 只透传公开四字段（ok / httpStatus /
   * latencyMs / lastCheckedAt），原始文档里的 error（巡检判定长文，
   * 如 BOT_BLOCKED 说明）与 redirectTo（巡检跟随到的最终地址）是
   * 内部事实，投影时剥离、绝不进公开载荷（2026-12-12 深测登记）。
   * 注意：卡片上的死链徽标已于
   * 2026-11-12 移除（静态导航 JSON 从不带该字段，首页也不取中枢数据，
   * 徽标在生产里永远画不出来，见 dead-link.ts 文件头）——本字段目前
   * 的消费方是速览弹窗的健康提示（site-peek-dialog.tsx，经
   * siteHealthBadge 渲染）与卡片（hubId 打通后恢复，见 03 §4.1）。详情页的健康来自中枢站点
   * 本身（HubSite.health），不走这里。
   */
  health?: NavigationSubItem['health'] & {
    /** 内部巡检判定长文（原始文档独有，投影剥离，消费方不得读） */
    error?: string | null
    /** 巡检跟随到的最终地址（原始文档独有，投影剥离，消费方不得读） */
    redirectTo?: string | null
  }
}

export interface SiteAction {
  id: string
  label: string
  urlTemplate: string
  placeholder?: string
  icon?: string
}

export interface SiteRelation {
  targetTitle: string
  targetUrl: string
  relationType: 'alternative' | 'ecosystem' | 'upstream' | 'mirror'
  isFreeOrOpenSource?: boolean
  note?: string
}

export interface SiteLiveMetrics {
  githubStars?: number
  latestVersion?: string
  openSource?: boolean
  license?: string
  latencyMs?: number
}

// Validated types (after processing)
export interface NavigationSubItem {
  id: string
  /**
   * 详情 URL 标识。**缺省即无 slug**（旧文档/回填前）：消费方一律经
   * siteDetailPath(item) 构造内链，缺省自动退 id，不得直拼详情路径。
   */
  slug?: string
  title: string
  href: string
  description?: string
  /** 卡片悬停/速览长说明；缺省即无，消费方退回 description，不得直读为恒有 */
  hoverDescription?: string
  icon?: string
  useDefaultIcon?: boolean
  /**
   * 是否启用。缺省即启用（2026-12-01 首屏 payload 瘦身：4,823 条里 `true` 占
   * 绝大多数，序列化出来是纯噪音，processNavigationSubItem 只在 `false` 时写出）。
   * 所有消费方都必须按 `!== false` 判定，不得写成 `if (item.enabled)`。
   */
  enabled?: boolean
  tags?: string[]
  /**
   * 中枢站点 id。**缺省即等于 `id`**（2026-12-01 首屏瘦身：hubId===id 时不再
   * 重复写一份 36 位 UUID，省 183KB）。所有消费方必须按 `item.hubId ?? item.id` 取，
   * 不得直接 `item.hubId` 用——它在最常见的情况下是 undefined。
   * 首访/分片场景真出现不同 id 时才透传；本约定当前无消费方，首个消费方必须用 `?? id`。
   */
  hubId?: string
  actions?: SiteAction[]
  relations?: SiteRelation[]
  liveMetrics?: SiteLiveMetrics
  workspaces?: string[]
  /**
   * 公开巡检事实（投影后形态）：只含卡片/徽标/速览消费的四字段。
   * 缺省语义：health 缺省 = 未巡检（lastCheckedAt 为空时投影整段省略），
   * 消费方一律先判 `health?.lastCheckedAt` 再读其余字段（或直接把
   * health 交给 siteHealthState / siteHealthTitle，它们对缺省回 null）。
   * 内部字段 error / redirectTo 不在此类型里——原始文档有、投影剥离，
   * 谁想读它们就是在把内部巡检细节带进公开载荷，类型层直接拦下。
   */
  health?: {
    ok?: boolean
    latencyMs?: number | null
    httpStatus?: number | null
    lastCheckedAt?: number | null
  }
  /**
   * 服务端预签的图片代理地址（icon 直链被防盗链拦截时的降级 URL）。
   *
   * 客户端不能自己签：`node:crypto` 一旦进客户端组件图，Turbopack 会把
   * buffer/crypto 垫片整包打进去（实测 +476KB），签名密钥也会落进 bundle。
   * 由服务端页面渲染时签好，随数据 props 下发。
   */
  mediaProxyIconUrl?: string
  videoConfig?: VideoConfig
}

export interface VideoConfig {
  /**
   * `custom` 用于无法归到 B 站/YouTube 的来源（webhook 直投、手工录入的第三方链接）。
   * 之前这里只有两个值，而 `video-deadlink-sweeper` 里写着 `config.type || 'custom'` ——
   * 那个兜底分支在类型上永远不可达，等于「非 B 站/YouTube 的内容无处可放」。
   */
  type: VideoPlatformType
  videoId?: string // simplified ID for youtube or bvid for bilibili
  bvid?: string
  aid?: string
  cid?: string
  p?: number
  author?: string
  authorUrl?: string
  durationSec?: number
  publishedAt?: string | number
  harvestedAt?: number
  lastVerifiedAt?: number
  qualityScore?: number
  freshnessScore?: number
  sourceType?: 'manual' | 'auto_trend' | 'auto_topic' | 'webhook'
  trendKeyword?: string
  pinned?: boolean
  healthStatus?: 'healthy' | 'outdated' | 'broken' | 'unverified'
  /** 连续探测失败次数：达到阈值才允许自动删除（见 video-deadlink-sweeper） */
  failStreak?: number
  /**
   * 章节树 / 字幕 / 测验是否由模板合成（而非视频真实内容）。
   * 为 true 时 UI 必须标注「示例大纲（非视频原字幕）」，不得呈现为 AI 提炼的真实内容。
   */
  synthetic?: boolean
  stats?: VideoStats
  chapters?: VideoChapter[]
  mirrors?: VideoMirrorSource[]
  danmaku?: VideoDanmakuItem[]
  transcript?: VideoTranscriptItem[]
  seoSlug?: string
  seoTitle?: string
  seoDescription?: string
  seoKeywords?: string[]
  // 缺省语义：undefined = 可索引，消费方一律写 `indexable !== false`；
  // data-loader 只透传显式 false（省略 true/undefined 省首屏 payload）。
  indexable?: boolean
  lastIndexedAt?: number
  subCategoryId?: string
  subCategoryTitle?: string
  difficulty?: 'beginner' | 'intermediate' | 'advanced'
  tags?: string[]
}

interface NavigationCategoryRaw {
  id: string
  title: string
  icon?: string
  description?: string
  parentId?: string
  items?: NavigationSubItemRaw[]
  enabled?: boolean
  harvestPolicy?: VideoHarvestPolicy
}

export interface NavigationItemRaw {
  id: string
  title: string
  description?: string
  icon?: string
  items?: NavigationSubItemRaw[]
  subCategories?: NavigationCategoryRaw[]
  enabled?: boolean
  harvestPolicy?: VideoHarvestPolicy
}

export interface NavigationDataRaw {
  navigationItems: NavigationItemRaw[]
  replacementHistory?: VideoReplacementRecord[]
}

export type NavigationSubCategory = NavigationCategory

export interface NavigationCategory {
  id: string
  title: string
  icon?: string
  description?: string
  parentId?: string
  items?: NavigationSubItem[]
  enabled?: boolean
  harvestPolicy?: VideoHarvestPolicy
  totalCount?: number
}

export interface NavigationItem {
  id: string
  title: string
  description?: string
  icon?: string
  items?: NavigationSubItem[]
  subCategories?: NavigationCategory[]
  enabled?: boolean
  harvestPolicy?: VideoHarvestPolicy
  totalCount?: number
  /** 首页 flight 预览裁剪标记（trimInitialCategory）：true=条目被裁过，
   * 展开/筛选等需要全量时须先按需取数替换；全量数据恒无此字段。 */
  previewTrimmed?: true
}

export interface NavigationData {
  navigationItems: NavigationItem[]
  replacementHistory?: VideoReplacementRecord[]
}

export interface ResourceItem {
  title: string
  description: string
  icon: string
  url: string
}

export interface ResourceSection {
  id: string
  title: string
  items: ResourceItem[]
}

export interface ResourceData {
  resourceSections: ResourceSection[]
}

// 图标路径解析工具函数
export function resolveIconPath(icon?: string): string | undefined {
  if (!icon) return undefined

  // 预定义的图标映射
  const iconMap: Record<string, string> = {
    'search': '/icons/search.svg',
    'user': '/icons/user.svg',
    'linecons-desktop': '/icons/desktop.svg',
    // 添加更多常见图标的映射
  }

  // 如果是预定义的图标名称，使用映射
  if (iconMap[icon]) {
    return iconMap[icon]
  }

  // 如果是完整的 URL，直接返回
  if (icon.startsWith('http://') || icon.startsWith('https://')) {
    return icon
  }

  // 如果是相对路径，确保以 / 开头
  if (!icon.startsWith('/')) {
    return `/icons/${icon}`
  }

  return icon
}