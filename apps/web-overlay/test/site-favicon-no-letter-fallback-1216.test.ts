/**
 * 图标 SSR 可见 · 无图兜底用中性图标（William 红线：不要字母替代图标）。
 *
 * 2026-12-16 用户裁定 B：site-favicon.tsx 是 SSR 首屏每个站卡都渲染的图标组件，
 * 其「底层兜底」此前用确定性渐变 + 标题首字（monogram）占位，属 William 明令
 * 「保证每个网站都有图标，不要字母替代」的红线（docs/ICON-DEEPDIVE3-2026-12-03.md:3）。
 * 本守卫钉住：兜底层不再输出字母文本，改为 aria-hidden 的中性 lucide 图标，
 * 且渐变底/尺寸口径（含 monogramSizeClassName prop）不变。
 *
 * 语义结构守卫，不钉死具体图标名之外的样式字面量；extractFaviconMonogram
 * 仍是公开导出（iconbatch / gradient 等测试依赖它），只禁止在渲染层当可见文本。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
// 提交树在 apps/web-overlay/test、镜像树在 apps/web/test，两种布局 ../.. 都落到 apps/，
// 再接 web-overlay 即为覆盖层源根。
const ROOT = join(HERE, '..', '..', 'web-overlay')
const src = readFileSync(join(ROOT, 'src/components/site-favicon.tsx'), 'utf8')
const renderBlock = src.slice(src.indexOf('双层渲染架构'))

describe('图标 SSR 可见：无图兜底不得用字母替代', () => {
  it('双层渲染区块存在（锚点在位，防 -1 静默空串）', () => {
    expect(src).toContain('双层渲染架构')
    expect(renderBlock.length).toBeGreaterThan(100)
  })

  it('底层兜底不再渲染 monogram 字母文本', () => {
    expect(renderBlock).not.toMatch(/\{monogram\}/)
  })

  it('底层兜底渲染 aria-hidden 的中性 lucide 图标', () => {
    expect(renderBlock).toMatch(/<Globe\b/)
    expect(renderBlock).toMatch(/aria-hidden/)
  })

  it('保留渐变底与尺寸口径（William 自定义尺寸不动）', () => {
    expect(src).toContain('background: gradient.cssGradient')
    expect(src).toContain('color: gradient.textColor')
    expect(src).toContain('monogramSizeClassName')
    // 公开导出仍在（iconbatch / gradient 测试依赖），只禁止渲染层可见文本
    expect(src).toContain('export function extractFaviconMonogram')
  })
})
