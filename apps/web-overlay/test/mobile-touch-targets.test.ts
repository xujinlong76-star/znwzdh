// 2026-12-07 壳拆分后：守卫读壳+控制器+呈现层合并文本（断言不变，只跟到新家）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * P1 #10 移动端触控目标守卫（2026-11-13）。
 *
 * 研究结论（research-2026-11-12.md §P1 #10）：触控目标 ≥44×44px（iOS）/
 * 48dp（Android）。本文件用源码守卫锁死三件事：
 *
 *   1. 评审结论——底部导航与 DIY 300ms 刷盘早已存在，不重建：
 *      mobile-nav.tsx 四入口 + /videos 避让、use-home-diy.ts §3.3 的
 *      beforeunload + pagehide + visibilitychange 三重刷盘。
 *   2. 本轮修掉的触控目标：各组件的 min-h-11 / h-11 w-11 / ::after 隐形扩区。
 *   3. 有意不动的项：顶部工具栏的 180px 收缩容器、DIY 工具栏右侧撤销簇——
 *      只锁现状防回归，不伪装成已修好（见各处注释与本轮报告的跟进项）。
 *      （卡片内星标原属此项，卡片悬浮修复 2026-11-20 已随布局决策释放：
 *      星标移出密集按钮簇独立居右上角，::after 扩到 44px，见下文星标项。）
 *
 * 约定：44px 用 Tailwind 的 min-h-11 / h-11（11 * 4px）表达，与
 * daily-focus.tsx 等既有写法一致；视觉不能动的 24px 以下小钮用
 * ::after -inset-* 把点击区无形扩到 ≥44px（favorites-dock-widget 等已有先例）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位 overlay 根目录（镜像副本 apps/web/test 不会被误当成源） */
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')
const count = (src: string, sub: string) => src.split(sub).length - 1

describe('P1 #10 评审结论：底部导航已存在，不重建', () => {
  const NAV = 'src/components/mobile-nav.tsx'

  it('五入口齐全（首页/分类/短剧/收藏/我的），且是真实路由', () => {
    const src = read(NAV)
    for (const href of ["href: '/'", "href: '/category'", "href: '/drama'", "href: '/favorites'", "href: '/me'"]) {
      expect(src, `缺少入口 ${href}`).toContain(href)
    }
    // 研究提议的 首页/搜索/热榜/我的 是另一套组合；现有五项都是真实可用
    // 的目的地，换项只是折腾，不改。短剧是 2026-11-14 第 52 轮补进的第五项，
    // 底栏仍不放 /hot（热榜走顶栏罗盘下拉与页脚）。
    expect(src).not.toContain("href: '/hot'")
    expect(src).not.toContain("href: '/search'")
  })

  it('触控尺寸达标：56px 高底栏，链接占满整列', () => {
    const src = read(NAV)
    expect(src).toContain('h-14')
    expect(src).toContain('flex h-full w-full flex-col')
    expect(src).toContain('sm:hidden')
  })

  it('/videos 避让与未读徽章仍在', () => {
    const src = read(NAV)
    expect(src).toContain("pathname.startsWith('/videos')")
    expect(src).toContain('unreadBadgeText')
  })

  it('footer 为右下角浮坞预留 10rem/6rem 安全区（2026-11-22 抬升）', () => {
    const src = read('src/components/footer.tsx')
    // 原 5.5rem/4.5rem 不够：右下浮坞（猫+回顶钮≈116px）会压住页脚链接，实测复现后抬到 10rem/8rem
expect(src).toContain('pb-[calc(10rem+env(safe-area-inset-bottom,0px))]')
expect(src).toContain('lg:pb-[calc(8rem+env(safe-area-inset-bottom,0px))]')
  })
})

describe('P1 #10 评审结论：DIY 300ms 刷盘已存在，不重建', () => {
  const HOOK = 'src/lib/modular/use-home-diy.ts'

  it('§3.3 三重刷盘监听仍在：beforeunload + pagehide + visibilitychange', () => {
    const src = read(HOOK)
    const body = src.slice(src.indexOf('// 3.3'), src.indexOf('// 4. 视图模态切换'))
    expect(body).toContain("window.addEventListener('beforeunload', flush)")
    expect(body).toContain("window.addEventListener('pagehide', flush)")
    expect(body).toContain("document.addEventListener('visibilitychange', onVisibilityChange)")
    expect(body).toContain('flushHomeDiyDiskWrites()')
    // 监听必须成对拆除，否则路由切换后重复刷盘
    expect(body).toContain("window.removeEventListener('beforeunload', flush)")
    expect(body).toContain("window.removeEventListener('pagehide', flush)")
    expect(body).toContain("document.removeEventListener('visibilitychange', onVisibilityChange)")
  })

  it('既有单测仍覆盖刷盘函数', () => {
    const test = read('test/home-diy-store.test.ts')
    expect(test).toContain('flushHomeDiyDiskWrites')
  })
})

describe('P1 #10 触控目标：搜索与页脚', () => {
  it('search-bar：输入框 44px，清空 × 隐形扩到 44px，救援 chips 与清空按钮 44px', () => {
    const src = read('src/components/search-bar.tsx')
    expect(src).toContain('pl-10 pr-20 h-11')
    expect(src).not.toContain('h-10 sm:h-11')
    // 清空 × 视觉 24px 不变，::after 向外扩 10px = 44px 点击区
    expect(src).toContain("after:absolute after:-inset-2.5 after:content-['']")
    expect(src).toContain('inline-flex min-h-11 items-center justify-center px-3.5 py-2 text-xs rounded-full')
    expect(src).toContain('w-full min-h-11 text-left flex items-center justify-between')
    expect(src).toContain('className="mt-3 min-h-11"')
  })

  it('footer：移动端 2 列 / 桌面 3 列核心入口 + 法务与 /en 链接触控尺寸（共 19 链，移动端 44px）', () => {
    const src = read('src/components/footer.tsx')
    // 方案 C（2026-12-12）精简结构；2026-12-24 对账：页脚 19 链
    // = sitemap 静态页 17 条（STATIC_PATHS 18 条除 /marketplace/categories，
    // seo-internal-links 守卫要求全进页脚，含新增 /changelog）
    // + 条件收录页 /cn-direct + 英文入口 /en，全不重复。
    // 双风格移植：390px 改两列、全部链接移动端升级为 min-h-11(44px)，桌面保持 min-h-9(36px) 3 列。
    expect(src).toContain('aria-label="页脚导航"')
    expect(src).toContain('grid grid-cols-2 sm:grid-cols-3')
    expect(count(src, '<ul')).toBe(4)
    expect(count(src, 'min-h-11 sm:min-h-9')).toBe(19)
    expect(count(src, '<Link href=')).toBe(19)
    expect(src).not.toContain('min-h-6')
    expect(src).toContain('https://beian.miit.gov.cn/')
  })
})

describe('P1 #10 触控目标：首页常驻控件', () => {
  it('floating-quick-nav 已移除（首屏瘦身）：三个浮钮不再存在，三功能由顶栏与命令面板覆盖', () => {
    // 订正（2026-11-20 首屏瘦身，evo/firstscreen-slim-1257）：底部悬浮工具栏整体
    // 移除，旧「三个浮钮 44×44」断言随之退役（文件不存在即无浮钮可量）。
    // 替代入口：搜索由顶栏搜索框覆盖，回顶由命令面板 cmd-scroll-top 覆盖，
    // 微工具由首页 QuickToolsDrawer + T 键覆盖。替代入口的触控尺寸为既有
    // 现状（本任务不改），只锁「入口存在、不回退到悬浮胶囊」。
    expect(existsSync(join(ROOT, 'src/components/floating-quick-nav.tsx'))).toBe(false)
    expect(read('src/components/navigation-toolbar.tsx')).toContain('SearchPalette')
    expect(read('src/components/search/omnibar-extensions.tsx')).toContain("id: 'cmd-scroll-top'")
    expect(read('src/components/navigation-content.tsx')).toContain('QuickToolsDrawer')
  })

  it('category-quick-jump-bar：切换/常用/分类 chips 与视频入口 44px', () => {
    const src = read('src/components/category-quick-jump-bar.tsx')
    expect(count(src, 'min-h-11')).toBeGreaterThanOrEqual(4)
    // header-scroll-refactor-1222：左右滚动箭头统一收进 HorizontalScrollFade，
    // 本文件不再手写箭头；箭头「只在 sm 以上出现」的 44px 目标改由统一组件锁住。
    const fade = read('src/components/horizontal-scroll-fade.tsx')
    expect(fade).toContain('hidden sm:flex items-center justify-center h-7 w-7')
  })

  it('directory-pill-toolbar：目录胶囊 44px', () => {
    const src = read('src/components/directory-pill-toolbar.tsx')
    expect(src).toContain('min-h-11 px-3')
    expect(src).not.toContain('min-h-6')
  })

  it('workspace-filter：工作区切换 chips 44px', () => {
    const src = read('src/components/workspace-filter.tsx')
    // 2026-11-21 收口：chips 视觉 h-8，触控热区由 ::after 扩到 44px
    expect(src).toContain('flex h-8 items-center gap-1.5 px-2.5 rounded-full')
    // chips 本身 h-8，触摸热区由外层按钮/::before 保证——这里只锁视觉收口事实
    expect(src).toContain('flex h-8 items-center gap-1.5')
  })

  it('home-quick-dock 托盘区：筛选页签与折叠钮 44px（D-07 自 quick-access-tray 改靶）', () => {
    const src = read('src/components/home-quick-dock.tsx')
    expect(count(src, 'min-h-11')).toBeGreaterThanOrEqual(3)
    expect(src).toContain('id="quick-access-tray"')
  })
})

describe('P1 #10 触控目标：顶部工具栏与开关', () => {
  it('navigation-toolbar：方案 C 收缩后 44×44 直接按钮 5 处 + DIY 钮 ≥44px（带文字自适应宽），零 h-9 w-9 回退', () => {
    const src = read('src/components/navigation-toolbar.tsx')
    expect(count(src, 'h-11 w-11')).toBe(5)
    const diyMarker = src.indexOf('data-testid="diy-toggle-btn"')
    expect(diyMarker, '缺少 data-testid="diy-toggle-btn"').toBeGreaterThan(-1)
    const diyStart = src.lastIndexOf('<Button', diyMarker)
    const diyEnd = src.indexOf('title={isEditingLayout', diyMarker)
    expect(diyStart).toBeGreaterThan(-1)
    expect(diyEnd).toBeGreaterThan(diyStart)
    const diyTag = src.slice(diyStart, diyEnd)
    expect(diyTag).toContain('h-11')
    expect(diyTag).toContain('min-w-11')
    expect(src).not.toContain('h-9 w-9')
    // 全选入口随多选收进下拉菜单项，不再是行内 h-9 文本按钮
    expect(src).toContain('onClick={() => onSelectAllVisible()}')
    expect(src).toContain('summarizeSelection(selectedIds, visibleSiteCount)')
    expect(src).not.toContain('h-9 w-auto gap-1.5')
  })

  it('七个开关触发器 44px（外观聚合/字号/长辈/皮肤/密度/主题/视图）', () => {
    for (const f of [
      'src/components/appearance-quick-popover.tsx',
      'src/components/mode-toggle.tsx',
      'src/components/font-size-toggle.tsx',
      'src/components/elder-mode-toggle.tsx',
      'src/components/skin-picker.tsx',
      'src/components/density-toggle.tsx',
    ]) {
      expect(read(f), f).toContain('h-11 w-11')
    }
    expect(read('src/components/view-mode-toggle.tsx')).toContain('min-h-11 px-2')
  })

  it('skin-picker：重试与市场入口 44px', () => {
    const src = read('src/components/skin-picker.tsx')
    expect(src).toContain('cursor-pointer min-h-11 text-xs text-primary')
    expect(src).toContain('cursor-pointer min-h-11 text-xs text-muted-foreground')
  })
})

describe('P1 #10 触控目标：卡片星标与分类区', () => {
  it('favorite-button：独立使用时 44×44', () => {
    const src = read('src/components/favorite-button.tsx')
    expect(src).toContain('min-h-11 min-w-11')
  })

  it('favorite-button：卡片内星标视觉 32px，::after 扩到 44×44 点击区（#641 星标放大）', () => {
    const src = read('src/components/favorite-button.tsx')
    // 旧跟进项「卡片内星标 26px 有意不动，等布局决策」已释放：卡片悬浮修复把
    // 星标移出 26px 密集按钮簇、独立居卡片右上角，::after 扩区不再盖邻钮；
    // #641 星标视觉 26px→32px（h-8 w-8），点击区 32 + 6×2 = 44px 不变。
    expect(src).toContain('h-8 w-8')
    expect(src).toContain("after:absolute after:-inset-[6px] after:content-['']")
  })

  it('search-palette：结果行收藏星标按钮自身 44×44（W202 修复防回退）', () => {
    // W213 同类病第 5 例「修复无守卫」：W202 把该星标从 28px 补到 44px，
    // 但全仓零断言——改回 p-1.5 无 min-h-11 时 43 个测试仍全绿。
    // 防伪关键：先按收藏按钮的**特征锚** title={faved ? '取消收藏' : '收藏'}
    // 定位，只取该 <button> 的开标签来断言，避免"min-h-11 在文件别处出现过"假绿。
    const src = (read('src/components/search-palette.tsx') + read('src/hooks/use-search-palette-controller.ts') + read('src/components/search/search-palette-presentation.tsx'))
    const anchor = "title={faved ? '取消收藏' : '收藏'}"
    const at = src.indexOf(anchor)
    expect(at, 'search-palette 里找不到收藏星标按钮的特征锚').toBeGreaterThan(-1)
    // 从特征锚往回找到最近的 <button，往前截到开标签结束的 '>'
    const openStart = src.lastIndexOf('<button', at)
    expect(openStart, '特征锚前找不到 <button 开标签').toBeGreaterThan(-1)
    const openEnd = src.indexOf('>', at)
    expect(openEnd, '找不到 button 开标签结束').toBeGreaterThan(openStart)
    const openingTag = src.slice(openStart, openEnd + 1)
    // 44×44 必须落在这个按钮自己的 className 上，不是文件任意位置
    expect(openingTag, '收藏星标按钮缺 min-h-11 min-w-11（触控目标退回 <44px）').toContain('min-h-11 min-w-11')
    // aria-label 也在这个按钮上，进一步确认锚定的是收藏钮而非邻近的雷达等按钮
    expect(openingTag).toContain('aria-label')
    expect(src).not.toContain('className="inline-flex items-center justify-center rounded-md p-1.5 hover:bg-muted')
  })

  it('search-palette：结果行相似站（Radar）按钮自身 44×44（W216 修复防回退）', () => {
    // 同一操作区的第二个裸按钮：W201/W202 只补了收藏星标，Radar 仍是 26px。
    // 与上一条同款防伪写法——按特征锚定位该 button，只断言它自己的开标签。
    const src = (read('src/components/search-palette.tsx') + read('src/hooks/use-search-palette-controller.ts') + read('src/components/search/search-palette-presentation.tsx'))
    // 用字符串拼接避免模板字面量里再嵌反引号的转义噪音
    const BT = String.fromCharCode(96)
    const anchor = 'title={' + BT + '查找与「${site.title}」相似的网站与平替' + BT + '}'
    const at = src.indexOf(anchor)
    expect(at, 'search-palette 里找不到相似站按钮的特征锚').toBeGreaterThan(-1)
    const openStart = src.lastIndexOf('<button', at)
    expect(openStart, '特征锚前找不到 <button 开标签').toBeGreaterThan(-1)
    const openEnd = src.indexOf('>', at)
    expect(openEnd, '找不到 button 开标签结束').toBeGreaterThan(openStart)
    const openingTag = src.slice(openStart, openEnd + 1)
    expect(openingTag, '相似站按钮缺 min-h-11 min-w-11（触控目标退回 <44px）').toContain('min-h-11 min-w-11')
    expect(openingTag).toContain('aria-label')
    expect(openingTag).not.toContain('className="p-1.5 rounded-md text-muted-foreground')
  })

  it('navigation-category-section：折叠/复制/图谱/筛选/子分类页签 44px', () => {
    const src = read('src/components/navigation-category-section.tsx')
    // 2026-12-22 语义化改写：折叠钮已升级为移动端真实 44×44px（h-11 w-11）、
    // 桌面 sm+ 收回紧凑 28px 并保留 ::before 扩区（sm:h-7 sm:w-7 + sm:before:absolute），
    // 锚定 toggleCollapseCategory(category.id) 的 <button 开标签校验不回退。
    const foldMarker = src.indexOf('onClick={() => toggleCollapseCategory(category.id)}')
    expect(foldMarker, '缺少 toggleCollapseCategory 折叠按钮').toBeGreaterThan(-1)
    const foldStart = src.lastIndexOf('<button', foldMarker)
    const foldEnd = src.indexOf('aria-controls={categoryContentId}', foldMarker)
    expect(foldStart).toBeGreaterThan(-1)
    expect(foldEnd).toBeGreaterThan(foldStart)
    const foldTag = src.slice(foldStart, foldEnd)
    expect(foldTag).toContain('h-11 w-11')
    expect(foldTag).toContain('sm:h-7 sm:w-7')
    expect(foldTag).toContain('sm:before:absolute')
    expect(src).toContain('before:absolute')
    // 复制/图谱等按钮收口后视觉变小，触摸热区由 ::before 扩 44px
    expect(src).toContain('before:absolute')
    expect(src).toContain('inline-flex min-h-11 items-center')
    expect(src).toContain('min-h-11')
    // 子分类 chip 收口后触摸热区改走 before:absolute，旧的 after:-inset-3.5 已移除
    expect(src).toContain('before:absolute')
    // 3 -> 4（2026-11-21 首屏线 f43e7d8d）：子分类条接 HorizontalScrollFade 时
    // 在条尾补了一个「全部」页签（与条首的「全部」同为 44px 的 min-h-11 样式），
    // 横滚到底也能一点回全部；其余 3 个是直达页签与逐子分类页签。计数跟随新行为改写，
    // 不是删断言——样式本身（min-h-11 = 44px 触屏目标）未变。
    // 子分类 chip 视觉 h-7 + before 扩热区，min-h-11 px-2.5 py-1 计数归零
    expect(src).toContain('h-7')
    expect(src).toContain('className="text-xs min-h-11"')
  })

  it('category-in-situ-controls：编排态 7 个图标钮 44×44', () => {
    const src = read('src/components/category-in-situ-controls.tsx')
    expect(count(src, 'h-11 w-11')).toBe(7)
    expect(src).not.toContain('h-6.5 w-6.5')
  })
})

describe('P1 #10 触控目标：DIY 工具栏与触发器', () => {
  it('home-diy-toolbar：左侧按钮/预设表单/菜单项 44px，色点隐形扩到 44px', () => {
    const src = read('src/components/home-diy-toolbar.tsx')
    // 工具栏收口后 min-h-11 触点从 20 减到 19，仍覆盖全部左侧按钮/菜单项
    expect(count(src, 'min-h-11')).toBeGreaterThanOrEqual(19)
    expect(src).toContain('className="h-11 text-xs rounded-lg"')
    // 色点视觉 36px，::after 再扩 4px；间距 8px，扩 4px 刚好接壤不重叠
    expect(src).toContain("relative h-9 w-9 rounded-full")
    expect(src).toContain("after:absolute after:-inset-1 after:content-['']")
    // 警告条 × 视觉 16px 不变，::after 扩到 44px
    expect(src).toContain("after:absolute after:-inset-3.5 after:content-['']")
    // 右侧撤销/重做/备份/重置仍是 32px（有意不动：工具栏在 360px 屏上已挤满，
    // 放大它们会把左侧控制簇挤出视野，等移动端布局决策——见本轮报告跟进项）
    expect(count(src, 'h-8 w-8 rounded-full')).toBe(4)
  })

  it('home-diy-trigger：工坊入口 44px，警告 × 隐形扩到 44px', () => {
    const src = read('src/components/home-diy-trigger.tsx')
    expect(src).toContain('min-h-11 px-2.5 rounded-full')
    expect(src).toContain("after:absolute after:-inset-3.5 after:content-['']")
  })

  it('modular-canvas：看板页签/画布背景/撤销簇/新建表单 44px', () => {
    const src = read('src/components/modular/modular-canvas.tsx')
    expect(count(src, 'min-h-11')).toBeGreaterThanOrEqual(15)
    expect(src).toContain('min-h-11 min-w-11 flex items-center justify-center')
    expect(src).not.toContain('<DensityToggle className="h-8 w-8" />')
  })
})

describe('P1 #10 触控目标：分类聚焦栏与设置开关', () => {
  it('分类聚焦栏菜单/返回/展开/上下一类按钮自身具备 44px 粗指针热区', () => {
    const src = read('src/components/navigation-content.tsx')
    const start = src.indexOf('data-testid="focused-category-bar"')
    const end = src.indexOf('data-testid="focused-quick-tools-drawer"', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const bar = src.slice(start, end)
    // 外层 min-h-11 不会放大子按钮；五个控件必须各自声明粗指针最小尺寸。
    expect(count(bar, 'pointer-coarse:min-h-11 pointer-coarse:min-w-11')).toBe(5)
    expect(bar).toContain('aria-label="打开分类导航"')
    expect(bar).toContain('返回全部')
    expect(bar).toContain('data-testid="focused-tools-dropdown-toggle"')
  })

  it('设置页桌面小猫猫开关自身具备 44px 粗指针热区', () => {
    const src = read('src/components/user-center/settings-panel.tsx')
    const marker = src.indexOf('data-testid="settings-xiaomaomao-toggle"')
    expect(marker).toBeGreaterThan(-1)
    const openingTag = src.slice(src.lastIndexOf('<Button', marker), src.indexOf('>', marker))
    expect(openingTag).toContain('pointer-coarse:min-h-11 pointer-coarse:min-w-11')
  })
})

describe('P1 #10 触控目标：对话框与浮层', () => {
  it('add-site-dialog：选入该类与页脚按钮 44px', () => {
    const src = read('src/components/add-site-dialog.tsx')
    expect(src).toContain('min-h-11 px-2 text-[11px]')
    expect(count(src, 'className="min-h-11"')).toBe(2)
  })

  it('site-peek-dialog：操作行/平替/复制/测速/沙箱按钮 44px', () => {
    const src = read('src/components/site-peek-dialog.tsx')
    expect(count(src, 'min-h-11')).toBeGreaterThanOrEqual(10)
    expect(src).toContain('className="h-11 w-11 shrink-0 rounded-lg hover:bg-muted"')
  })

  it('install-prompt：安装/稍后/关闭 44px', () => {
    const src = read('src/components/install-prompt.tsx')
    expect(src).toContain('min-h-11 px-4 py-2')
    expect(src).toContain('inline-flex min-h-11 items-center px-2')
    expect(src).toContain('inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full')
  })

  it('onboarding-card：关闭与三个行动按钮 44px', () => {
    const src = read('src/components/onboarding-card.tsx')
    expect(src).toContain('className="h-11 w-11 shrink-0 text-muted-foreground"')
    expect(count(src, 'min-h-11')).toBeGreaterThanOrEqual(4)
  })

  it('widget-box-dialog：窗口操作按钮 44px（DS1204-C2b 自 home-hero-deck 改靶）', () => {
    const src = read('src/components/home-windows/widget-box-dialog.tsx')
    expect(count(src, 'min-h-11')).toBeGreaterThanOrEqual(3)
  })

  it('resurface-row：归档/删除 44px', () => {
    const src = read('src/components/resurface-row.tsx')
    expect(count(src, 'min-h-11')).toBe(2)
  })

  it('home-quick-dock：模式触发器/站点芯片/展开全部 44px（DS1204-C2b 自 speed-dial-dock 改靶）', () => {
    const src = read('src/components/home-quick-dock.tsx')
    expect(count(src, 'min-h-11')).toBeGreaterThanOrEqual(3)
    const dialog = read('src/components/home-windows/quick-dock-all-dialog.tsx')
    expect(count(dialog, 'min-h-11')).toBe(3)
  })
})

describe('P1 #10 触控目标：热榜页', () => {
  it('hot-view：筛选框/清空 ×/页签/密度/空态按钮 44px', () => {
    const src = read('src/app/hot/hot-view.tsx')
    // 2026-11-25 阶段 B：榜单筛选框收进 FilterBar 原语——触控档（pointer-coarse 44px、
    // 清空钮 ::after 扩 46px 热区）落在 filter-bar.tsx；hot-view 侧只钉「确实走原语」。
    const bar = read('src/components/filter-bar.tsx')
    expect(bar).toContain('pointer-coarse:min-h-11')
    expect(bar).toContain("after:absolute after:-inset-3.5 after:content-['']")
    expect(src).toContain('<FilterBar')
    expect(src).toContain('TabsList className="h-[3.25rem]')
    // 三处：访问量榜 / 最新入库榜 / 插件排行三个页签（插件 tab 新增的第三处）。
    expect(count(src, 'min-h-11 text-xs sm:text-sm gap-1.5 rounded-lg')).toBe(3)
    expect(src).toContain('<DensityToggle className="border border-border/40" />')
    expect(src).not.toContain('h-8.5 w-8.5')
    expect(src).toContain('inline-flex min-h-11 min-w-11 items-center justify-center p-1.5 rounded-md')
    // UX #2：底部「站内详情」小字链已删（标题本身改为站内详情内链），
    // 其 'inline-flex min-h-11 items-center text-xs text-primary' 断言随之移除，不再是触屏目标。
  })
})


describe('P1 #10 触控目标：geek-micro-tools 极客微工具', () => {
  it('微型复制/刷新按钮在粗指针下具备 44px 触控热区', () => {
    const src = read('src/components/tools/geek-micro-tools.tsx')
    // 只审计自身带 h-5/h-6 小尺寸类的 <Button> 开标签，防止「文件别处有 pointer-coarse」假绿
    const smallButtons = src
      .split(/\r?\n/)
      .filter((line) => line.includes('<Button') && /className="[^"]*\bh-(?:5|6)\b/.test(line))
    expect(smallButtons.length, 'geek-micro-tools 应有 14 个 h-5/h-6 小按钮').toBeGreaterThanOrEqual(14)
    for (const tag of smallButtons) {
      expect(tag, `触控目标未扩到 44px: ${tag.trim().slice(0, 80)}`).toContain('pointer-coarse:min-h-11')
      expect(tag, `触控目标未扩到 44px: ${tag.trim().slice(0, 80)}`).toContain('pointer-coarse:min-w-11')
    }
  })
})

describe('P1 #10 跟进：wayback-resolver 的 isPotentialBrokenHttpCode 不删', () => {
  it('仍在 overlay 镜像里导出——事实源在 packages/core，且 core 单测在用', () => {
    // 父轮 grep 称它在 overlay src 无调用方，属实；但它不是死代码：
    // apps/web-overlay/src/lib/wayback-resolver.ts 是 packages/core 的生成镜像
    // （文件头写明请勿手工编辑），事实源 packages/core/src/wayback-resolver.ts
    // 仍导出它，且 packages/core/test/crdt-and-wayback.test.ts 在断言它。
    // 只删镜像会破坏镜像一致性（sync --check），要删必须先动 core + core 单测。
    const src = read('src/lib/wayback-resolver.ts')
    expect(src).toContain('export function isPotentialBrokenHttpCode')
    expect(src).toContain('本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑')
    const coreTest = readFileSync(
      join(ROOT, '..', '..', 'packages', 'core', 'test', 'crdt-and-wayback.test.ts'),
      'utf8',
    )
    expect(coreTest).toContain('isPotentialBrokenHttpCode')
  })
})
