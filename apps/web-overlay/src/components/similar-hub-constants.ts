/**
 * similar-hub-client 常量与辅助类型（行数棘轮拆分）。
 */
export const RECENT_HISTORY_KEY = 'navhub.similar.history.v1'
export const MAX_HISTORY_ITEMS = 8

export interface AutocompleteSite {
  id: string
  title: string
  url: string
  iconKey?: string | null
  description?: string | null
  categoryName?: string | null
}

export interface TrailNode {
  query: string
  label: string
}

export const QUICK_EXAMPLES = [
  { label: '类似 Cursor 的免费国产平替', q: '类似 Cursor 的免费国产平替', isNl: true },
  { label: '类似 Notion 但开源', q: '类似 Notion 但开源', isNl: true },
  { label: 'GitHub', q: 'github.com', isNl: false },
  { label: 'Figma', q: 'figma.com', isNl: false },
  { label: 'ChatGPT', q: 'chatgpt.com', isNl: false },
  { label: '豆瓣电影', q: 'douban.com', isNl: false },
  { label: 'DeepSeek', q: 'deepseek.com', isNl: false },
]

export const HERO_DIMS = [
  { label: '分类亲缘', weight: '28%' },
  { label: '语义内容', weight: '27%' },
  { label: '标签特异性', weight: '23%' },
  { label: '图谱受众', weight: '14%' },
  { label: '产品定位', weight: '8%' },
]
