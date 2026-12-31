/**
 * llms.txt 内容生成（纯函数）。
 *
 * 背景（#844，2026-12-17 实测）：线上旧部署 /llms.txt 返回 200（3,753 B，
 * 含动态收录计数与 /topic/*、/workspace/* 等链接），但 main 无对应路由——
 * 按当前 main 重部署后该 URL 会无声 404；且旧内容里的 /topic/* 在 main
 * 无此路由，照搬即产死链。自主拍板：**保留 llms.txt，但内容只写 main
 * 实有路由**（不做 GEO 噱头、不堆关键词），计数类易过期数字一律不写，
 * 避免与真实收录量脱节后误导引用方。
 *
 * origin 必须由调用方经 siteOrigin() 传入（canonical/sitemap 同一来源），
 * 本函数不硬编码域名：规范域名口径（www，见 #857 仲裁）由部署 env 决定。
 */

/** llms.txt 收录的入口：路径必须在 main 有对应 page（单测守卫逐条核对）。 */
export const LLMS_ENTRIES: ReadonlyArray<{
  path: string
  label: string
  note: string
}> = [
  { path: '/', label: '首页', note: 'AI 工具选型与工作流导航，分类与场景入口' },
  { path: '/scenes', label: '场景找站', note: '按任务与工作场景组合的工具流' },
  { path: '/collections', label: '专题精选合集', note: '按工作流整理的精选工具清单' },
  { path: '/category', label: '全站分类目录', note: '按分类浏览全部收录站点' },
  { path: '/sites', label: '全站目录检索', note: '全部收录站点的目录页' },
  { path: '/tags', label: '主题标签索引', note: '按标签聚合的工具索引' },
  { path: '/hot', label: '热门工具', note: '近期热门收录工具' },
  { path: '/drama', label: '短剧专区', note: '短剧榜单快照与排播日历入口' },
  { path: '/similar', label: '平替发现', note: '按站点域名查找可替代工具' },
  { path: '/compare', label: '多工具对比', note: '多工具并列字段对比台' },
  { path: '/graph', label: '工具生态图谱', note: '站点关系与生态连接浏览' },
  { path: '/videos', label: 'AI 实战视频', note: 'AI 工具实操演示与教程合集' },
  { path: '/marketplace', label: '插件与网址包市场', note: '行业网址包、主题与多引擎搜索包' },
  { path: '/marketplace/categories', label: '插件分类浏览', note: '按类别浏览市场扩展与网址包' },
  { path: '/brief', label: '每日简报', note: 'AI 工具与行业动态简报' },
  { path: '/about', label: '关于58q8导航', note: '站点定位与核验方法说明' },
  { path: '/changelog', label: '更新日记', note: '每次完成工作的记录与状态' },
  { path: '/privacy', label: '隐私政策', note: '本地存储与隐私保护说明' },
  { path: '/terms', label: '使用条款', note: '服务范围与使用规范' },
  { path: '/en', label: 'English entry', note: 'English introduction to the 58q8 directory' },
]

/**
 * 生成 llms.txt 全文。
 *
 * @param origin 站点对外 origin（siteOrigin() 的返回值，无尾斜杠）
 * @returns llms.txt 文本（以换行结尾）
 */
export function buildLlmsTxt(origin: string): string {
  const base = origin.replace(/\/+$/, '')
  const lines = [
    '# 58q8导航',
    '',
    '> AI 工具选型与工作流平台：面向中文内容创作者与小微企业，提供工具发现、平替对比与核验信息（免费额度、商用许可、国内可用性均标注核验日期与证据范围）。',
    '',
    '## 核心入口',
    ...LLMS_ENTRIES.map((e) => `- [${e.label}](${base}${e.path}): ${e.note}`),
    '',
    '## 机器可读发现',
    `- [API 目录（RFC 9727）](${base}/.well-known/api-catalog): 全部机器可读公开出口的 linkset 登记（llms.txt/OpenSearch/sitemap/RSS/健康检查），与本文件互链`,
    '',
    '## 说明',
    '- 工具详情页路径形态为 /site/{id}，平替发现为 /similar/{domain}，多工具对比为 /compare。',
    '- 支持全站命令面板（Ctrl/⌘+Shift+K 或 /）直达任务、站点、子站与场景包；Ctrl/⌘+K 聚焦顶栏搜索框。',
    '- 离线阅读页位于 /offline（仅读取本机收藏与最近访问），PWA 清单位于 /manifest.webmanifest，RSS 订阅位于 /feed.xml。',
    '- 收录量、价格与可用性以各详情页的核验日期为准，本文件不写易过期的计数。',
    '',
  ]
  return lines.join('\n')
}
