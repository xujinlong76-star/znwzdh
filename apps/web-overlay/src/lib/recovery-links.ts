/**
 * 恢复路径（单一来源）。
 *
 * 「找不到页面」是导航站最高频的失败面：外链失效、收藏里存了旧 id、
 * 手输路径打错一个字。此时用户最需要的是**立刻找到正确的东西**，
 * 而不是一句「页面未找到」+ 一个返回首页。
 *
 * 这些出口同时被 404 页使用；集中在这里的好处是可测：
 * 每条 href 都能对着 overlay 的真实路由表校验（见 test/not-found.test.ts），
 * 避免「恢复路径本身是死链」这种最讽刺的回归。
 */

/** 图标键：组件侧用 Record<RecoveryIcon, LucideIcon> 映射，TypeScript 保证不漏 */
export type RecoveryIcon =
  | 'home'
  | 'categories'
  | 'trending'
  | 'tags'
  | 'collections'
  | 'graph'
  | 'favorites'
  | 'marketplace'
  | 'scenes'
  | 'similar'

export interface RecoveryLink {
  /** 站内绝对路径 */
  href: string
  label: string
  /** 一句话说明这条路径能解决什么 */
  description: string
  icon: RecoveryIcon
}

/** 顺序有意义：越靠前越通用，404 页按此顺序展示 */
export const RECOVERY_LINKS: readonly RecoveryLink[] = [
  { href: '/', label: '返回主页', description: '回到导航主干，按分类浏览全部收录', icon: 'home' },
  // 薄分类页按 SEO 口径是 404（见 category-hub.test.ts）：这类 404 的用户
  // 本来就想按分类浏览，分类总览是最近的一个有效入口，必须排在前面。
  { href: '/category', label: '分类总览', description: '按主题从大类逐层下钻（只列已达标的分类）', icon: 'categories' },
  { href: '/hot', label: '热度榜', description: '看看最近全网在用什么', icon: 'trending' },
  // P2-7：死链详情页（/marketplace/<不存在的 slug>）的 404 必须有回市场出口。
  // 详情页自己的「插件未上架或不存在」态到不了——服务端 notFound() 先接走，
  // 用户只能从这里回市场；放进全局恢复路径，404 页按数据渲染即带上它。
  { href: '/marketplace', label: '返回插件市场', description: '回到插件市场，浏览全部插件或直接搜索', icon: 'marketplace' },
  // P0 词簇承接页（场景 / 平替）此前不在恢复出口里：/scenes 已进 sitemap，
  // /similar 的站内入口却只有工具栏与搜索对话框等客户端岛。404 的服务端
  // HTML（框架页 + proxy 真 404 共用本数据）是爬虫与落地用户都能抓到的
  // 可抓取内链，死链落地时也正是最需要「换个入口继续找」的时刻。
  { href: '/scenes', label: '场景工作流', description: '按场景找能办完一件事的网站流程，照着步骤走', icon: 'scenes' },
  { href: '/similar', label: '找平替', description: '输入网址或工具名，找最相似的替代网站', icon: 'similar' },
  { href: '/tags', label: '标签云', description: '按技术标签下钻，适合描述不了需求的时候', icon: 'tags' },
  { href: '/collections', label: '精选专题', description: '按主题成组浏览（地域 / 路线图 / 技术栈）', icon: 'collections' },
  { href: '/graph', label: '技术生态图谱', description: '看技术之间的关联与替代关系', icon: 'graph' },
  { href: '/favorites', label: '我的收藏', description: '回到你标记过的站点', icon: 'favorites' },
] as const
