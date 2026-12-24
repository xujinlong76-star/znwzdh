import { getBrowserStorage, prepaintRead, readRaw, writeRaw } from './browser-storage'

/**
 * 双视觉风格系统（2026-12-20 William 拍板）：
 *   - 'editorial'：方案 B「索引编辑部」（默认 —— 暖象牙纸 / 墨黑 / 羊角朱红 / 建筑全直角）
 *   - 'atelier'  ：方案 A「清朗工坊」（冷灰纸感 / 钴蓝 / 微圆角卡片壳 + 图片直角）
 *
 * 结构 1:1 对标 lib/high-contrast.ts：纯状态 + localStorage 持久化 + 自定义事件 + 水合前防闪烁脚本。
 * 与深浅色主题（.dark）、卡片密度（data-density）、字号（font-size）、长辈模式（data-elder-mode）、
 * 高对比（data-high-contrast）正交叠加，互不覆盖。
 *
 * 维护提醒：若修改 VISUAL_STYLE_PREPAINT_SCRIPT 内容，必须同步更新
 * lib/csp-script-hashes.ts（test/csp-policy.test.ts 会复算校验）。
 */

export type VisualStyleId = 'editorial' | 'atelier'

export const DEFAULT_VISUAL_STYLE: VisualStyleId = 'editorial'

export const VISUAL_STYLE_STORAGE_KEY = 'navhub.visualStyle.v1'

export const VISUAL_STYLE_ATTR = 'data-visual-style'

export const VISUAL_STYLE_CHANGED_EVENT = 'navhub:visual-style-changed'

export const VISUAL_STYLE_ORDER: readonly VisualStyleId[] = ['editorial', 'atelier']

export const VISUAL_STYLE_META: Readonly<Record<VisualStyleId, {
  id: VisualStyleId
  label: string
  shortLabel: string
  description: string
}>> = {
  editorial: {
    id: 'editorial',
    label: '索引编辑部',
    shortLabel: '索引',
    description: '暖象牙纸 · 朱红印章 · 全直角目录',
  },
  atelier: {
    id: 'atelier',
    label: '清朗工坊',
    shortLabel: '工坊',
    description: '冷灰画布 · 钴蓝锚点 · 轻层次卡片',
  },
}

/** 校验并归一风格 ID；任何非法值/空值一律回落默认 'editorial'。 */
export function normalizeVisualStyle(value: unknown): VisualStyleId {
  return value === 'atelier' || value === 'editorial' ? value : DEFAULT_VISUAL_STYLE
}

/** 从本机存储读取当前视觉风格；不可读或值非法时回落默认。 */
export function loadVisualStyle(storage: Storage | null = null): VisualStyleId {
  const store = storage ?? (typeof window !== 'undefined' ? getBrowserStorage() : null)
  if (!store) return DEFAULT_VISUAL_STYLE
  try {
    const raw = readRaw(VISUAL_STYLE_STORAGE_KEY, store)
    if (!raw) return DEFAULT_VISUAL_STYLE
    return normalizeVisualStyle(raw.replace(/^"|"$/g, '').trim())
  } catch {
    return DEFAULT_VISUAL_STYLE
  }
}

/** 把风格属性落到 <html data-visual-style="...">，不触碰其他 data-* 属性或 .dark。 */
export function applyVisualStyle(style: VisualStyleId, root: HTMLElement | null): void {
  if (!root) return
  root.setAttribute(VISUAL_STYLE_ATTR, normalizeVisualStyle(style))
}

/** 切换并持久化双视觉风格，发事件通知同页其他开关实例同步。 */
export function setVisualStyle(
  style: VisualStyleId,
  storage: Storage | null = null,
): VisualStyleId {
  const next = normalizeVisualStyle(style)
  const store = storage ?? (typeof window !== 'undefined' ? getBrowserStorage() : null)
  if (store) {
    try {
      writeRaw(VISUAL_STYLE_STORAGE_KEY, next, store)
    } catch {
      /* 本机存储不可用时本次会话仍生效 */
    }
  }
  applyVisualStyle(next, typeof document !== 'undefined' ? document.documentElement : null)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(VISUAL_STYLE_CHANGED_EVENT, { detail: { style: next } }))
  }
  return next
}

/** 水合前内联预绘脚本（纯编译期常量，无外部输入）：首帧前即写入 data-visual-style，零闪烁。 */
export const VISUAL_STYLE_PREPAINT_SCRIPT = [
  '(function(){',
  'try{',
  `var raw=${prepaintRead(VISUAL_STYLE_STORAGE_KEY)};`,
  'var s="editorial";',
  'if(raw){var v=String(raw).replace(/^"|"$/g,"").trim();if(v==="atelier"||v==="editorial"){s=v;}}',
  `document.documentElement.setAttribute("${VISUAL_STYLE_ATTR}",s);`,
  '}catch(e){}',
  '})();',
].join('')
