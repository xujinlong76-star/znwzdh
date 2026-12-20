/**
 * 视觉成品度 · 图片/横幅直角红线守卫（2026-12-20 改写，原 2026-12-16 圆角守卫）。
 *
 * 原因：William 与 Muse 于 2026-12-20 终审裁定全站图片、图标与横幅容器一律
 * 直角（0px / rounded-none），消除与直角红线的冲突；同时保留既定 h-28 整宽
 * 尺寸，不压扁自定义图片/横幅宽高。断言随新行为改写，不删守卫。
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
