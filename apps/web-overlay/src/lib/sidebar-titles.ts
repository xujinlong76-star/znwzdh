/**
 * 侧栏一级分类短标题（P0 C 线，2026-11-26）。
 *
 * 中枢 12 个一级分类里 7 个是 5–6 字「X 与 Y」结构（后端云与运维 /
 * 开发者资源 / 设计与创意 / 学习与科研 / 资讯与创作 / 影音与游戏 /
 * 生活与服务），在窄侧栏下会被 truncate 成「后端云与…」这类半截名。
 * 统一去「与」收成 4 字（后端云与运维 → 后端运维，其余同理），
 * 无歧义、与全称一一对应。
 *
 * 只改侧栏行内显示：全称仍保留在 title 悬停、收起态 tooltip 与
 * aria-label 里，主区 section 标题与数据本身一律不动。
 * 映射按全称精确匹配，未命中原样返回（5 个未截断分类与未来新分类
 * 不受影响）。本地基线数据的「运维与安全」与中枢标题不完全一致，
 * 同规则一并收敛（运维安全），避免两套数据表现不一。
 */
export const SIDEBAR_SHORT_TITLES: Record<string, string> = {
  '后端云与运维': '后端运维',
  '开发者资源': '开发资源',
  '设计与创意': '设计创意',
  '学习与科研': '学习科研',
  '资讯与创作': '资讯创作',
  '影音与游戏': '影音游戏',
  '生活与服务': '生活服务',
  '运维与安全': '运维安全',
}

/**
 * 取侧栏标题的短写映射：命中映射表用短标题，否则用原标题。
 * @param title 原始标题
 * @returns 侧栏显示的短标题
 */
export function sidebarShortTitle(title: string): string {
  return (Object.hasOwn(SIDEBAR_SHORT_TITLES, title) ? SIDEBAR_SHORT_TITLES[title] : undefined) ?? title
}

/**
 * 13 寸本（1024–1439px）68px 微缩导轨专用 2 字短标（2026-12-13 Priority+ 响应式收敛）：
 * 终结纯图标「盲盒导航」，在图标下方呈现 10px 两字标签，无需悬停即可一眼识别。
 */
export const SIDEBAR_RAIL_TITLES: Record<string, string> = {
  'AI 工具': 'AI',
  '后端云与运维': '云端',
  '开发者资源': '研发',
  '前端开发': '前端',
  '设计与创意': '设计',
  '效率办公': '效率',
  '学习与科研': '学习',
  '资讯与创作': '资讯',
  '影音与游戏': '影音',
  '生活与服务': '生活',
  '职业招聘': '招聘',
  '金融财经': '金融',
  '短剧': '短剧',
  '出海创作': '出海',
  '运维与安全': '运维',
}

export function sidebarRailTitle(title: string): string {
  const clean = (title || '').trim()
  if (!clean) return '分类'
  if (SIDEBAR_RAIL_TITLES[clean]) return SIDEBAR_RAIL_TITLES[clean]!
  const short4 = sidebarShortTitle(clean)
  return short4.length <= 2 ? short4 : short4.slice(0, 2)
}
