import { readRaw, writeRaw } from '@/lib/browser-storage'

/**
 * similar-hub-client 的静态常量、联想/轨迹类型与最近查询历史读写。
 * 自 similar-hub-client.tsx 提取（file-line-ratchet 收紧，每小时维护 2026-12-24 20:28）。
 */

const RECENT_HISTORY_KEY = 'navhub.similar.history.v1'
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

// 读最近的相似查询历史：解析失败或服务端渲染返回空数组
export function readRecentHistory(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = readRaw(RECENT_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, MAX_HISTORY_ITEMS)
      : []
  } catch {
    return []
  }
}

// 写最近的相似查询历史：只留最近 N 条，隐私模式静默忽略
export function writeRecentHistory(items: string[]) {
  if (typeof window === 'undefined') return
  try {
    writeRaw(RECENT_HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)))
  } catch {
    // 隐私模式静默忽略
  }
}
