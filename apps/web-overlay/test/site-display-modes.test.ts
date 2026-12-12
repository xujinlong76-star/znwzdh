import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CARD_DISPLAY_MODE_OPTIONS,
  VALID_CARD_DISPLAY_MODES,
  VIEW_MODE_IDS,
  VIEW_MODE_REGISTRY,
  computePreviewCountForMode,
  extractDisplayHostname,
  getCardDisplayModeMeta,
  getGridClassForCardMode,
  getPreviewRowsForCardMode,
  normalizeCardDisplayMode,
  resolveEffectiveViewMode,
} from '@/lib/modular/card-display-modes'
import {
  NAV_VIEW_MODE_COOKIE,
  NAV_VIEW_MODE_COOKIE_MAX_AGE_S,
  parseViewModeCookie,
  serializeViewModeCookie,
} from '@/lib/modular/view-mode-cookie'
import { parseGridTemplateColumnCount } from '@/lib/grid-column-observer'
import { parseDiyShortcut, validateAndCleanDIYConfig } from '@/lib/modular/diy-presets'
import { sanitizeDiyLayoutInput } from '@/lib/modular/diy-layout-schema-zod'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件: ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('强类型单一真相模式注册表（VIEW_MODE_REGISTRY）', () => {
  it('覆盖 11 种网址展示范式且每个模式均具备完整强类型元信息', () => {
    const ids = CARD_DISPLAY_MODE_OPTIONS.map((o) => o.id)
    expect(ids).toEqual([
      'standard',
      'bento',
      'glass-dock',
      'magazine',
      'rich',
      'icon-wall',
      'terminal',
      'list',
      'compact',
      'directory',
      'minimal',
    ])
    expect(new Set(ids).size).toBe(11)
    expect(new Set(VIEW_MODE_IDS)).toEqual(new Set(ids))
    expect(VALID_CARD_DISPLAY_MODES).toContain('mini-chip')

    for (const id of ids) {
      const cfg = VIEW_MODE_REGISTRY[id]
      expect(cfg.id).toBe(id)
      expect(cfg.name.length).toBeGreaterThanOrEqual(2)
      expect(cfg.shortName.length).toBeGreaterThanOrEqual(2)
      // 切换面板以 11px + truncate 渲染，16 字内可在主流卡片宽度完整显示；
      // 上限放宽自 14 是为了容纳「X · Y」格式的新模式文案（最长 15 字）。
      expect(cfg.description.length).toBeLessThanOrEqual(16)
      expect(cfg.densityLabel).toContain('一屏')
      expect(cfg.gridClassName).toContain('grid')
      expect(cfg.diyCompatible.supported).toBe(true)
      expect(['inline-compact', 'overlay-corner', 'bottom-dock']).toContain(cfg.diyCompatible.handleStyle)
      expect(cfg.diyCompatible.note.length).toBeGreaterThan(0)
      // defaultItemsPerSubcategory 在任意列数下必须是列数的精确整倍数
      for (const cols of [1, 2, 3, 4, 5, 6, 8]) {
        const count = cfg.defaultItemsPerSubcategory(cols)
        expect(count).toBeGreaterThanOrEqual(cols)
        expect(count % cols).toBe(0)
      }
    }

    // 极简列表 / 书签目录 / 紧凑条形 / 极速胶囊 / 终端索引均声明使用紧凑内联 DIY 手柄
    for (const inlineMode of ['list', 'minimal', 'compact', 'directory', 'terminal'] as const) {
      expect(VIEW_MODE_REGISTRY[inlineMode].diyCompatible.handleStyle).toBe('inline-compact')
    }
  })

  it('兼容历史 mini-chip 别名并规范化未知值到 standard', () => {
    expect(normalizeCardDisplayMode('mini-chip')).toBe('minimal')
    expect(normalizeCardDisplayMode('icon-wall')).toBe('icon-wall')
    expect(normalizeCardDisplayMode('list')).toBe('list')
    expect(normalizeCardDisplayMode('directory')).toBe('directory')
    expect(normalizeCardDisplayMode('bento')).toBe('bento')
    expect(normalizeCardDisplayMode('glass-dock')).toBe('glass-dock')
    expect(normalizeCardDisplayMode('magazine')).toBe('magazine')
    expect(normalizeCardDisplayMode('terminal')).toBe('terminal')
    expect(normalizeCardDisplayMode('unknown-mode')).toBe('standard')
    expect(normalizeCardDisplayMode(undefined)).toBe('standard')
  })

  it('resolveEffectiveViewMode 在 <640px 手机端自动降级桌面专属模式，切回桌面自动恢复', () => {
    expect(VIEW_MODE_REGISTRY.list.mobileFallbackId).toBe('standard')
    // 移动端：list 自动降级为 standard
    expect(resolveEffectiveViewMode('list', true)).toBe('standard')
    // 切回桌面端：自动恢复 list
    expect(resolveEffectiveViewMode('list', false)).toBe('list')
    // 原生适配移动端的模式不受影响
    for (const nativeMode of ['standard', 'bento', 'glass-dock', 'magazine', 'rich', 'icon-wall', 'terminal', 'minimal', 'compact', 'directory'] as const) {
      expect(resolveEffectiveViewMode(nativeMode, true)).toBe(nativeMode)
      expect(resolveEffectiveViewMode(nativeMode, false)).toBe(nativeMode)
    }
  })

  it('每种模式都具备专属响应式容器网格与合理的折叠行数', () => {
    expect(getGridClassForCardMode('standard', 12)).toContain('@4xl:grid-cols-3')
    expect(getGridClassForCardMode('bento', 12)).toContain('@4xl:grid-cols-3')
    expect(getGridClassForCardMode('glass-dock', 12)).toContain('@4xl:grid-cols-4')
    expect(getGridClassForCardMode('magazine', 12)).toContain('@5xl:grid-cols-3')
    expect(getGridClassForCardMode('terminal', 12)).toContain('@3xl:grid-cols-2')
    expect(getGridClassForCardMode('icon-wall', 12)).toContain('@4xl:grid-cols-6')
    expect(getGridClassForCardMode('icon-wall', 12)).toContain('@6xl:grid-cols-8')
    expect(getGridClassForCardMode('list', 12)).toBe('grid grid-cols-1 gap-1.5')
    expect(getGridClassForCardMode('minimal', 12)).toContain('@4xl:grid-cols-5')
    expect(getGridClassForCardMode('compact', 12)).toContain('@4xl:grid-cols-4')
    expect(getGridClassForCardMode('rich', 12)).toContain('@5xl:grid-cols-3')
    expect(getGridClassForCardMode('directory', 12)).toContain('@3xl:grid-cols-3')
    expect(getGridClassForCardMode('directory', 12)).toContain('@5xl:grid-cols-4')

    expect(getPreviewRowsForCardMode('list')).toBe(6)
    expect(getPreviewRowsForCardMode('standard')).toBe(2)
    expect(getPreviewRowsForCardMode('bento')).toBe(2)
    expect(getPreviewRowsForCardMode('glass-dock')).toBe(2)
    expect(getPreviewRowsForCardMode('magazine')).toBe(2)
    expect(getPreviewRowsForCardMode('terminal')).toBe(3)
    expect(getPreviewRowsForCardMode('icon-wall')).toBe(2)
    expect(getPreviewRowsForCardMode('minimal')).toBe(3)
    expect(getPreviewRowsForCardMode('directory')).toBe(3)

    expect(computePreviewCountForMode('directory', 3)).toBe(9)
    expect(computePreviewCountForMode('directory', 4)).toBe(12)
    expect(computePreviewCountForMode('directory', 5)).toBe(10)
    expect(computePreviewCountForMode('bento', 4)).toBe(8)
    expect(computePreviewCountForMode('glass-dock', 5)).toBe(10)
    expect(computePreviewCountForMode('magazine', 3)).toBe(6)
    expect(computePreviewCountForMode('terminal', 3)).toBe(9)
    expect(computePreviewCountForMode('list', 1)).toBe(6)
    expect(computePreviewCountForMode('icon-wall', 6)).toBe(12)
    expect(computePreviewCountForMode('icon-wall', 8)).toBe(16)
    expect(computePreviewCountForMode('minimal', 5)).toBe(15)
    expect(computePreviewCountForMode('minimal', 6)).toBe(12)

    expect(getGridClassForCardMode('standard', 4)).toContain('grid-cols-1')
    expect(getGridClassForCardMode('icon-wall', 4)).toContain('grid-cols-2')
  })

  it('parseGridTemplateColumnCount 准确解析 content-visibility:auto 下的未展开 repeat(N, ...) 与像素序列', () => {
    expect(parseGridTemplateColumnCount('repeat(5, minmax(0px, 1fr))')).toBe(5)
    expect(parseGridTemplateColumnCount('repeat(4, minmax(0px, 1fr))')).toBe(4)
    expect(parseGridTemplateColumnCount('repeat(1, minmax(0px, 1fr))')).toBe(1)
    expect(parseGridTemplateColumnCount('repeat(8, minmax(0px, 1fr))')).toBe(8)
    expect(parseGridTemplateColumnCount('218px 218px 218px 218px 218px')).toBe(5)
    expect(parseGridTemplateColumnCount('309.5px 309.5px 309.5px')).toBe(3)
    expect(parseGridTemplateColumnCount('minmax(0px, 1fr) minmax(0px, 1fr)')).toBe(2)
    expect(parseGridTemplateColumnCount('none')).toBe(0)
    expect(parseGridTemplateColumnCount('')).toBe(0)
  })

  it('extractDisplayHostname 安全提取简洁展示域名', () => {
    expect(extractDisplayHostname('https://www.gemini.google.com/app?foo=1')).toBe('gemini.google.com')
    expect(extractDisplayHostname('https://perplexity.ai/search')).toBe('perplexity.ai')
    expect(extractDisplayHostname('')).toBe('')
  })
})

describe('Cookie + localStorage 双写零闪烁 SSR 契约（view-mode-cookie）', () => {
  it('parseViewModeCookie 与 serializeViewModeCookie 正确编解码 7 种模式及历史别名', () => {
    expect(NAV_VIEW_MODE_COOKIE).toBe('nav_view_mode')
    expect(NAV_VIEW_MODE_COOKIE_MAX_AGE_S).toBe(15552000)

    for (const mode of VIEW_MODE_IDS) {
      expect(parseViewModeCookie(mode)).toBe(mode)
      expect(parseViewModeCookie(encodeURIComponent(mode))).toBe(mode)
      expect(serializeViewModeCookie(mode)).toBe(
        `nav_view_mode=${encodeURIComponent(mode)}; Path=/; Max-Age=15552000; SameSite=Lax`,
      )
    }

    // R29：https 部署时追加 Secure（测试环境非 https，默认不加；显式覆盖可测）
    expect(serializeViewModeCookie(VIEW_MODE_IDS[0]!)).not.toContain('; Secure')
    expect(serializeViewModeCookie(VIEW_MODE_IDS[0]!, { secure: true })).toContain('; Secure')
    expect(serializeViewModeCookie(VIEW_MODE_IDS[0]!, { secure: false })).not.toContain('; Secure')

    expect(parseViewModeCookie('mini-chip')).toBe('minimal')
    expect(serializeViewModeCookie('mini-chip')).toContain('nav_view_mode=minimal;')
    expect(parseViewModeCookie('')).toBeNull()
    expect(parseViewModeCookie(null)).toBeNull()
    expect(parseViewModeCookie(undefined)).toBeNull()
    expect(parseViewModeCookie('__proto__')).toBeNull()
    expect(parseViewModeCookie('%E0%A4%A')).toBeNull()
  })

  it('首页经「proxy Cookie 重写 + /vm/[mode] 预渲染变体」按 Cookie 出模式 HTML：0 CLS 且保持 ISR', () => {
    // 展示模式已不在 app/page.tsx 读 Cookie（await cookies() 会把 / 落成 ƒ、
    // revalidate=60 静默作废，破坏 check-isr-routes.mjs 的 ISR 契约）；
    // 改为 src/proxy.ts 读 nav_view_mode Cookie 透明重写到预渲染变体 /vm/[mode]，
    // 服务端直接吐该模式 HTML——Zero-CLS 契约（initialCardDisplayMode 注入）不变。
    const pageSrc = overlaySource('src/app/page.tsx')
    expect(pageSrc).toContain('initialCardDisplayMode={initialCardDisplayMode}')
    expect(pageSrc).not.toContain('await cookies()')

    const proxySrc = overlaySource('src/proxy.ts')
    expect(proxySrc).toContain('NAV_VIEW_MODE_COOKIE')
    expect(proxySrc).toContain('parseViewModeCookie')
    expect(proxySrc).toContain('NextResponse.rewrite')

    const vmSrc = overlaySource('src/app/vm/[mode]/page.tsx')
    expect(vmSrc).toContain('generateStaticParams')
    // 页面实现仍只有首页一份：变体页 import 首页 default 并以模式守卫包装
    // 渲染（Cache Components 下 dynamicParams 不受支持，非法模式改由页内
    // notFound 承担）；generateMetadata 同为显式包装，title/description 取首页值。
    expect(vmSrc).toContain('import HomePage, { generateMetadata as homeGenerateMetadata } from "../../page"')
    expect(vmSrc).toContain('export async function generateMetadata')
    expect(vmSrc).toContain('title: base.title')
    expect(vmSrc).toContain('description: base.description')

    const storageSrc = overlaySource('src/lib/modular/home-diy-storage.ts')
    expect(storageSrc).toContain('writeViewModeCookie(next.cardDisplayMode)')
    expect(storageSrc).toContain('readClientViewModeCookie')

    const contentSrc = overlaySource('src/components/navigation-content.tsx')
    expect(contentSrc).toContain('<InitialViewModeProvider value={ssrCardDisplayMode}>')
    expect(contentSrc).toContain('resolveEffectiveViewMode(activeCardDisplayMode, isMobileViewport)')
    expect(contentSrc).toContain('data-card-mode={effectiveCardDisplayMode}')
  })
})

describe('持久化清洗、Zod 校验与快捷指令对 11 种展示模式的完整支持', () => {
  it.each([
    'standard',
    'bento',
    'glass-dock',
    'magazine',
    'rich',
    'icon-wall',
    'terminal',
    'list',
    'compact',
    'directory',
    'minimal',
  ] as const)(
    'validateAndCleanDIYConfig 与 sanitizeDiyLayoutInput 放行模式「%s」',
    (mode) => {
      const cleaned = validateAndCleanDIYConfig({
        version: 3,
        viewMode: 'hybrid',
        cardDisplayMode: mode,
        categoryDensityOverrides: { 'ai-tools': mode },
      })
      expect(cleaned.valid).toBe(true)
      expect(cleaned.config.cardDisplayMode).toBe(mode)
      expect(cleaned.config.categoryDensityOverrides['ai-tools']).toBe(mode)

      const zodRes = sanitizeDiyLayoutInput({
        version: 3,
        viewMode: 'hybrid',
        cardDisplayMode: mode,
        categoryDensityOverrides: { 'ai-tools': mode },
      })
      expect(zodRes.ok).toBe(true)
      expect(zodRes.schemaValid).toBe(true)
    },
  )

  it('快捷指令能识别新模式关键词（图标墙 / 清单 / 目录 / 画廊 / 磁贴 / 晶格 / 杂志 / 终端）', () => {
    const opts = { allCategoryIds: ['ai'], categoryTitleMap: { ai: 'AI 工具' } }
    expect(parseDiyShortcut('图标启动台', opts).cardDisplayMode).toBe('icon-wall')
    expect(parseDiyShortcut('极客清单', opts).cardDisplayMode).toBe('list')
    expect(parseDiyShortcut('书签目录', opts).cardDisplayMode).toBe('directory')
    expect(parseDiyShortcut('视觉画廊', opts).cardDisplayMode).toBe('rich')
    expect(parseDiyShortcut('灵动磁贴', opts).cardDisplayMode).toBe('bento')
    expect(parseDiyShortcut('磨砂晶格', opts).cardDisplayMode).toBe('glass-dock')
    expect(parseDiyShortcut('杂志社论', opts).cardDisplayMode).toBe('magazine')
    expect(parseDiyShortcut('终端索引', opts).cardDisplayMode).toBe('terminal')
  })
})

describe('无头交互壳（SiteItemShell）与升级版可视化模式切换面板守卫', () => {
  it('顶栏 NavigationToolbar、外观弹窗 AppearanceGuideDialog 与 DIY 工具栏共用同一状态源', () => {
    const toolbar = overlaySource('src/components/navigation-toolbar.tsx')
    expect(toolbar).toContain('<LazySiteDisplayModeSwitcher')
    expect(toolbar).toContain("const loadSiteDisplayModeSwitcher = () =>\n  import('@/components/site-display-mode-switcher').then((m) => m.SiteDisplayModeSwitcher)");
    expect(toolbar).toContain('dynamic(loadSiteDisplayModeSwitcher, { ssr: false })');
    // 2026-12-13：展示触发器收进「更多」菜单后，面板关闭须回调顶栏收起
    // 菜单（否则模态菜单残留 aria-hidden 整页），故 defaultOpen 旁多透传
    // onOpenChange；懒加载/defaultOpen 语义不变。
    expect(toolbar).toContain('<SiteDisplayModeSwitcher defaultOpen onOpenChange={onOpenChange} />');
    expect(toolbar).toContain('aria-busy={requested}');
    // Phase-2 瘦身后：外壳只剩转发，open 状态改由
    // display-mode/DisplayModeController 持有（`useState(defaultOpen)` 随实现搬走，
    // 行为不变：defaultOpen 仍经 props 透传进控制器）。
    expect(overlaySource('src/components/display-mode/DisplayModeController.tsx')).toContain(
      'useState(defaultOpen)',
    )
    expect(overlaySource('src/components/home-windows/appearance-guide-dialog.tsx')).toContain(
      '<SiteDisplayModeSwitcher variant="inline"',
    )
    expect(overlaySource('src/components/home-diy-toolbar.tsx')).toContain('CARD_DISPLAY_MODE_OPTIONS')
    expect(overlaySource('src/components/category-density-menu-content.tsx')).toContain('CARD_DISPLAY_MODE_OPTIONS')
  })

  // Phase-2 瘦身后改写（2026-11-30 收尾线）：783 行整块实现已拆进
  // ./display-mode/，外壳 site-display-mode-switcher.tsx 只剩对外 API 转发，
  // 旧断言逐字指的外壳文件已不存在对应实现。守卫意图不变——触发按钮 /
  // 预览写入 / 缩略图线框 / 键盘导航 / Bottom Sheet 仍须存在，只改断言落点：
  // 触发按钮 → TriggerButton；预览 → DisplayModeController（经 useDisplayMode
  // 的 setPreview/clearPreview，DIY 预览只作 null 清理，不再直写
  // setHomeDiyPreview({ cardDisplayMode })）；52×34 ModeSvgWireframe（11 分支）
  // → LayoutThumbnail 的 40×28 SVG（5 骨架分支）；radiogroup → DisplayPanelContent；
  // 键盘/焦点/密度 → DisplayModeController；Sheet → AdaptiveContainer；
  // 「桌面端最佳」推荐文案 → LayoutOptionCard 的「默认推荐」。
  it('SiteDisplayModeSwitcher 内置 40×28 SVG 线框、WAI-ARIA 键盘导航与移动端 Bottom Sheet', () => {
    const trigger = overlaySource('src/components/display-mode/TriggerButton.tsx')
    expect(trigger).toContain('data-testid="site-display-mode-trigger"')
    const controller = overlaySource('src/components/display-mode/DisplayModeController.tsx')
    expect(controller).toContain('display.setPreview({ layout })')
    expect(controller).toContain('display.setPreview({ surface })')
    expect(controller).toContain('setHomeDiyPreview(null)')
    expect(controller).not.toContain('setHomeDiyPreview({ cardDisplayMode: mode })')
    const thumbnail = overlaySource('src/components/display-mode/LayoutThumbnail.tsx')
    expect(thumbnail).toContain('export function LayoutThumbnail(')
    expect(thumbnail).toContain('width="40"')
    expect(thumbnail).toContain('height="28"')
    expect(thumbnail).toContain('viewBox="0 0 40 28"')
    expect(thumbnail).toContain("layout === 'card'")
    expect(thumbnail).toContain("layout === 'editorial'")
    const panel = overlaySource('src/components/display-mode/DisplayPanelContent.tsx')
    expect(panel).toContain('role="radiogroup"')
    expect(panel).toContain('role="radio"')
    expect(controller).toContain("e.key === 'ArrowRight'")
    expect(controller).toContain("e.key === 'ArrowLeft'")
    expect(controller).toContain("e.key === 'Escape'")
    expect(controller).toContain('restoreTriggerFocus')
    expect(controller).toContain('useInitialViewMode()')
    expect(controller).toContain('useIsBelowMd()')
    expect(controller).toContain('useDensity()')
    const container = overlaySource('src/components/display-mode/AdaptiveContainer.tsx')
    expect(container).toContain('side="bottom"')
    expect(container).toContain('data-testid="site-display-mode-sheet"')
    const optionCard = overlaySource('src/components/display-mode/LayoutOptionCard.tsx')
    expect(optionCard).toContain('默认推荐')
  })

  it('SiteItemShell 统一承载键盘导航/点击上报，4 种扩展模式均为纯表现层且 DIY 使用紧凑内联手柄', () => {
    const shellSrc = overlaySource('src/components/site-item-shell.tsx')
    // 卡片分层（Wave 2 §2.2）：单体 useSiteItemController 拆为基座
    // useSiteItemControllerBase + 浏览层 useBrowseSiteItemController（壳内），
    // 编辑层 useEditableSiteItemController 在 site-card-edit-tier 覆写基座。
    // 守卫跟到分层新家：三层入口都必须在，基座仍统一承载键盘/点击语义。
    expect(shellSrc).toContain('export function useSiteItemControllerBase(')
    expect(shellSrc).toContain('export function useBrowseSiteItemController(')
    expect(shellSrc).toContain('export function SiteItemShell(')
    expect(shellSrc).toContain('recordOfflineVisit(')
    expect(shellSrc).toContain('reportClick(')
    expect(shellSrc).toContain('aria-keyshortcuts={dialKeyshortcuts}')
    expect(shellSrc).toContain('safeHref(item.href)')
    expect(shellSrc).toContain('data-diy-handle-style={diyHandleStyle}')

    const editTierSrc = overlaySource('src/components/site-card-edit-tier.tsx')
    expect(editTierSrc).toContain('export function useEditableSiteItemController(')
    expect(editTierSrc).toContain('useSiteItemControllerBase(params')

    const cardSrc = overlaySource('src/components/navigation-card.tsx')
    expect(cardSrc).toContain('useBrowseSiteItemController(')
    expect(cardSrc).toContain('<NavigationCardVariant')
    expect(cardSrc).toContain('controller={controller}')

    const variantSrc = overlaySource('src/components/navigation-card-variants.tsx')
    for (const mode of ['icon-wall', 'list', 'minimal', 'directory', 'bento', 'glass-dock', 'magazine', 'terminal'] as const) {
      expect(variantSrc).toContain(`mode="${mode}"`)
    }
    expect(variantSrc).toContain('<SiteItemShell')
    expect(variantSrc).toContain('data-diy-inline-controls="list"')
    expect(variantSrc).toContain('data-diy-inline-controls="minimal"')
    expect(variantSrc).toContain('data-diy-inline-controls="directory"')
    expect(variantSrc).toContain('data-diy-inline-controls="terminal"')
    expect(variantSrc).toContain('bg-gradient-to-l from-card via-card to-transparent')
    expect(variantSrc).toContain('<NumberDialBadge digit={dialDigit} inline />')
    expect(getCardDisplayModeMeta('icon-wall').name).toBe('图标启动台')
    expect(getCardDisplayModeMeta('bento').name).toBe('灵动磁贴')
    expect(getCardDisplayModeMeta('glass-dock').name).toBe('磨砂晶格')
    expect(getCardDisplayModeMeta('magazine').name).toBe('杂志社论')
    expect(getCardDisplayModeMeta('terminal').name).toBe('终端索引')
  })
})
