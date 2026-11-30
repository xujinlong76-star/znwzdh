import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { VIEW_MODE_IDS } from '@/lib/modular/card-display-modes'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件: ' + rel)
  return readFileSync(hit, 'utf8')
}

/**
 * W8-02：`/vm/[mode]` 轻量变体契约。
 *
 * 拆分前：vm 页 `export { default } from "../../page"`，与首页同一份客户端 chunk，
 * 预算文件里两者同值 1,486,848 B。拆分后变体是独立的轻量客户端树。
 * 这些断言是「拆分没被悄悄合回去」的守卫：任何一行失败都说明变体又与首页同构了。
 */
describe('/vm/[mode] 轻量变体（W8-02）', () => {
  const vmSrc = overlaySource('src/app/vm/[mode]/page.tsx')
  const lightSrc = overlaySource('src/components/vm-light-content.tsx')
  const homeDataSrc = overlaySource('src/lib/server/home-data.ts')
  const pageSrc = overlaySource('src/app/page.tsx')

  it('vm 页不 import 首页 page.tsx、不渲染 NavigationContent', () => {
    expect(vmSrc).not.toContain('from "../../page"')
    // 守卫只拦模块图（import 行），不拦注释里的解释性文字
    expect(vmSrc).not.toMatch(/^import[^\n]*navigation-content/m)
    expect(vmSrc).not.toMatch(/^import[^\n]*NavigationContent/m)
    expect(vmSrc).toContain('VmLightContent')
    expect(vmSrc).toContain('getData')
    expect(vmSrc).toContain('loadDirectoryLinks')
    // 变体不渲染影院区/插件精选/今日中心：不取它们的数据
    expect(vmSrc).not.toContain('getFirstDramaPoster')
    expect(vmSrc).not.toContain('computeHomeTodayBadge')
    expect(vmSrc).not.toContain('hubGet')
  })

  it('轻量组件只渲染站卡网格 + 搜索 + 模式切换，不静态 import 首页重件', () => {
    expect(lightSrc).toContain('NavigationCategorySection')
    expect(lightSrc).toContain('data-card-mode={effectiveCardDisplayMode}')
    expect(lightSrc).toContain('id="main-content"')
    expect(lightSrc).toContain('<form action="/search"')
    expect(lightSrc).toContain('name="q"')
    expect(lightSrc).toContain('writeViewModeCookie')
    expect(lightSrc).toContain('InitialViewModeProvider')
    expect(lightSrc).toContain('useHomeDIY')
    for (const heavy of [
      'NavigationContent',
      'Sidebar',
      'NavigationToolbar',
      'HalfScreenDock',
      'HomeDIYTrigger',
      'HomeCapsuleRow',
      'HomeQuickDock',
      'DirectoryPillToolbar',
      'BentoStaticGrid',
      '@/components/footer',
      'Footer',
    ]) {
      expect(lightSrc, `轻量变体不应静态 import ${heavy}`).not.toContain(heavy)
    }
    // 速览只在点开时下载：动态加载，不进首屏初始 chunk
    expect(lightSrc).toContain('next/dynamic')
    expect(lightSrc).toContain('site-peek-dialog')
  })

  it('轻量组件的模式下拉覆盖全部展示模式', () => {
    expect(lightSrc).toContain('VIEW_MODE_IDS.map')
    expect(VIEW_MODE_IDS.length).toBeGreaterThanOrEqual(10)
  })

  it('首页与 vm 变体共享同一份服务端取数模块', () => {
    const decl: Record<string, string> = {
      getData: 'export const getData',
      loadDirectoryLinks: 'export async function loadDirectoryLinks',
      getHomeSeo: 'export const getHomeSeo',
      homeCardsPerGroup: 'export function homeCardsPerGroup',
      homeInitialSsrCategories: 'export function homeInitialSsrCategories',
    }
    for (const [name, snippet] of Object.entries(decl)) {
      expect(homeDataSrc).toContain(snippet)
      expect(pageSrc).toContain(name)
      expect(vmSrc).toContain(name)
    }
    expect(homeDataSrc).not.toMatch(/^import[^\n]*navigation-content/m)
    expect(homeDataSrc).not.toContain("'use client'")
  })

  it('首页仍渲染完整工作台（拆分没有把重件从首页挪走）', () => {
    expect(pageSrc).toContain('NavigationContent')
    expect(pageSrc).toContain('HomePluginSpotlight')
    expect(pageSrc).toContain('computeHomeTodayBadge')
    expect(pageSrc).toContain('getFirstDramaPoster')
  })
})
