/**
 * 视觉成品度 · 图片圆角残留守卫（2026-12-16）。
 *
 * 走查发现：rich 卡片横幅（navigation-card.tsx -> CardThumbnailVisual）的
 * boxClassName 只有 "h-28 w-full shrink-0"，无圆角；卡片根 overflow-hidden
 * 的裁剪圆角只在非编辑态生效，编辑态 overflow-visible! 时横幅四角露出直角，
 * 且 banner 自身作为独立色块/图片条应有圆角。修复只加圆角类，不改 William
 * 定性/既定的 h-28 高度与整宽尺寸（保留自定义尺寸）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
// 测试在 apps/web-overlay/test 与镜像 apps/web/test 两处都会运行，
// 两种布局下 ../.. 都落到 apps/，再接 web-overlay 即为覆盖层根。
const ROOT = join(HERE, '..', '..', 'web-overlay')
const readOverlay = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('照片/图片直角红线：rich 卡片横幅', () => {
  it('banner box 保留 h-28 w-full shrink-0 且为 0px 直角（rounded-none）', () => {
    const src = readOverlay('src/components/navigation-card.tsx')
    // 保留既定横幅尺寸（h-28 = 112px 高度 / 整宽）
    expect(src).toContain('h-28 w-full shrink-0')
    // 2026-12-20 新行为：横幅容器统一直角 rounded-none，禁止回退 rounded-xl
    expect(src).toMatch(/boxClassName="h-28 w-full shrink-0 rounded-none"/)
    expect(src).not.toContain('boxClassName="h-28 w-full shrink-0 rounded-xl"')
  })
})
