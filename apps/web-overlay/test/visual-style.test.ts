import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VISUAL_STYLE,
  VISUAL_STYLE_ATTR,
  VISUAL_STYLE_CHANGED_EVENT,
  VISUAL_STYLE_META,
  VISUAL_STYLE_ORDER,
  VISUAL_STYLE_PREPAINT_SCRIPT,
  VISUAL_STYLE_STORAGE_KEY,
  applyVisualStyle,
  loadVisualStyle,
  normalizeVisualStyle,
  setVisualStyle,
} from '@/lib/visual-style'
import { PRIMARY_SIDEBAR_TITLES, partitionSidebarCategories } from '@/lib/homepage-slim'
import { PREPAINT_SCRIPT_HASHES } from '@/lib/csp-script-hashes'

const overlaySrc = (rel: string) =>
  readFileSync(join(process.cwd(), 'apps/web-overlay/src', rel), 'utf8')

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(k: string) { return map.get(k) ?? null },
    key(i: number) { return [...map.keys()][i] ?? null },
    removeItem(k: string) { map.delete(k) },
    setItem(k: string, v: string) { map.set(k, v) },
  }
}

describe('双视觉风格系统（方案 B 索引编辑部 / 方案 A 清朗工坊）', () => {
  it('默认值与合法值校验：非法值统一回落 editorial', () => {
    expect(DEFAULT_VISUAL_STYLE).toBe('editorial')
    expect(VISUAL_STYLE_ORDER).toEqual(['editorial', 'atelier'])
    expect(normalizeVisualStyle('atelier')).toBe('atelier')
    expect(normalizeVisualStyle('editorial')).toBe('editorial')
    expect(normalizeVisualStyle('unknown')).toBe('editorial')
    expect(normalizeVisualStyle(null)).toBe('editorial')
    expect(VISUAL_STYLE_META.editorial.label).toBe('索引编辑部')
    expect(VISUAL_STYLE_META.atelier.label).toBe('清朗工坊')
  })

  it('读写与持久化：loadVisualStyle 兼容裸字符串与 JSON 引号字符串', () => {
    expect(loadVisualStyle(null)).toBe('editorial')
    expect(loadVisualStyle(createMemoryStorage())).toBe('editorial')
    expect(loadVisualStyle(createMemoryStorage({ [VISUAL_STYLE_STORAGE_KEY]: 'atelier' }))).toBe('atelier')
    expect(loadVisualStyle(createMemoryStorage({ [VISUAL_STYLE_STORAGE_KEY]: '"atelier"' }))).toBe('atelier')
    expect(loadVisualStyle(createMemoryStorage({ [VISUAL_STYLE_STORAGE_KEY]: 'garbage' }))).toBe('editorial')
  })

  it('applyVisualStyle 与 setVisualStyle：正确写 <html data-visual-style> 且发事件', () => {
    const attrs = new Map<string, string>()
    const root = { setAttribute: (k: string, v: string) => attrs.set(k, v) } as unknown as HTMLElement
    applyVisualStyle('atelier', root)
    expect(attrs.get(VISUAL_STYLE_ATTR)).toBe('atelier')

    const storage = createMemoryStorage()
    const spy = vi.fn()
    const prevWin = (globalThis as { window?: unknown }).window
    const prevDoc = (globalThis as { document?: unknown }).document
    ;(globalThis as { window?: unknown }).window = { dispatchEvent: spy }
    ;(globalThis as { document?: unknown }).document = { documentElement: root }
    try {
      expect(setVisualStyle('editorial', storage)).toBe('editorial')
      expect(storage.getItem(VISUAL_STYLE_STORAGE_KEY)).toBe('editorial')
      expect(attrs.get(VISUAL_STYLE_ATTR)).toBe('editorial')
      expect(spy).toHaveBeenCalledTimes(1)
      expect((spy.mock.calls[0][0] as CustomEvent).type).toBe(VISUAL_STYLE_CHANGED_EVENT)
    } finally {
      ;(globalThis as { window?: unknown }).window = prevWin
      ;(globalThis as { document?: unknown }).document = prevDoc
    }
  })

  it('水合前预绘脚本哈希已登记在 csp-script-hashes.ts', () => {
    const hash = 'sha256-' + createHash('sha256').update(VISUAL_STYLE_PREPAINT_SCRIPT, 'utf8').digest('base64')
    expect(PREPAINT_SCRIPT_HASHES).toContain(hash)
  })

  it('CSS 契约：双风格浅深四格齐全、图片/图标/截图 0px 直角且不强压自定义尺寸', () => {
    const css = overlaySrc('styles/visual-styles.css')
    expect(css).toContain('html[data-visual-style="editorial"]:not([data-high-contrast="on"])')
    expect(css).toContain('.dark[data-visual-style="editorial"]:not([data-high-contrast="on"])')
    expect(css).toContain('html[data-visual-style="atelier"]:not([data-high-contrast="on"])')
    expect(css).toContain('.dark[data-visual-style="atelier"]:not([data-high-contrast="on"])')
    expect(css).toContain('border-radius: 0 !important;')
    expect(css).toContain('[data-custom-size]')
    // 禁止一刀切强制压扁图片宽高
    expect(css).not.toMatch(/img\s*\{[^}]*width\s*:\s*\d+px\s*!important/i)
    expect(css).not.toMatch(/img\s*\{[^}]*height\s*:\s*\d+px\s*!important/i)
  })

  it('切换器已接入「更多」菜单、外观浮层与页脚（顶栏不增加第 4 按钮）', () => {
    const layout = overlaySrc('app/layout.tsx')
    expect(layout).toContain("import \"@/styles/visual-styles.css\"")
    expect(layout).toContain('id="visual-style-prepaint"')
    expect(layout).toContain('VISUAL_STYLE_PREPAINT_SCRIPT')

    expect(overlaySrc('components/navigation-toolbar.tsx')).toContain('<VisualStyleToggle')
    expect(overlaySrc('components/appearance-quick-popover.tsx')).toContain('<VisualStyleToggle')
    expect(overlaySrc('components/footer.tsx')).toContain('<VisualStyleToggle')
  })

  it('侧栏 6 大高频分类含 William 指定的「消费生活」，并兼容旧版中枢类目别名且不超过 6 项', () => {
    expect(PRIMARY_SIDEBAR_TITLES).toEqual([
      'AI 工具',
      '设计与创意',
      '效率办公',
      '学习成长',
      '后端与云',
      '消费生活',
    ])
    const sample = [
      'AI 工具', '设计与创意', '效率办公', '学习成长', '后端与云', '消费生活',
      '开发者资源', '前端开发', '短剧',
    ].map((title) => ({ title }))
    const { primary, explore } = partitionSidebarCategories(sample)
    expect(primary.length).toBe(6)
    expect(primary.map((c) => c.title)).toContain('消费生活')
    expect(explore.map((c) => c.title)).toContain('短剧')

    // 兼容线上旧中枢标题（后端云与运维 / 学习与科研 / 生活与服务）
    const legacy = [
      'AI 工具', '后端云与运维', '设计与创意', '效率办公', '学习与科研', '生活与服务',
      '开发者资源', '前端开发', '影音与游戏',
    ].map((title) => ({ title }))
    const legacyRes = partitionSidebarCategories(legacy)
    expect(legacyRes.primary.length).toBe(6)
    expect(legacyRes.primary.map((c) => c.title)).toContain('生活与服务')
  })
})
