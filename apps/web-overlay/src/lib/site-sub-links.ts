/**
 * 详情页「官网子站与快捷入口」纯逻辑（2026-12-24 谷歌样板 + 九类分类导航与真实图标）。
 *
 * 数据通道：样板期复用 SiteAction / ECOSYSTEM_MAP（详情 API 已透传 actions），
 * 正式一期迁 sub_links 表时组件 props 与本文件类型同形，不返工 UI。
 * 只收直达子站链接：带 {q} 的是搜索型微动作，不是子站，过滤掉。
 *
 * 类型模板引擎（William 2026-12-24 定 + 设计方案线C design-scheme.md）：
 * 类型决定骨架、数据决定密度、知名度/使用频次决定顺序。9 类 + generic 兜底；
 * 判定优先级：数据显式 template（人工标）> 人工域名模板 > 分类/标签关键词 > 子链接构成反推 > generic。
 * 模板只决定 h2 文案、分组词表/组序、默认展开态；链接本身永远数据驱动、不编造。
 */

export type SiteSubLinkTemplate =
  | 'ecosystem'
  | 'ecommerce'
  | 'video'
  | 'tool'
  | 'news'
  | 'community'
  | 'dev'
  | 'gov'
  | 'edu'
  | 'generic'

export interface SiteSubLink {
  id: string
  label: string
  urlTemplate: string
  placeholder?: string
  icon?: string
  /** 分组（取该类型受控词表内值，词表外归「更多」） */
  group?: string
  /** 一句话说明：这个子站做什么（SSR 直出可索引） */
  description?: string
  /** 详细功能与使用说明（悬停/聚焦/点按弹窗展示，不编造评分/徽标） */
  usage?: string
  /** 知名度分（越大越知名）；缺失=未评估，退化为策划序 */
  popularity?: number
}

/** Top 条长：知名度集中度自适应（下限 8、上限 16），无分时退回 12。 */
export const SUB_LINKS_TOP_MIN = 8
export const SUB_LINKS_TOP_MAX = 16
export const SUB_LINKS_TOP_DEFAULT = 12

const TEMPLATES: readonly SiteSubLinkTemplate[] = [
  'ecosystem',
  'ecommerce',
  'video',
  'tool',
  'news',
  'community',
  'dev',
  'gov',
  'edu',
  'generic',
]

export function isSiteSubLinkTemplate(value: unknown): value is SiteSubLinkTemplate {
  return typeof value === 'string' && (TEMPLATES as readonly string[]).includes(value)
}

/** 各类型 h2 文案（设计方案 §1.3） */
export const SUB_LINK_TEMPLATE_TITLES: Record<SiteSubLinkTemplate, string> = {
  ecosystem: '旗下产品与服务',
  ecommerce: '频道与服务入口',
  video: '分区与功能',
  tool: '功能与资源',
  news: '频道与栏目',
  community: '板块与入口',
  dev: '文档与开发者入口',
  gov: '办事服务入口',
  edu: '学院与招生入口',
  generic: '官网子站与快捷入口',
}

/**
 * 各类型分组受控词表与固定组序（按使用频次从高到低排列，稳定不随数据跳动）。
 * ecosystem 已升级为九类方案（2026-12-24 William 定），「更多」仅作未策展数据兜底，
 * 策展站（google.com / baidu.com）必须为 0。
 */
export const SUB_LINK_GROUP_VOCAB: Record<SiteSubLinkTemplate, readonly string[]> = {
  ecosystem: [
    '常用',
    '办公与创作',
    'AI与研究',
    '生活出行与消费',
    '娱乐媒体与社区',
    '账号支付与设备',
    '开发与云',
    '商家广告与站长',
    '公司与帮助',
    '更多',
  ],
  ecommerce: ['频道', '类目精选', '会员与权益', '交易与售后', '商家', 'APP与小程序', '更多'],
  video: ['分区', '直播', '会员', '创作中心', '活动', 'APP', '更多'],
  tool: ['功能', '模板与资源', '定价', '下载', '帮助与社区', '更多'],
  news: ['频道', '专题', '快讯', '投稿与合作', 'APP', '更多'],
  community: ['板块', '热榜', '创作', '活动', '会员', '更多'],
  dev: ['文档', 'API与SDK', '控制台', '社区与支持', '状态与更新', '定价', '更多'],
  gov: ['办事大厅', '查询', '预约', '指南与政策', '咨询投诉', '更多'],
  edu: ['招生', '学院与专业', '课程', '考试', '图书馆与服务', '更多'],
  generic: ['常用', '更多'],
}

/**
 * 经 SHA-256 去重核验的官方本地品牌图标（public/brand-icons/，零通用占位重复簇）。
 * 未命中或非策展子站一律回落既有 SSRF 安全代理 `/api/hub/assets/icon?url=...`，
 * 禁用第三方 favicon 服务（google.com/s2/favicons、icons.duckduckgo.com）。
 */
export const SUB_LINK_LOCAL_ICONS: Record<string, string> = {
  // Google（65/89 个经 SHA-256 去重与双底目检核验的官方专属本地品牌图标；
  // 含 Gemini，已剔除通用 G 标与 Cloud/Store 错图；Top12 12/12）
  'www-youtube-com': '/brand-icons/youtube-com.png',
  'translate-google-com': '/brand-icons/translate-google-com.png',
  'play-google-com': '/brand-icons/play-google-com.png',
  'news-google-com': '/brand-icons/news-google-com.png',
  'meet-google-com': '/brand-icons/meet-google-com.svg',
  'scholar-google-com': '/brand-icons/scholar-google-com.png',
  'workspace-google-com': '/brand-icons/workspace-google-com.svg',
  'cloud-google-com': '/brand-icons/cloud-google-com.png',
  'aistudio-google-com': '/brand-icons/aistudio-google.png',
  'notebooklm-google-com': '/brand-icons/notebooklm-google.svg',
  'www-kaggle-com': '/brand-icons/kaggle-com.png',
  'firebase-google-com': '/brand-icons/firebase-google-com.png',
  'developers-google-com': '/brand-icons/developers-google-com.png',
  'analytics-google-com': '/brand-icons/analytics.webp',
  'ads-google-com': '/brand-icons/gads.webp',
  'trends-google-com': '/brand-icons/trends-google-com.png',
  'fonts-google-com': '/brand-icons/google-fonts.svg',
  'lookerstudio-google-com': '/brand-icons/lookerstudio-google-com.svg',
  'flutter-dev': '/brand-icons/flutter-dev.png',
  'www-tensorflow-org': '/brand-icons/tensorflow.png',
  'go-dev': '/brand-icons/go.svg',
  'angular-dev': '/brand-icons/angular-dev.svg',
  'web-dev': '/brand-icons/web-dev.png',
  'chromewebstore-google-com': '/brand-icons/chromewebstore-google-com.png',
  'deepmind-google': '/brand-icons/deepmind-google.svg',
  'ai-google': '/brand-icons/ai-google.svg',
  'music-youtube-com': '/brand-icons/music-youtube-com.png',
  'about-google': '/brand-icons/sl-about-google.png',
  'admob-google-com': '/brand-icons/sl-admob-google-com.png',
  'adsense-google-com': '/brand-icons/sl-adsense-google-com.svg',
  'artsandculture-google-com': '/brand-icons/sl-artsandculture-google-com.png',
  'calendar-google-com': '/brand-icons/sl-calendar-google-com.svg',
  'chat-google-com': '/brand-icons/sl-chat-google-com.svg',
  'classroom-google-com': '/brand-icons/sl-classroom-google-com.svg',
  'colab-research-google-com': '/brand-icons/sl-colab-research-google-com.ico',
  'docs-google-com': '/brand-icons/sl-docs-google-com.svg',
  'drive-google-com': '/brand-icons/sl-drive-google-com.svg',
  'earth-google-com': '/brand-icons/sl-earth-google-com.ico',
  'forms-google-com': '/brand-icons/sl-forms-google-com.svg',
  'gemini-google-com': '/brand-icons/gemini.svg',
  'keep-google-com': '/brand-icons/sl-keep-google-com.svg',
  'mail-google-com': '/brand-icons/sl-mail-google-com.svg',
  'maps-google-com': '/brand-icons/sl-maps-google-com.png',
  'messages-google-com': '/brand-icons/sl-messages-google-com.svg',
  'one-google-com': '/brand-icons/sl-one-google-com.png',
  'pay-google-com': '/brand-icons/sl-pay-google-com.svg',
  'photos-google-com': '/brand-icons/sl-photos-google-com.svg',
  'play-google-com-console': '/brand-icons/sl-play-google-com-console.png',
  'search-google-com-search-console': '/brand-icons/sl-search-google-com-search-console.png',
  'sheets-google-com': '/brand-icons/sl-sheets-google-com.svg',
  'slides-google-com': '/brand-icons/sl-slides-google-com.svg',
  'store-google-com': '/brand-icons/sl-store-google-com.png',
  'studio-youtube-com': '/brand-icons/sl-studio-youtube-com.svg',
  'tagmanager-google-com': '/brand-icons/sl-tagmanager-google-com.svg',
  'tasks-google-com': '/brand-icons/sl-tasks-google-com.svg',
  'www-android-com': '/brand-icons/sl-www-android-com.png',
  'www-appsheet-com': '/brand-icons/sl-www-appsheet-com.png',
  'www-blogger-com': '/brand-icons/sl-www-blogger-com.png',
  'www-fitbit-com': '/brand-icons/sl-www-fitbit-com.svg',
  'www-google-com-chrome': '/brand-icons/sl-www-google-com-chrome.png',
  'www-google-com-shopping': '/brand-icons/sl-www-google-com-shopping.png',
  'www-google-com-travel-hotels': '/brand-icons/sl-www-google-com-travel-hotels.png',
  'www-google-com-travel': '/brand-icons/sl-www-google-com-travel.png',
  'www-waze-com': '/brand-icons/sl-www-waze-com.ico',
  'www-youtubekids-com': '/brand-icons/sl-www-youtubekids-com.png',
  // 百度（10/13 个唯一真实品牌图标；含百科 114px / 学术 48px，剔除通用熊掌）
  'zhidao-baidu-com': '/brand-icons/zhidao-baidu-com.svg',
  'pan-baidu-com': '/brand-icons/pan-baidu-com.png',
  'map-baidu-com': '/brand-icons/baidumap.png',
  'fanyi-baidu-com': '/brand-icons/fanyi-baidu-com.png',
  'wenku-baidu-com': '/brand-icons/wenku-baidu-com.svg',
  'news-baidu-com': '/brand-icons/news-baidu-com.png',
  'yiyan-baidu-com': '/brand-icons/wenxin.png',
  'cloud-baidu-com': '/brand-icons/cloud-baidu-com.png',
  'baike-baidu-com': '/brand-icons/sl-baike-baidu-com.png',
  'xueshu-baidu-com': '/brand-icons/sl-xueshu-baidu-com.ico',
  // 淘宝直播（唯一官方图标）
  'live-taobao-com': '/brand-icons/live-taobao-com.png',
  // 大公司子站（微软/阿里巴巴/360/腾讯/字节：71 条零 SHA 碰撞真实本地品牌标）
  'ai-360-cn': '/brand-icons/ai-360-cn.png',
  'ardot-tencent-com': '/brand-icons/ardot-tencent-com.png',
  'bangong-360-cn': '/brand-icons/bangong-360.png',
  'browser-360-cn': '/brand-icons/browser-360-cn.png',
  'clarity-microsoft-com': '/brand-icons/clarity-microsoft-com.png',
  'cloud-tencent-com': '/brand-icons/tencent-cloud.png',
  'code-visualstudio-com': '/brand-icons/code-visualstudio-com.png',
  'copilot-microsoft-com': '/brand-icons/sl-copilot-microsoft-com.ico',
  'damo-alibaba-com': '/brand-icons/damo-alibaba-com.png',
  'docs-qq-com': '/brand-icons/tencent-docs.jpg',
  'dotnet-microsoft-com': '/brand-icons/dotnet-microsoft-com.png',
  'e-qq-com': '/brand-icons/sl-e-qq-com.png',
  'fanqienovel-com': '/brand-icons/fanqienovel-com.png',
  'fonts-alibabagroup-com': '/brand-icons/fonts-alibabagroup-com.png',
  'game-qq-com': '/brand-icons/sl-game-qq-com.ico',
  'github-com': '/brand-icons/github.svg',
  'im-qq-com': '/brand-icons/sl-im-qq-com.svg',
  'jobs-bytedance-com': '/brand-icons/jobs-bytedance-com.png',
  'loop-microsoft-com': '/brand-icons/loop-microsoft-com.svg',
  'mail-qq-com': '/brand-icons/mail-qq-com.png',
  'map-360-cn': '/brand-icons/map-360-cn.png',
  'map-qq-com': '/brand-icons/map-qq-com.png',
  'meeting-tencent-com': '/brand-icons/meeting-tencent-com.png',
  'news-qq-com': '/brand-icons/sl-news-qq-com.png',
  'outlook-live-com': '/brand-icons/outlook-live-com.png',
  'qzone-qq-com': '/brand-icons/qzone-qq-com.svg',
  'school-jinritemai-com': '/brand-icons/school-jinritemai-com.png',
  'sd-360-cn': '/brand-icons/sl-sd-360-cn.ico',
  'soft-360-cn': '/brand-icons/sl-soft-360-cn.ico',
  'sports-qq-com': '/brand-icons/sports-qq-com.png',
  'support-microsoft-com': '/brand-icons/support-microsoft-com.png',
  'talent-alibaba-com': '/brand-icons/talent-alibaba-com.png',
  'teams-microsoft-com': '/brand-icons/sl-teams-microsoft-com.ico',
  'todo-microsoft-com': '/brand-icons/todo-microsoft-com.png',
  'translate-alibaba-com': '/brand-icons/translate-alibaba.png',
  'v-qq-com': '/brand-icons/v-qq-com.png',
  'weishi-360-cn': '/brand-icons/sl-weishi-360-cn.webp',
  'weixin-qq-com': '/brand-icons/weixin.png',
  'wj-qq-com': '/brand-icons/wj-qq-com.png',
  'www-1688-com': '/brand-icons/1688-com.png',
  'www-alipay-com': '/brand-icons/alipay.png',
  'www-aliyun-com': '/brand-icons/aliyun-com.png',
  'www-amap-com': '/brand-icons/amap.png',
  'www-bing-com': '/brand-icons/bing-com.png',
  'www-cainiao-com': '/brand-icons/cainiao-com.png',
  'www-capcut-cn': '/brand-icons/capcut-cn.png',
  'www-coze-cn': '/brand-icons/coze.svg',
  'www-dingtalk-com': '/brand-icons/dingtalk-com.png',
  'www-dongchedi-com': '/brand-icons/dongchedi-com.png',
  'www-doubao-com': '/brand-icons/doubao-com.png',
  'www-douyin-com': '/brand-icons/douyin.png',
  'www-ele-me': '/brand-icons/taobaoshangou-ele.png',
  'www-feishu-cn': '/brand-icons/feishu.png',
  'www-goofish-com': '/brand-icons/goofish-com.png',
  'www-ixigua-com': '/brand-icons/ixigua-com.png',
  'www-linkedin-com': '/brand-icons/linkedin-com.svg',
  'www-microsoft-com-edge': '/brand-icons/sl-www-microsoft-com-edge.png',
  'www-msn-com': '/brand-icons/sl-www-msn-com.ico',
  'www-oceanengine-com': '/brand-icons/oceanengine-com.png',
  'www-onedrive-com': '/brand-icons/sl-www-onedrive-com.ico',
  'www-quark-cn': '/brand-icons/quark.png',
  'www-so-com': '/brand-icons/so.png',
  'www-taobao-com': '/brand-icons/taobao.png',
  'www-toutiao-com': '/brand-icons/toutiao-com.png',
  'www-xbox-com': '/brand-icons/xbox-com.png',
  'www-youku-com': '/brand-icons/youku-com.png',
  'www-yuque-com': '/brand-icons/yuque.png',
  'xiaoyouxi-360-cn': '/brand-icons/xiaoyouxi-360-cn.png',
  'y-qq-com': '/brand-icons/y-qq-com.png',
  'yuanbao-tencent-com': '/brand-icons/yuanbao-tencent-com.png',
  'yunpan-360-cn': '/brand-icons/yunpan-360-cn.png',
}

const DISALLOWED_THIRD_PARTY_ICON_RE =
  /google\.com\/s2\/favicons|icons\.duckduckgo\.com\/ip3/i

function isSafeCustomSubLinkIcon(value: string): boolean {
  const v = value.trim()
  if (!v || DISALLOWED_THIRD_PARTY_ICON_RE.test(v)) return false
  if (/[\u0000-\u001f\u007f]/.test(v)) return false
  if (v.startsWith('//') || v.startsWith('/\\')) return false
  if (v.startsWith('/brand-icons/') || v.startsWith('/assets/') || v.startsWith('/icons/')) return true
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && !u.username && !u.password
  } catch {
    return false
  }
}

/** 同源官网图标代理兜底（SSRF 安全、只取目标站真实 favicon/apple-touch-icon）。 */
export function subLinkProxyIconUrl(urlTemplate: string): string {
  try {
    const u = new URL(urlTemplate)
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    if (host) return `/api/hub/assets/icon?domain=${encodeURIComponent(host)}`
  } catch {
    // 非法 URL 退回 url 参数交由代理校验
  }
  return `/api/hub/assets/icon?url=${encodeURIComponent(urlTemplate)}`
}

/**
 * 解析子站真实官网图标：
 * 1. 安全的自定义 icon URL（拒绝第三方 favicon 服务）；
 * 2. 已去重核验的本地官方品牌图标（SUB_LINK_LOCAL_ICONS）；
 * 3. 同源图标代理兜底 `/api/hub/assets/icon?url=...`。
 */
export function resolveSubLinkIcon(link: SiteSubLink): string {
  if (link.icon && isSafeCustomSubLinkIcon(link.icon)) return link.icon.trim()
  if (Object.hasOwn(SUB_LINK_LOCAL_ICONS, link.id)) return SUB_LINK_LOCAL_ICONS[link.id]!
  return subLinkProxyIconUrl(link.urlTemplate)
}

/**
 * 归一化子站/站点 URL 去重键：去 www.、去尾斜杠、小写 host/path，保留查询参数排序；
 * 非 http(s)、含 {q} 搜索占位符或非法 URL 返回 null。
 */
export function subLinkUrlKey(raw: string | null | undefined): string | null {
  if (!raw || raw.includes('{q}')) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    const path = u.pathname.replace(/\/+$/, '').toLowerCase()
    const params = [...u.searchParams.entries()].sort((a, b) =>
      a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0]),
    )
    const search = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : ''
    return `${host}${path}${search}`
  } catch {
    return null
  }
}

export interface DirectSubLinksOptions {
  /** 母站 URL：排除与母站首页相同的自链 */
  selfUrl?: string | null
  /** 需去重的外部链接集合（如分类卡已展示的 URL） */
  excludeUrls?: readonly string[]
}

/**
 * 只保留可直达的 http(s) 子站链接：过滤 {q} 搜索微动作与非法 scheme，
 * 按归一 URL 内部去重（保留策划/知名度首条），并剔除母站自链与 excludeUrls 重复项。
 */
export function directSubLinks(
  actions: readonly SiteSubLink[] | undefined | null,
  options?: DirectSubLinksOptions,
): SiteSubLink[] {
  if (!actions) return []
  const excluded = new Set<string>()
  const selfKey = subLinkUrlKey(options?.selfUrl)
  if (selfKey) excluded.add(selfKey)
  for (const raw of options?.excludeUrls ?? []) {
    const key = subLinkUrlKey(raw)
    if (key) excluded.add(key)
  }
  const seen = new Set<string>()
  const out: SiteSubLink[] = []
  for (const a of actions) {
    const key = subLinkUrlKey(a.urlTemplate)
    if (!key || excluded.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push(a)
  }
  return out
}

/** 汇总可见子站（可选含母站自身）的归一 URL 集合，供同屏其他区块跨区块去重。 */
export function collectSubLinkUrlKeys(
  links: readonly SiteSubLink[],
  selfUrl?: string | null,
): Set<string> {
  const keys = new Set<string>()
  const selfKey = subLinkUrlKey(selfUrl)
  if (selfKey) keys.add(selfKey)
  for (const l of links) {
    const key = subLinkUrlKey(l.urlTemplate)
    if (key) keys.add(key)
  }
  return keys
}

/**
 * 过滤同屏重复入口（分类卡/相关站/生态搭配/KNN 推荐共用）：
 * 按 item.url 或 item.targetUrl 的归一键与 excludeKeys 比对，同步去重清单内部重复项，
 * 无有效直达 URL 的候选不展示，也不冒充重复项计入 removed。
 */
export function dedupeSitesAgainstUrls<T extends { url?: string | null; targetUrl?: string | null }>(
  items: readonly T[],
  excludeKeys: ReadonlySet<string>,
): { items: T[]; removed: number } {
  const seen = new Set<string>()
  const kept: T[] = []
  let removed = 0
  for (const item of items) {
    const key = subLinkUrlKey(item.url ?? item.targetUrl)
    if (!key) continue
    if (excludeKeys.has(key) || seen.has(key)) {
      removed += 1
      continue
    }
    seen.add(key)
    kept.push(item)
  }
  return { items: kept, removed }
}

/** 合并既有子站 URL 集合与同屏其他区块已展示 URL，供后续区块（如 KNN）一次去重。 */
export function mergeUrlKeys(
  base: ReadonlySet<string>,
  ...lists: ReadonlyArray<ReadonlyArray<{ url?: string | null; targetUrl?: string | null }>>
): Set<string> {
  const merged = new Set(base)
  for (const list of lists) {
    for (const item of list) {
      const key = subLinkUrlKey(item.url ?? item.targetUrl)
      if (key) merged.add(key)
    }
  }
  return merged
}

/** 知名度降序；无分（未评估）保持策划序稳定垫底，不随机、不凑分。 */
export function sortSubLinks(links: readonly SiteSubLink[]): SiteSubLink[] {
  return links
    .map((link, index) => ({ link, index }))
    .sort((a, b) => {
      const pa = a.link.popularity
      const pb = b.link.popularity
      if (pa != null && pb != null && pa !== pb) return pb - pa
      if (pa != null && pb == null) return -1
      if (pa == null && pb != null) return 1
      return a.index - b.index
    })
    .map(({ link }) => link)
}

/**
 * Top 条长按知名度集中度：取「知名度 ≥ 最高分×0.5」条数，
 * 钳制 [8,16] 且不超过总数；无知名度分退回 12（设计方案 §2.2）。
 */
export function subLinksTopCount(links: readonly SiteSubLink[]): number {
  const sorted = sortSubLinks(links)
  const top = sorted[0]?.popularity
  if (top == null || top <= 0) return Math.min(SUB_LINKS_TOP_DEFAULT, links.length)
  const concentrated = sorted.filter((l) => (l.popularity ?? 0) >= top * 0.5).length
  return Math.min(links.length, Math.max(SUB_LINKS_TOP_MIN, Math.min(SUB_LINKS_TOP_MAX, concentrated)))
}

export interface SiteSubLinkGroup {
  group: string
  links: SiteSubLink[]
}

export interface SiteSubLinkCategoryPill {
  group: string
  slug: string
  count: number
}

/** 分类锚点 slug（确定性、仅含安全 ASCII/下标，避免中文选择器转义坑）。 */
export function subLinkGroupSlug(index: number): string {
  return `sl-group-${index}`
}

/** 分类导航胶囊数据：与分组同序，只用于定位导航、不过滤隐藏。 */
export function subLinkCategoryPills(groups: readonly SiteSubLinkGroup[]): SiteSubLinkCategoryPill[] {
  return groups.map((g, index) => ({
    group: g.group,
    slug: subLinkGroupSlug(index),
    count: g.links.length,
  }))
}

/**
 * 分组卡片墙：组序按类型词表固定序（词表外组归「更多」垫底），组内知名度/策划序。
 */
export function groupSubLinks(
  links: readonly SiteSubLink[],
  template: SiteSubLinkTemplate = 'generic',
): SiteSubLinkGroup[] {
  const vocab = SUB_LINK_GROUP_VOCAB[template]
  const byGroup = new Map<string, SiteSubLink[]>()
  for (const link of links) {
    const raw = link.group?.trim()
    const group = raw && vocab.includes(raw) ? raw : '更多'
    const bucket = byGroup.get(group)
    if (bucket) bucket.push(link)
    else byGroup.set(group, [link])
  }
  return vocab
    .filter((group) => byGroup.has(group))
    .map((group) => ({ group, links: sortSubLinks(byGroup.get(group)!) }))
}

const TEMPLATE_KEYWORDS: Array<[SiteSubLinkTemplate, RegExp]> = [
  ['gov', /政务|政府|公共服务|\.gov\.cn/i],
  ['edu', /教育|大学|学院|慕课|\.edu\.cn/i],
  ['ecommerce', /电商|购物|商城|零售|ecommerce|shopping|marketplace/i],
  ['video', /视频|影视|直播|弹幕|video|streaming/i],
  ['dev', /开发|代码|开源|编程|developer|devtools/i],
  ['news', /资讯|新闻|媒体|news|media/i],
  ['community', /社区|论坛|社交|community|forum|social/i],
  ['tool', /工具|效率|在线工具|tool|utility/i],
]

/**
 * 头部站人工域名模板（人工标注的样板期形态）：条数/分类推断对头部站不可靠
 * （百度 13 条 <15 推不出生态型、淘宝分类未必含电商词），人工标优先于推断。
 * 键为去 www 的母站 host；正式一期迁 sites.metadata.detailType 后本表退役。
 */
export const SUB_LINK_SITE_TEMPLATES: Record<string, SiteSubLinkTemplate> = {
  'google.com': 'ecosystem',
  'baidu.com': 'ecosystem',
  'taobao.com': 'ecommerce',
  'tmall.com': 'ecommerce',
  'microsoft.com': 'ecosystem',
  'alibaba.com': 'ecosystem',
  '360.cn': 'ecosystem',
  'tencent.com': 'ecosystem',
  'bytedance.com': 'ecosystem',
  // ChatGPT 10 条 <15 推不出生态型，人工登记
  'chatgpt.com': 'ecosystem',
}

function siteTemplateByDomain(siteUrl?: string | null): SiteSubLinkTemplate | null {
  if (!siteUrl) return null
  try {
    const host = new URL(siteUrl).hostname.toLowerCase().replace(/^www\./, '')
    return SUB_LINK_SITE_TEMPLATES[host] ?? null
  } catch {
    return null
  }
}

export function resolveSubLinkTemplate(input: {
  template?: string | null
  categoryTitle?: string | null
  tags?: readonly string[]
  siteUrl?: string | null
  links: readonly SiteSubLink[]
}): SiteSubLinkTemplate {
  if (isSiteSubLinkTemplate(input.template)) return input.template
  const byDomain = siteTemplateByDomain(input.siteUrl)
  if (byDomain) return byDomain
  const haystack = [input.categoryTitle ?? '', ...(input.tags ?? []), input.siteUrl ?? ''].join(' ')
  for (const [template, pattern] of TEMPLATE_KEYWORDS) {
    if (pattern.test(haystack)) return template
  }
  const groupCount = new Set(input.links.map((l) => l.group).filter(Boolean)).size
  if (input.links.length >= 15 && groupCount >= 3) return 'ecosystem'
  if (input.links.length <= 8) return 'tool'
  return 'generic'
}

/** 默认展开态：生态大站先露 Top 条（甲），其余条数通常少、直接全显（乙）。 */
export function subLinkTemplateDefaultExpanded(template: SiteSubLinkTemplate): boolean {
  return template !== 'ecosystem'
}

/** 三阶数量自适应（Gemini 研究合成采纳）：S≤6 平铺、M 7–18 Top+展开、L≥19 分组墙+速搜。 */
export function subLinksDensityTier(count: number): 'S' | 'M' | 'L' {
  if (count <= 6) return 'S'
  if (count <= 18) return 'M'
  return 'L'
}
