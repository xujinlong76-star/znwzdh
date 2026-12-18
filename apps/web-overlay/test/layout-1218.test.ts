/**
 * 排版 P2 守卫（2026-12-18 人工测试，实施线 F）。
 *
 * 逐项锁住：小猫不遮顶栏、多页全局顶栏、卡片标题截断、collections
 * 封面不切、scenes 孤行、DIY 菜单溢出 + Esc 退出、登录页已登录跳转
 * + 防布局跳动、账号页 UUID 脱敏、当前设备不可踢。
 * 图片直角（rounded-none）、自设尺寸不动（本守卫不锁尺寸类）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

describe('layout-1218 排版修复', () => {
  it('小猫：z 低于顶栏且拖动/恢复位置 top 不进顶栏区', () => {
    const globals = read('src/styles/globals.css')
    expect(globals).toContain('#xiaomaomao {')
    expect(globals).toMatch(/#xiaomaomao \{\s*z-index: 25 !important;/)
    const widget = read('public/xiaomaomao/xiaomaomao.min.js')
    // applySavedPos / 拖动 / play 三处 top 钳制下限均为 72（顶栏 56 + 呼吸位）
    expect(widget).toContain('var top=Math.max(72,Math.min(Math.max(72,window.innerHeight-rh-4),store.pos.top))')
    expect(widget).toContain('var top=Math.max(72,Math.min(maxT,drag.oy+dy))')
    expect(widget).not.toContain('var top=Math.max(4,Math.min(maxT,drag.oy+dy))')
  })

  it('全局顶栏组件存在且挂到缺顶栏的公开页/段', () => {
    expect(existsSync(resolve(ROOT, 'src/components/global-top-bar.tsx'))).toBe(true)
    const bar = read('src/components/global-top-bar.tsx')
    expect(bar).toContain('sticky top-0 z-30')
    expect(bar).toContain('rounded-none')
    for (const rel of [
      'src/app/marketplace/layout.tsx',
      'src/app/collections/layout.tsx',
      'src/app/scenes/page.tsx',
      'src/app/about/page.tsx',
      'src/app/privacy/page.tsx',
      'src/app/terms/page.tsx',
      'src/app/ask/page.tsx',
      'src/app/submit/page.tsx',
      'src/app/weather/page.tsx',
    ]) {
      expect(read(rel), rel).toContain('GlobalTopBar')
    }
  })

  it('卡片标题：不再双重预留右内边距截断，截断处有完整 title', () => {
    const card = read('src/components/site-card.tsx')
    expect(card).not.toContain("truncate pr-8")
    expect(card).toContain('title={title}')
  })

  it('collections 封面：图标不重叠切边、直角、object-contain', () => {
    const board = read('src/components/collection-board.tsx')
    expect(board).not.toContain('-space-x-')
    expect(board).toContain('rounded-none')
    expect(board).toContain('shrink-0')
  })

  it('scenes：标题/描述防孤行，描述预留两行高对齐', () => {
    const explorer = read('src/components/scenes/scenes-explorer.tsx')
    expect(explorer).toContain('text-balance')
    expect(explorer).toContain('text-pretty')
    expect(explorer).toContain('min-h-[2lh]')
  })

  it('DIY 菜单：下拉内容限宽限高可滚动；Esc 在 DIY 输入框内也能退出', () => {
    const menu = read('src/components/ui/dropdown-menu.tsx')
    expect(menu).toContain('max-w-[calc(100vw-1rem)]')
    expect(menu).toContain('overflow-y-auto')
    expect(menu).toContain('--radix-dropdown-menu-content-available-height')
    const toolbar = read('src/components/home-diy-toolbar.tsx')
    expect(toolbar).toContain('data-diy-hud')
    expect(toolbar).toMatch(/isInput && !inDiyHud/)
  })

  it('登录页：已登录自动跳转，providers 未知时预留标签栏高度防跳动', () => {
    const page = read('src/app/auth/signin/page.tsx')
    expect(page).toContain('getCurrentSession')
    expect(page).toContain('router.replace')
    expect(page).toContain('availableProviders === null')
    expect(page).not.toContain('rounded-lg border border-white/20')
    expect(page).not.toContain('rounded-xl border border-border shadow-md')
  })

  it('账号页：身份 UUID 脱敏展示，不再明文 title', () => {
    const view = read('src/app/me/account/account-view.tsx')
    expect(view).toContain('maskIdentity')
    expect(view).not.toContain('title={overview.identity}')
    expect(view).not.toContain('{overview.identity}\n')
  })

  it('当前设备：踢出按钮禁用并说明走退出登录', () => {
    const panel = read('src/components/user-center/session-devices-panel.tsx')
    expect(panel).toMatch(/disabled=\{[^}]*isCurrent/)
    expect(panel).toContain('当前设备请用退出登录')
  })
})
