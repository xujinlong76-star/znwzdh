// 2026-12-07 壳拆分后：守卫读壳+控制器+呈现层合并文本（断言不变，只跟到新家）。
/**
 * 顶栏布局守卫（header-scroll-refactor-1222）：
 * 1024px–1366px 档搜索框 / AI 找站 / Ctrl+K 徽章 /「今日 N 项」文字重叠的回归守卫。
 *
 * 根因（2026-11-20 Playwright 实测）：SearchPalette 根节点
 * `lg:min-w-[420px]` 在 1024px 档把搜索框顶出只有 136px 宽的父容器，
 * 溢出的搜索框盖住「AI 找站」按钮与「今日」按钮，框内 absolute 的
 * Ctrl+K 徽章又与「今日」按钮叠在一起。修复后三档视口边界框重叠为 0
 *（measure-header.cjs after 档），本文件把布局类名锁死，防回退。
 *
 * 订正（2026-11-20 复核阻塞项 ②）：1280px 档输入框仅 18px，kbd 徽章与
 *「今日」文字标签的显示断点由 xl 延后到 min-[1536px]（<1536px 隐藏），本文件两处
 * 断言随新行为改写。（2xl 变体在 Tailwind 4.1.12+ 恒不生成，见 tw-variant-guard。）
 *
 * 按 ask-page.test.ts 同款做法用源码守卫（node 环境无 jsdom/RTL）；
 * 真实重叠检测由 Playwright 在 dev 服务器上做，不在这里重复测。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

function windowAround(src: string, needle: string, before = 800, after = 400): string {
  const i = src.indexOf(needle)
  expect(i, `源码中找不到锚点：${needle}`).toBeGreaterThanOrEqual(0)
  return src.slice(Math.max(0, i - before), i + after)
}

describe('navigation-toolbar：顶栏 Flex 布局', () => {
  const src = read('src/components/navigation-toolbar.tsx')

  it('搜索容器 flex-1 min-w-[260px] max-w-[880px]（可缩、不顶出）', () => {
    // 2026-11-21：max-w 560 → 880。1440px 下搜索框右侧原约 300px 死区
    //（搜索框到 560 就截断、右侧按钮从 1151 才开始），顶栏像断开的两半。
    // 同行设计 P0-6（2026-12-02）：<640 搜索收为 40×40 图标钮（点开展开整行搜索），
    // 搜索容器移动端 shrink-0、sm 起恢复 flex-1 min-w-[260px]；「可缩 + 有上限」的
    // 承重语义在 sm 起不变，移动端由图标钮形态保证不顶出（390 实测 scrollWidth=390）。
    expect(src).toMatch(/sm:flex-1\s+sm:min-w-\[260px\]\s+sm:max-w-\[880px\]/);
    expect(src).toContain('aria-label="打开搜索"');
    expect(src).toContain('h-10 w-10');
    // 语义断言（承重，不得删）：可缩 + 有上限，这两条才证明「不顶出」。
    expect(src).toContain('flex-1');
    expect(src).toContain('max-w-[880px]');
    expect(src).not.toContain('max-w-md sm:max-w-xl')
  })

  it('顶栏行 <640 工具行独占一行、640–1024 允许换行、工具组按宽度预算收紧 gap（2026-12-04 修订 P0-6）', () => {
    // 历史：md:flex-nowrap 在 768px 档会把「搜索 260px + 按钮簇 388px」硬塞进
    // 768-48px 的可用宽里，整行顶出文档（实测 scrollWidth 940 > 768），故 <1024 曾允许换行。
    // 同行设计 P0-6（2026-12-02）改单行预算：<640 顶栏恒 h-14 flex-nowrap，
    // 搜索为图标钮（展开时工具钮让位）。但 P0-6 的宽度账按「工具钮 5×44」算，
    // 实际工具簇是 7 钮（M-02 热榜为第 7 钮）：7×44+6×2=320 与品牌/搜索/展示钮
    // 同行必然顶出 366px 内容宽，P0-6 靠簇内横滑兜底——2026-12-04 CI 实测
    // 390px 下字号/外观/DIY 三钮右缘 412/458/504 全部出视口，responsive-matrix
    // 与 toolbar-360-overflow 两道真机守卫判红（横滑可达 ≠ 首屏可见，关键钮被顶出
    // 视口就是裁切）。修订：<640 顶栏 flex-wrap、工具行 max-sm:w-full 独占第二行，
    // 行宽 320 ≤ 336（360 档内容宽）全可见，44px 触控目标不变；搜索展开时工具行
    // 让位（max-sm:hidden）单行搜索不变。640–1024 仍 flex-wrap 兜底，≥1024 nowrap。
    expect(src).toContain('min-h-14 flex-wrap');
    expect(src).toContain('max-sm:w-full');
    expect(src).toContain('sm:flex-wrap');
    expect(src).toContain('sm:gap-y-1');
    // 承重断言原样保留：只有 >=1024 才 nowrap（640–1024 允许换行）。
    expect(src).toContain('lg:flex-nowrap')
    // 360/390 宽度预算：gap 由 gap-1.5 收紧到 gap-0.5，sm 起恢复
    expect(src).toContain('gap-0.5 sm:gap-1.5')
  })

  it('右侧工具组 shrink-0 且带 data-testid 供 e2e 稳定测量', () => {
    expect(src).toContain('data-testid="nav-toolbar-actions"')
    // 2026-12-04 修订：P0-6 的簇内横滑（overflow-x-auto + 边缘渐隐）把字号/外观/DIY
    // 顶出 390 视口，真机守卫判红。现移动端工具行独占一行（max-sm:w-full），
    // 7 钮 320px ≤ 336px（360 档）全在视口内，无滚动即无渐隐需求——渐隐层与
    // scroll 监听一并移除，断言随新结构改写：不许再出现横滑兜底，菜单钮仍
    // order-first 恒在行首。sm 起 shrink-0 + flex-wrap 的承重语义不变。
    expect(src).toContain('sm:shrink-0')
    expect(src).toContain('sm:flex-wrap')
    expect(src).toContain('max-sm:w-full')
    expect(src).toContain('max-sm:order-first')
    expect(src).not.toContain('max-sm:overflow-x-auto')
    expect(src).not.toContain('toolbar-cluster-fade')
    // 旧实现曾用 basis-full + overflow-hidden 裁剪，会静默吃掉按钮
    expect(src).not.toContain('basis-full max-w-none md:basis-auto overflow-hidden')
  })

  it('聚焦事件展开移动搜索行（390 ⌘K 不静默失灵，2026-12-05）', () => {
    // 根因：navhub:focus-search 只让 LazySearchPalette/SearchPalette 挂载并聚焦，
    // 但 <640 时搜索容器是 hidden sm:block，mobileSearchOpen 不展开则输入框
    // 挂在 display:none 祖先里——不可见且 focus() 无效，⌘K 与「/」在窄视口
    // 静默失灵（电脑整片量测 search mobile-narrow 6 条两轮同败，探针实证
    // input count=1 visible=false focused=false）。修复：工具栏监听同一事件
    // 并展开移动搜索行；桌面端该状态只影响 max-sm 类名，无副作用。
    // 文件内有两处同名监听（LazySearchPalette 挂载面板 + 工具栏展开行），
    // 锚定最后一处（工具栏）才锁得住展开行为。
    const i = src.lastIndexOf("addEventListener('navhub:focus-search'")
    expect(i, '工具栏缺少 focus-search 监听').toBeGreaterThanOrEqual(0)
    const win = src.slice(Math.max(0, i - 600), i + 600)
    expect(win).toContain('setMobileSearchOpen(true)')
    expect(src).toContain("removeEventListener('navhub:focus-search'")
  })

  it('「今日中心」行内小窗入口（U-155 设计；取代 2026-11-21 菜单项形态）', () => {
    // 判定记录（2026-11-24）：与 u155-diy-entry-guard「360px 行内应有
    // aria-label="打开今日中心小窗"」直接冲突——u155 是更新的设计
    // （C-W7-5/U-382 宽度账 + e2e toolbar-360-overflow 共同锁定），旧断言按
    // 现行设计对齐。核心意图不变：入口存在、受 onOpenTodayCenter 守卫。
    // 2026-12-11：今日徽标（todayBadge）的数据源是考试节点，考试专区删除后
    // 徽标与紧急红点一并移除，入口改静态「今日效率」标签 + 已钉微件绿点；
    // 断言按新行为改写（不得再引用 todayBadge）。
    expect(src).toContain('aria-label="打开今日中心小窗"')
    expect(src).toContain('onOpenTodayCenter')
    expect(src).toContain('今日效率')
    expect(src).toContain('pinnedWidgetCount > 0')
    expect(src).not.toContain('todayBadge')
  })

  it('热榜直达入口在顶栏常驻可见（M-02：不只在探索下拉与页脚）', () => {
    // M-02 根因：首页 2 个 /hot 链接其一 0×0、其一在约 57k px 页底，
    // 首屏无“热榜”字样；手机底部 tab 按 mobile-touch-targets 锁死不放热榜。
    // 修复：顶栏探索下拉旁加直达按钮，图标 + 可见“热榜”文字（非仅 title/aria-label）。
    // href="/hot" 本就存在于探索下拉里，须锚定到新按钮周围才算锁死。
    const btn = windowAround(src, 'aria-label="热榜"', 200, 400)
    expect(btn).toContain('href="/hot"')
    expect(btn).toContain('热榜')
    expect(src).toContain('aria-label="热榜"')
    // 宽度账（360px 档）：行内 7×44 + 6×2 = 320px ≤ 336px，仍在预算内
    expect(src).toContain('7×44 + 6×2 = 320px')
  })
})

describe('search-palette：搜索框 Flex 内布局', () => {
  const src = (read('src/components/search-palette.tsx') + read('src/hooks/use-search-palette-controller.ts') + read('src/components/search/search-palette-presentation.tsx'))

  it('根节点去掉 sm:min-w-[380px] / lg:min-w-[420px]（不再顶出父容器）', () => {
    expect(src).toContain('relative w-full max-w-2xl min-w-0 mx-auto')
    expect(src).not.toContain('sm:min-w-[380px]')
    expect(src).not.toContain('lg:min-w-[420px]')
  })

  it('输入框为 flex-1 min-w-0（外层做边框样式，input 本身无边框）', () => {
    expect(src).toContain('className="h-9.5 min-w-0 flex-1 border-0 bg-transparent px-0 py-1 shadow-none focus-visible:ring-0')
  })

  it('右侧操作区不再用裸 absolute 定位（无 absolute right-2 簇、无固定右 padding）', () => {
    expect(src).not.toContain('absolute right-2 top-1/2 flex items-center gap-1.5')
    expect(src).not.toContain('pr-26 sm:pr-44 md:pr-48')
    expect(src).toContain('<div className="flex shrink-0 items-center gap-1.5">')
  })

  it('外层容器承接焦点环（focus-within:ring-2），输入框聚焦仍有可见焦点态', () => {
    expect(src).toContain('focus-within:ring-2')
    expect(src).toContain('focus-within:border-primary/50')
  })

  // 订正（2026-11-20 复核阻塞项 ②）：1280px 档徽章 91px 会把输入框压到只剩
  // 18px，xl 改 min-[1536px]，<1536px 隐藏；触屏降噪（pointer-coarse:hidden）本身不丢。
  it('Ctrl+K 徽章 <1536px 隐藏（min-[1536px]:flex），窄档不再顶出输入框', () => {
    const kbd = windowAround(src, '呼出超级搜索（点击打开）', 1200, 200)
    expect(kbd).toContain('min-[1536px]:flex min-[1536px]:pointer-coarse:hidden')
    expect(kbd).not.toContain('sm:flex sm:pointer-coarse:hidden')
  })
})

describe('横向胶囊条：统一走 HorizontalScrollFade', () => {
  it('极速置顶栏、二级分类栏、分类筛选行都接入统一组件', () => {
    for (const f of [
      'src/components/home-quick-dock.tsx',
      'src/components/category-quick-jump-bar.tsx',
      // DS1204-C2b：home-micro-strip 已删除，继承者 home-capsule-row 是下拉式
      // 胶囊行（无横向滚动条），不再适用 HorizontalScrollFade 口径。
      'src/components/category-site-filter-bar.tsx',
    ]) {
      const s = read(f)
      expect(s, f).toContain("from '@/components/horizontal-scroll-fade'")
      expect(s, f).toContain('<HorizontalScrollFade')
      expect(s, f).toContain('</HorizontalScrollFade>')
    }
  })

  it('二级分类栏不再手写边界状态、箭头与渐变 div（统一组件负责）', () => {
    const s = read('src/components/category-quick-jump-bar.tsx')
    expect(s).not.toContain('canScrollLeft')
    expect(s).not.toContain('canScrollRight')
    expect(s).not.toContain('bg-gradient-to-r from-background')
    expect(s).not.toContain('bg-gradient-to-l from-background')
    expect(s).not.toContain('scrollHorizontally')
    // ScrollSpy 仍保留：ref 透传给统一组件，激活 Pill 照常滚回可视区
    expect(s).toContain('ref={scrollContainerRef}')
    expect(s).toContain('<HorizontalScrollFade')
  })

  it('极速置顶栏不再裸 overflow-x-auto（渐隐 + 箭头由统一组件提供）', () => {
    const s = read('src/components/home-quick-dock.tsx')
    expect(s).not.toContain('overflow-x-auto')
  })

  it('分类筛选行不再裸 overflow-x-auto', () => {
    expect(read('src/components/category-site-filter-bar.tsx')).not.toContain('overflow-x-auto')
  })
})
