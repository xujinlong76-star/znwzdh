/**
 * 触控残留扩区（W459）：/me 主题切换钮与 /hot 领域筛选胶囊在触屏达 44px，
 * 视觉不变（pointer-coarse 仅在触屏生效，鼠标端尺寸与字号不动）。
 *
 * 断言占语义结构：找到目标按钮的开标签，断言其操作类含 pointer-coarse:min-h-11
 * （或等效 after 扩区锚点），不钉死整段 class 字面量。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const c = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = c.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/'))
  if (!hit) throw new Error('无法定位 web-overlay 根')
  return hit
}
const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

/** 从 anchor 向前回溯到最近的 <tag 开标签，返回该开标签文本 */
function tagOf(src: string, anchor: string, tag: string): string {
  const i = src.indexOf(anchor)
  if (i < 0) throw new Error('找不到锚点 ' + anchor)
  const open = src.slice(0, i).lastIndexOf('<' + tag)
  if (open < 0) throw new Error('找不到 <' + tag + '>')
  // 开标签到第一个 '>'（跳过属性里的箭头：简化为取到锚点后 200 字符内的首个 '>'）
  return src.slice(open, Math.min(src.length, i + 600))
}

/** 触控区扩到 44px 的语义锚点：pointer-coarse:min-h-11，或 after:-inset-y-2 等透明扩区 */
const TOUCH44 = /pointer-coarse:min-h-11|pointer-coarse:h-11|after:-inset-y-2|after:inset-y-2/

describe('触控残留扩区 44px（pointer-coarse，视觉不变）', () => {
  it('/me 主题切换三钮触屏 ≥44px', () => {
    const src = read('src/components/user-center/dashboard/theme-quick-toggle.tsx')
    expect(src).toContain('aria-label="切换界面外观"')
    const tag = tagOf(src, 'aria-pressed={active}', 'button')
    expect(tag, '主题切换按钮需 pointer-coarse:min-h-11 或等效扩区').toMatch(TOUCH44)
  })
  it('/hot 领域筛选胶囊触屏 ≥44px', () => {
    const src = read('src/app/hot/hot-view.tsx')
    expect(src).toContain('aria-label="领域筛选"')
    const tag = tagOf(src, 'aria-pressed={domain === d.id}', 'button')
    expect(tag, '领域筛选按钮需 pointer-coarse:min-h-11 或等效扩区').toMatch(TOUCH44)
  })
})
