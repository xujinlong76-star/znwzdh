/**
 * similar-sites-explorer 的本地存储与展示 helper（2026-12-25 01:28 维护轮
 * ratchet 真提取：原文件 1998 行超基线 1997，把与渲染无关的反馈/置顶
 * 存储读写、主机名与相似度配色纯函数拆到本模块，行为与原实现逐字一致）。
 */
import { readRaw, writeRaw, writeRawOrThrow } from '@/lib/browser-storage'

const FEEDBACK_STORAGE_KEY = 'navhub.similar.feedback.v1'
const CUSTOM_QUICKPINS_KEY = 'navhub.custom.quickpins.v1'

// 读相似结果反馈（顶 / 踩）：解析失败或服务端渲染返回空对象

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function readFeedbackMap(): Record<string, 'up' | 'down'> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = readRaw(FEEDBACK_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, 'up' | 'down'>) : {}
  } catch {
    return {}
  }
}

// 写相似结果反馈：隐私模式静默忽略
export function writeFeedbackMap(map: Record<string, 'up' | 'down'>) {
  if (typeof window === 'undefined') return
  try {
    writeRaw(FEEDBACK_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // 隐私模式静默忽略
  }
}

// 读自定义置顶映射：解析失败或非数组返回空对象
export function readPinnedMap(): Record<string, boolean> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = readRaw(CUSTOM_QUICKPINS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return {}
    const out: Record<string, boolean> = {}
    for (const item of parsed) {
      if (item && typeof item.id === 'string') setOwnRecordValue(out, item.id, true)
    }
    return out
  } catch {
    return {}
  }
}

// 切换自定义置顶：已置顶则移除，未置顶则追加并记置顶时间
export function toggleCustomQuickPin(site: { id: string; title: string; url: string; iconKey?: string | null }): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = readRaw(CUSTOM_QUICKPINS_KEY)
    const list: Array<{ id: string; title: string; url: string; iconKey?: string | null; pinnedAt: number }> = raw
      ? JSON.parse(raw)
      : []
    const exists = list.some((x) => x.id === site.id)
    const next = exists
      ? list.filter((x) => x.id !== site.id)
      : [{ id: site.id, title: site.title, url: site.url, iconKey: site.iconKey ?? null, pinnedAt: Date.now() }, ...list].slice(0, 30)
    writeRawOrThrow(CUSTOM_QUICKPINS_KEY, JSON.stringify(next))
    return !exists
  } catch {
    return false
  }
}

// 取 URL 主机名并去 www 前缀，解析失败返回原串
export function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

// 按相似度百分比取徽章、进度条、环形颜色与文案
export function similarityTone(percent: number): {
  badge: string
  bar: string
  stroke: string
  label: string
} {
  if (percent >= 80) {
    return {
      badge: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      bar: 'bg-emerald-500',
      stroke: 'stroke-emerald-500',
      label: '极高相似',
    }
  }
  if (percent >= 60) {
    return {
      badge: 'border-primary/35 bg-primary/10 text-primary',
      bar: 'bg-primary',
      stroke: 'stroke-primary',
      label: '高度相关',
    }
  }
  if (percent >= 40) {
    return {
      badge: 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300',
      bar: 'bg-sky-500',
      stroke: 'stroke-sky-500',
      label: '相关延伸',
    }
  }
  return {
    badge: 'border-border bg-muted text-muted-foreground',
    bar: 'bg-muted-foreground',
    stroke: 'stroke-muted-foreground',
    label: '参考拓展',
  }
}
