/**
 * 全站中文关键词矩阵生成器（2026-12-13 SEO 关键词打磨）。
 *
 * 设计原则：
 * 1. 只使用页面真实存在的名称、分类、标签与站点标题合成自然搜索短语，绝不堆砌无关热词；
 * 2. 统一去重、去空白、控量（默认上限 10–12 词），兼顾百度/搜狗/360/必应中文的
 *    meta keywords 相关性信号，同时避免触发任何搜索引擎的关键词堆砌降权；
 * 3. 与 site-description.ts 同源，纯函数无副作用，便于单测长期把关。
 */

const DEFAULT_MAX_KEYWORDS = 12

/** 去空、去重（大小写不敏感）并按上限截断，返回逗号分隔的 meta keywords 串 */
export function joinKeywords(terms: Array<string | null | undefined>, max = DEFAULT_MAX_KEYWORDS): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of terms) {
    const clean = (raw ?? '').trim().replace(/[,，;；]+/g, ' ').replace(/\s+/g, ' ').trim()
    if (!clean || clean.length > 32) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= max) break
  }
  return out.join(',')
}

/** 首页核心词库：覆盖品牌词 + 导航大词 + 高意图垂直品类词 */
export function homeKeywords(brand?: string | null): string {
  return joinKeywords([
    brand,
    '网址导航',
    'AI工具导航',
    'AI网站大全',
    '实用网站推荐',
    '免费在线工具',
    '热门短剧网站',
    '效率办公导航',
    '学习考试网站',
    '设计素材网站',
    '开发者工具大全',
    '场景找站',
  ])
}

/** 分类详情页关键词（255 类）：分类主词 + 搜索后缀 + 子分类 + 代表站点 */
export function categoryKeywords(input: {
  name: string
  childNames?: string[]
  topSiteTitles?: string[]
}): string {
  const n = (input.name ?? '').trim()
  const base = n
    ? [`${n}网站大全`, `${n}网站推荐`, `${n}导航`, n]
    : ['网站分类大全', '实用网站导航']
  return joinKeywords([
    ...base,
    ...(input.childNames ?? []).slice(0, 4),
    ...(input.topSiteTitles ?? []).slice(0, 4),
  ])
}

/** 标签详情页关键词（737+ 长尾页）：标签词 + 搜法后缀 + 关联主题 + 代表站点 */
export function tagKeywords(input: {
  name: string
  relatedNames?: string[]
  topSiteTitles?: string[]
}): string {
  const n = (input.name ?? '').trim()
  const base = n
    ? [`${n}网站推荐`, `${n}工具大全`, `${n}资源合集`, n]
    : ['主题标签导航']
  return joinKeywords([
    ...base,
    ...(input.relatedNames ?? []).slice(0, 4),
    ...(input.topSiteTitles ?? []).slice(0, 4),
  ])
}

/** 站点详情页关键词（6,600+ 页）：精准接住「X官网」「X平替」「X类似网站」长尾搜索 */
export function siteKeywords(input: {
  title: string
  categoryName?: string | null
  tags?: string[] | null
}): string {
  const t = (input.title ?? '').trim()
  const cat = (input.categoryName ?? '').trim()
  return joinKeywords([
    t,
    t ? `${t}官网` : '',
    t ? `${t}平替` : '',
    t ? `${t}类似网站` : '',
    cat,
    cat ? `${cat}网站大全` : '',
    ...(input.tags ?? []).slice(0, 5),
  ])
}

/** 场景落地页关键词（24 个任务流）：接住「做PPT的网站」「剪视频工具」等任务意图词 */
export function sceneKeywords(input: {
  title: string
  stepLabels?: string[]
  topSiteTitles?: string[]
}): string {
  const t = (input.title ?? '').trim()
  return joinKeywords([
    t ? `${t}网站` : '',
    t ? `${t}工具推荐` : '',
    t ? `${t}全流程` : '',
    t,
    ...(input.stepLabels ?? []).slice(0, 3),
    ...(input.topSiteTitles ?? []).slice(0, 4),
  ])
}

export const HUB_KEYWORDS = {
  categoryIndex: joinKeywords([
    '网站分类大全',
    'AI工具分类',
    '在线工具导航',
    '开发编程网站',
    '设计素材导航',
    '效率办公工具',
    '热门短剧平台',
    '学习考试网站',
    '出海创作工具',
    '网址导航目录',
  ]),
  tagsIndex: joinKeywords([
    '网站主题标签',
    '开源网站大全',
    '免费在线工具',
    'AI写作工具',
    'AI绘画网站',
    '效率软件推荐',
    '设计资源合集',
    '自托管工具',
    '开发者工具导航',
    '实用网站标签云',
  ]),
  hot: joinKeywords([
    '热门网站排行榜',
    '今日热榜网站',
    '飙升AI工具榜',
    '热门实用工具',
    '每日热门网址',
    '热门导航插件榜',
    '最新收录网站',
    '山羊胡热榜',
  ]),
  sitesDirectory: joinKeywords([
    '全部网站目录',
    '网址大全索引',
    '实用网站合集',
    'AI工具收录目录',
    '优质网站推荐',
    '中文网址导航',
    '工具网站大全',
  ]),
  scenesIndex: joinKeywords([
    '场景找站',
    '做PPT网站',
    '剪视频工具',
    '写论文网站',
    '做短剧流程',
    'AI漫剧工具',
    '效率工作流导航',
    '一站式网站流程',
  ]),
  collectionsIndex: joinKeywords([
    '精选网站合集',
    '主题网址专题',
    '实用工具清单',
    'AI工具合集',
    '效率办公合集',
    '设计创作专题',
    '网址收藏夹',
  ]),
  drama: joinKeywords([
    '热门短剧网站',
    '短剧网站大全',
    '免费短剧平台',
    '红果短剧',
    '抖音短剧',
    '快手短剧',
    '漫剧排行榜',
    '追剧清单',
    '每日短剧更新',
  ]),
  marketplace: joinKeywords([
    '网址导航插件市场',
    '声明式网址包',
    '浏览器起始页主题',
    '工作台预设',
    '搜索引擎包',
    '导航扩展插件',
    '山羊胡插件市场',
  ]),
  marketplaceCategories: joinKeywords([
    '导航插件分类',
    '网站包分类',
    '工作台预设大全',
    '导航主题扩展',
    '自定义搜索引擎包',
    '组合插件包',
  ]),
  weather: joinKeywords([
    '实时天气查询',
    '24小时天气预报',
    '7日天气预报',
    '空气质量AQI查询',
    '全国城市天气',
    '在线天气预报',
  ]),
  similar: joinKeywords([
    '相似网站查询',
    '竞品平替工具',
    '替代网站推荐',
    '同类型网站发现',
    '免费平替软件',
    '类似网站大全',
  ]),
} as const
