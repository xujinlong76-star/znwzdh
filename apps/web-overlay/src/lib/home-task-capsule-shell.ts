/**
 * 首页任务胶囊首屏轻壳（仅保留默认 featured 胶囊、全部 tab 元数据与精选频道条）。
 * 其余 10 个非默认胶囊的 entries 留在 home-task-capsules.ts，点击或 ?task= 时按需动态加载，
 * 避免首屏 JS 携带未展示的 600+ 行静态入口数据。
 */

export type HomeTaskCapsuleIconKey =
  | 'sparkles'
  | 'express'
  | 'drama'
  | 'ai'
  | 'gov'
  | 'cutout'
  | 'paper'
  | 'ppt'
  | 'translate'
  | 'weather'
  | 'code'
  | 'scenes'
  | 'videos'
  | 'direct'
  | 'similar'
  | 'compare'
  | 'marketplace'

export interface HomeTaskEntry {
  id: string
  title: string
  subtitle: string
  /** 一律走站内相对路径：/site/<id>、/scenes/<id> 或垂直频道页 */
  href: string
  /** 仅用于已核验的本地品牌图标路径（/brand-icons/*） */
  icon?: string
  /** SiteFavicon 兜底域名提示（站内图标加载异常时用） */
  siteUrl?: string
  /** 无本地品牌图时，垂直频道入口使用的语义图标键 */
  hubIcon?: HomeTaskCapsuleIconKey
  /** 简短事实标签：如「站内详情」「场景包」「频道」「官方入口」 */
  tag?: string
}

export interface HomeTaskCapsule {
  id: string
  label: string
  description: string
  iconKey: HomeTaskCapsuleIconKey
  /** 关联站内检索词，用于「站内搜全部」与多引擎快捷外搜 */
  searchQuery: string
  /** 「查看全部」站内目标（/search?q=... 或垂直页） */
  moreHref: string
  moreLabel: string
  /** 可选：关联真实存在的 SCENE_PACKS 场景包详情页 */
  sceneHref?: string
  sceneLabel?: string
  entries: HomeTaskEntry[]
}

export interface HomeFeaturedHubLink {
  id: string
  label: string
  href: string
  iconKey: HomeTaskCapsuleIconKey
  desc: string
}

export const DEFAULT_TASK_CAPSULE_ID = 'featured'
/** 同页切换任务胶囊事件（Spotlight / 快捷入口在首页直接切换，不依赖重新挂载）。 */
export const HOME_TASK_SELECT_EVENT = 'navhub:task-select'

export interface HomeTaskCapsuleMeta {
  id: string
  label: string
  iconKey: HomeTaskCapsuleIconKey
}

export const HOME_TASK_CAPSULE_META: readonly HomeTaskCapsuleMeta[] = [
  { id: 'featured', label: '精选', iconKey: 'sparkles' },
  { id: 'express', label: '查快递', iconKey: 'express' },
  { id: 'drama', label: '看剧', iconKey: 'drama' },
  { id: 'free-ai', label: '找免费AI', iconKey: 'ai' },
  { id: 'gov', label: '办政务', iconKey: 'gov' },
  { id: 'cutout', label: '抠图', iconKey: 'cutout' },
  { id: 'paper', label: '写论文', iconKey: 'paper' },
  { id: 'ppt', label: '做PPT', iconKey: 'ppt' },
  { id: 'translate', label: '翻译', iconKey: 'translate' },
  { id: 'weather', label: '查天气', iconKey: 'weather' },
  { id: 'code', label: '写代码', iconKey: 'code' },
] as const

export const HOME_FEATURED_CAPSULE: HomeTaskCapsule = {
  id: 'featured',
  label: '精选',
  description: '跨任务直达常用工具与官方入口，点上方胶囊按办事场景筛选。',
  iconKey: 'sparkles',
  searchQuery: 'AI 工具',
  moreHref: '/sites',
  moreLabel: '浏览站点总览',
  sceneHref: '/scenes/make-ppt',
  sceneLabel: '热门场景包',
  entries: [
    {
      id: 'feat-gov',
      title: '国家政务服务平台',
      subtitle: '全国一体化官方政务办事入口',
      href: '/site/nav-d50d05676f74',
      icon: '/brand-icons/gjzwfw-gov.png',
      siteUrl: 'https://gjzwfw.www.gov.cn',
      tag: '官方入口',
    },
    {
      id: 'feat-deepseek',
      title: 'DeepSeek Harness',
      subtitle: '开源 AI 智能体与开发协作工具',
      href: '/site/nav-bbcdb118d8b3',
      icon: '/brand-icons/deepseek-ai-deepseek-harness.png',
      siteUrl: 'https://github.com/deepseek-ai/deepseek-harness',
      tag: '站内详情',
    },
    {
      id: 'feat-kimi-ppt',
      title: 'Kimi PPT助手',
      subtitle: '一句话或文档快速生成演示文稿',
      href: '/site/nav-1a3d3fffa479',
      icon: '/brand-icons/kimi-2.png',
      siteUrl: 'https://www.kimi.com/slides',
      tag: '站内详情',
    },
    {
      id: 'feat-photoroom',
      title: 'Photoroom',
      subtitle: '在线智能抠图、换背景与商品图制作',
      href: '/site/nav-1a13a4784907',
      icon: '/brand-icons/photoroom.png',
      siteUrl: 'https://www.photoroom.com/',
      tag: '站内详情',
    },
    {
      id: 'feat-scholar',
      title: 'Google Scholar',
      subtitle: '学术论文、专利与引用关系检索',
      href: '/site/nav-8cc857bd66f6',
      icon: '/brand-icons/scholar-google.png',
      siteUrl: 'https://scholar.google.com',
      tag: '站内详情',
    },
    {
      id: 'feat-deepl',
      title: 'DeepL',
      subtitle: '多语言文本与文档高质量互译',
      href: '/site/nav-304c54b2f987',
      icon: '/brand-icons/deepl.png',
      siteUrl: 'https://www.deepl.com/zh',
      tag: '站内详情',
    },
    {
      id: 'feat-moji',
      title: '墨迹天气',
      subtitle: '本地天气预报、预警与空气质量',
      href: '/site/nav-585fa0c618e7',
      icon: '/brand-icons/moji.png',
      siteUrl: 'https://www.moji.com/zh-CN',
      tag: '站内详情',
    },
    {
      id: 'feat-bolt',
      title: 'Bolt.new',
      subtitle: '浏览器内用提示词生成并部署全栈应用',
      href: '/site/nav-2a10bfd014f5',
      icon: '/brand-icons/bolt.png',
      siteUrl: 'https://bolt.new/',
      tag: '站内详情',
    },
  ],
}

export const HOME_FEATURED_HUB_LINKS: readonly HomeFeaturedHubLink[] = [
  { id: 'hub-scenes', label: '场景包', href: '/scenes', iconKey: 'scenes', desc: '按任务步骤找工具' },
  { id: 'hub-drama', label: '短剧', href: '/drama', iconKey: 'drama', desc: '追短剧与榜单' },
  { id: 'hub-videos', label: '视频', href: '/videos', iconKey: 'videos', desc: '实战与教程导航' },
  { id: 'hub-direct', label: '国内直连', href: '/cn-direct', iconKey: 'direct', desc: '核验可用 AI' },
  { id: 'hub-similar', label: '平替选型', href: '/similar', iconKey: 'similar', desc: '同类替代方案' },
  { id: 'hub-compare', label: '对比', href: '/compare', iconKey: 'compare', desc: '多站并排比较' },
  { id: 'hub-market', label: '插件市场', href: '/marketplace', iconKey: 'marketplace', desc: '扩展与网址包' },
] as const

export function isKnownTaskCapsuleId(id: string | null | undefined): string {
  const normalized = (id ?? '').trim().toLowerCase()
  if (normalized && HOME_TASK_CAPSULE_META.some((item) => item.id === normalized)) {
    return normalized
  }
  return DEFAULT_TASK_CAPSULE_ID
}
