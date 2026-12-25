import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay') && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}
const read = (rel: string) => readFileSync(join(overlayRoot(), rel), 'utf8')

describe('用户中心（/me）重新设计守卫', () => {
  it('顶部导航采用高不透明吸顶防透字，且移动端滚动蒙版收口在内层防止按钮被铃铛分割线裁切', () => {
    // 2026-11-30 接线线按新行为改写（R7）：壳层线 a8a8d490 把 /me 的吸顶子导航
    // 从 layout.tsx 拆到 me-layout-chrome.tsx（MeLayoutChrome），layout.tsx 只剩
    // <MeLayoutChrome> 转发；吸顶类名本身未变，只是换了落点，故断言跟随落点改读
    // me-layout-chrome.tsx，不断言不删。
    const chrome = read('src/components/user-center/me-layout-chrome.tsx')
    expect(chrome).toContain('bg-background/95 backdrop-blur-md')
    expect(chrome).toContain('border-b border-border/50')

    const nav = read('src/components/user-center/user-center-nav.tsx')
    expect(nav).toContain('bg-card/95')
    expect(nav).toContain('pr-4 sm:gap-1 sm:pr-0')
  })

  it('/me 概览使用紧凑氛围页头 + 顶部快捷主题切换，且全部功能入口优先展示（成长横幅已删）', () => {
    const view = read('src/app/me/me-view.tsx')
    expect(view).toContain('<CenterPageHeader\n        compact')
    expect(view).toContain('<ThemeQuickToggle />')

    // 成长系统已于 2026-12-11 删除：概览不再有成长面板/横幅，入口组直接展示；
    // 断言按新行为改写为负空间守卫（面板与横幅不得回来）。
    const anonBlock = view.slice(view.indexOf("state === 'anonymous'"), view.indexOf("state === 'error'"))
    expect(anonBlock.indexOf('<EntryGroups')).toBeGreaterThan(-1)
    expect(anonBlock).not.toContain('<GrowthPanelLazy />')
    expect(anonBlock).not.toContain('<GrowthBanner')

    const readyBlock = view.slice(view.indexOf("state === 'ready'"))
    expect(readyBlock.indexOf('<EntryGroups')).toBeGreaterThan(-1)
    expect(readyBlock).not.toContain('<GrowthPanelLazy />')
    expect(readyBlock).not.toContain('<GrowthBanner')
  })

  it('最近操作接近视口才下载，并提供键盘与读屏可用的显式加载入口', () => {
    const view = read('src/app/me/me-view.tsx')
    expect(view).toContain("import('@/components/user-center/dashboard/recent-activity')")
    expect(view).toContain("new IntersectionObserver(")
    expect(view).toContain("{ rootMargin: '600px' }")
    expect(view).toContain('aria-label="最近操作"')
    expect(view).toContain('加载最近操作')
    expect(view).toContain('onClick={load}')
    expect(view).toContain('const handleReady = useCallback(() => {')
    expect(view).toContain('hostRef.current?.focus()')
    expect(view).toContain('<RecentActivity items={items} onReady={handleReady} />')

    const recent = read('src/components/user-center/dashboard/recent-activity.tsx')
    expect(recent).toContain('onReady?: () => void')
    expect(recent).toContain('onReady?.()')
  })

  it('匿名身份卡采用实线 Bento 样式并融合本机资产速览，不重复打印两遍匿名 ID', () => {
    const card = read('src/components/user-center/dashboard/account-card.tsx')
    expect(card).not.toContain('border-dashed')
    expect(card).toContain('WATCHLIST_STORAGE_KEY')
    expect(card).toContain('本机收藏')
    expect(card).toContain('追剧清单')
    expect(card).toContain('离线占用')
    // 隐私文案守卫（线5429备稿）：匿名本机收藏是明文保存/同步，E2EE 只属可选加密金库，
    // 账号卡不得再把本机保存泛化成端到端加密背书（旧句在真实旧码上必红）。
    expect(card).toContain('匿名数据默认只保存在本机')
    expect(card).toContain('本机收藏与偏好未做端到端加密')
    expect(card).toContain('普通收藏以明文字段同步并按账号隔离')
    expect(card).toContain('端到端加密仅适用于可选的加密金库')
    expect(card).not.toContain('仅本机可见的端到端加密（E2EE）')
    expect(card).not.toContain('E2EE 端到端密钥受本机设备环境隔离')
  })

  it('全部入口采用 2×2 平衡象限卡片组，消除 4-3-3-3 尾部留白', () => {
    const entries = read('src/components/user-center/dashboard/entry-groups.tsx')
    expect(entries).toContain('grid gap-3 md:grid-cols-2')
  })

})
