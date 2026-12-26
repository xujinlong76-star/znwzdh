/**
 * A6 命令面板（Ctrl/⌘+Shift+K 或 /，Spotlight）+ PWA 新标签页 + llms.txt 守卫测试（TDD 先红后绿）。
 *
 * 覆盖契约：
 *  1. 命令面板扩展（复用现有 SpotlightModal，零重复造）：任务（HOME_TASK_CAPSULES）/
 *     场景包（/api/hub/scenes 懒拉真实数据，无源不造假）/ 子站（displayHits.site.actions
 *     经 directSubLinks 过滤），支持键盘直达（↑↓ 选、回车直达、Esc 关）与完整 ARIA；
 *  2. 懒加载首屏预算：SpotlightModal 仍走 GlobalSpotlightGateway dynamic(ssr:false)，
 *     场景包仅在弹窗打开后拉取，首屏零额外请求、零额外 SSR/首屏 JS；
 *  3. PWA manifest 与图标：id 为 '/'，引用的图标磁盘实存非空，不改既有 logo 图案；
 *  4. 设为主页 / 新标签页引导 + 离线收藏与最近：提供诚实浏览器引导（Chrome/Edge/Firefox/Safari），
 *     不编造静默设首页能力；/offline 同时保留离线收藏（本机）、最近访问（本机）与引导区；
 *  5. llms.txt 真实性：覆盖 STATIC_PATHS 核心可索引真实路由，每个入口有实存 page.tsx，
 *     无硬编码域名、无易过期收录计数、无 aggregateRating/广告词。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  buildSpotlightQuickJumps,
  extractSpotlightSubsites,
  matchSpotlightScenes,
  matchSpotlightTasks,
  parseSpotlightScenesResponse,
} from '@/lib/search/spotlight-quick-jumps'
import { PwaHomeGuide, HOME_GUIDE_BROWSERS } from '@/components/pwa-home-guide'
import { buildLlmsTxt, LLMS_ENTRIES } from '@/lib/seo/llms-txt'
import { STATIC_PATHS } from '@/lib/seo/sitemap-entries'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

function overlayFile(rel: string): string {
  const hit = resolve(REPO_ROOT, 'apps/web-overlay', rel)
  if (!existsSync(hit)) throw new Error(`找不到 overlay 文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

function pageExists(route: string): boolean {
  const parts = route.split('/').filter(Boolean)
  return existsSync(resolve(REPO_ROOT, 'apps/web-overlay/src/app', ...parts, 'page.tsx'))
}

describe('A6 命令面板：搜任务 / 子站 / 场景包与键盘直达', () => {
  it('任务匹配复用 HOME_TASK_CAPSULES，返回站内真实路由', () => {
    const empty = matchSpotlightTasks('')
    expect(empty).toEqual([])

    const hits = matchSpotlightTasks('抠图')
    expect(hits.length).toBeGreaterThanOrEqual(1)
    const first = hits[0]!
    expect(first.kind).toBe('task')
    if (first.kind === 'task') {
      expect(first.href.startsWith('/')).toBe(true)
      expect(first.href).not.toMatch(/javascript:|data:|vbscript:/i)
    }
    expect(matchSpotlightTasks('PPT')[0]?.title).toContain('PPT')
  })

  it('场景包解析过滤空/0站条目，匹配仅命中真实数据，无源不造假', () => {
    const parsed = parseSpotlightScenesResponse({
      ok: true,
      scenes: [
        { id: 'empty-pack', title: '空场景', description: '', siteCount: 0, stepCount: 1 },
        { id: '', title: '无 ID', description: '', siteCount: 3, stepCount: 1 },
        { id: 'make-ppt', title: '做一份 PPT', description: '大纲到排版', siteCount: 12, stepCount: 4 },
        { id: 'paper-write', title: '写论文查文献', description: '检索与引用', siteCount: 15, stepCount: 5 },
      ],
    })
    expect(parsed.map((s) => s.id)).toEqual(['make-ppt', 'paper-write'])

    expect(matchSpotlightScenes('PPT', [])).toEqual([])
    const hits = matchSpotlightScenes('PPT', parsed)
    expect(hits).toHaveLength(1)
    const first = hits[0]!
    expect(first.kind).toBe('scene')
    if (first.kind === 'scene') {
      expect(first.href).toBe('/scenes/make-ppt')
    }
    expect(first.subtitle).toContain('12 站')
  })

  it('子站提取复用 directSubLinks，剔除 {q} 模板与危险 URL，保留所属父站信息', () => {
    const displayHits = [
      {
        siteId: 'nav-google',
        contributions: {},
        site: {
          id: 'nav-google',
          title: 'Google',
          url: 'https://www.google.com',
          actions: [
            { id: 's-search', label: '站内搜', urlTemplate: 'https://www.google.com/search?q={q}' },
            { id: 's-bad', label: '危险入口', urlTemplate: 'javascript:alert(1)' },
            { id: 's-translate', label: 'Google 翻译', urlTemplate: 'https://translate.google.com', description: '多语种即时翻译' },
            { id: 's-scholar', label: 'Google 学术', urlTemplate: 'https://scholar.google.com', description: '论文文献检索' },
          ],
        },
      },
    ]

    const hits = extractSpotlightSubsites('翻译', displayHits)
    expect(hits).toHaveLength(1)
    const first = hits[0]!
    expect(first.kind).toBe('subsite')
    if (first.kind === 'subsite') {
      expect(first.parentSiteId).toBe('nav-google')
      expect(first.parentTitle).toBe('Google')
      expect(first.url).toBe('https://translate.google.com')
    }

    // 查父站名（命中全部动作）：验证 {q} 模板与危险 scheme 均被 directSubLinks 剔除
    const parentHits = extractSpotlightSubsites('Google', displayHits)
    const parentTitles = parentHits.map((h) => h.title)
    expect(parentTitles).toContain('Google 翻译')
    expect(parentTitles).toContain('Google 学术')
    expect(parentTitles).not.toContain('站内搜')
    expect(parentTitles).not.toContain('危险入口')
    for (const item of parentHits) {
      if (item.kind === 'subsite') {
        expect(item.url).not.toContain('{q}')
        expect(item.url).not.toMatch(/javascript:|data:|vbscript:/i)
      }
    }
  })

  it('统一扁平数组聚合任务/场景包/子站，且空查询返回空数组', () => {
    expect(buildSpotlightQuickJumps({ query: '   ', scenes: [], displayHits: [] })).toEqual([])
    const combined = buildSpotlightQuickJumps({
      query: 'PPT',
      scenes: [{ id: 'make-ppt', title: '做一份 PPT', description: '大纲到排版', siteCount: 12, stepCount: 4 }],
      displayHits: [
        {
          siteId: 'nav-wps',
          site: {
            id: 'nav-wps',
            title: 'WPS',
            url: 'https://www.wps.cn',
            actions: [{ id: 'wps-ppt', label: 'WPS 演示 PPT 模板', urlTemplate: 'https://www.docer.com' }],
          },
        },
      ],
    })
    expect(combined.some((x) => x.kind === 'task')).toBe(true)
    expect(combined.some((x) => x.kind === 'scene')).toBe(true)
    expect(combined.some((x) => x.kind === 'subsite')).toBe(true)
  })

  it('Spotlight 接线保留懒加载、键盘上下选/回车/Esc 与 ARIA listbox 语义', () => {
    const gateway = overlayFile('src/components/search/global-spotlight-gateway.tsx')
    expect(gateway).toContain("import('@/components/search/spotlight-modal')")
    expect(gateway).toContain('ssr: false')
    expect(gateway).toContain('topSearchHotkeyMatches')
    expect(gateway).toContain('spotlightModalHotkeyMatches')

    const controller = overlayFile('src/hooks/use-spotlight-controller.ts')
    expect(controller).toContain('buildSpotlightQuickJumps')
    expect(controller).toContain('spotlight-quickjump-listbox')
    expect(controller).toContain("e.key === 'ArrowDown'")
    expect(controller).toContain("e.key === 'ArrowUp'")
    expect(controller).toContain("e.key === 'Enter'")
    expect(controller).toContain('quickJumpItems')
    // 场景包仅在打开后懒拉，不拖首页
    expect(controller).toContain("if (!open || scenesLoadedRef.current) return")
    expect(controller).toContain('/api/hub/scenes')

    const presentation = overlayFile('src/components/search/spotlight-presentation.tsx')
    const quickJumpsView = overlayFile('src/components/search/spotlight-quick-jumps-view.tsx')
    expect(presentation).toContain('role="combobox"')
    expect(presentation).toContain('aria-activedescendant')
    expect(presentation).toContain('SpotlightQuickJumps')
    expect(presentation).toContain('min-h-11')
    expect(quickJumpsView).toContain('spotlight-quickjump-listbox')
    expect(quickJumpsView).toContain('role="listbox"')
    expect(quickJumpsView).toContain('min-h-11')
  })
})

describe('A6 PWA：manifest、图标、设为主页/新标签页引导与离线阅读', () => {
  it('manifest 具备稳定 id 与真实存在的图标文件（沿用既有 logo 资产）', () => {
    const src = overlayFile('src/app/manifest.ts')
    expect(src).toContain("id: '/'")
    expect(src).toContain("start_url: '/'")
    expect(src).toContain("display: 'standalone'")
    expect(src).toContain("url: '/offline'")
    expect(src).toContain("url: '/favorites'")
    for (const iconPath of ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png']) {
      expect(src).toContain(iconPath)
      const asset = resolve(REPO_ROOT, 'apps/web-overlay/public', iconPath.replace(/^\/+/, ''))
      expect(existsSync(asset), `manifest 图标缺失: ${iconPath}`).toBe(true)
      expect(statSync(asset).size, `manifest 图标为空: ${iconPath}`).toBeGreaterThan(0)
    }
  })

  it('设为主页 / 新标签页引导覆盖主流浏览器、诚实说明不可静默修改、按钮 >=44px 且零裸色板类', () => {
    expect(HOME_GUIDE_BROWSERS.map((b) => b.id)).toEqual(['chrome', 'edge', 'firefox', 'safari'])
    const src = overlayFile('src/components/pwa-home-guide.tsx')
    expect(src).toContain('min-h-11')
    expect(src).not.toMatch(/\b(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}/)
    expect(src).not.toMatch(/: any\b|as any\b/)
    expect(src).not.toContain('aggregateRating')
    if (src.includes('<img')) {
      expect(src).toContain('rounded-none')
    }

    const html = renderToString(createElement(PwaHomeGuide))
    expect(html).toContain('id="home-guide"')
    expect(html).toContain('Chrome')
    expect(html).toContain('Edge')
    expect(html).toContain('Firefox')
    expect(html).toContain('Safari')
    expect(html).toContain('复制当前网址')
    expect(html).toContain('不会')

    const offlinePage = overlayFile('src/app/offline/page.tsx')
    expect(offlinePage).toContain('OfflineContent')
    expect(offlinePage).toContain('PwaHomeGuide')

    const installPrompt = overlayFile('src/components/install-prompt.tsx')
    expect(installPrompt).toContain('/offline#home-guide')
  })

  it('离线阅读页复用本机收藏与最近访问（纯本地读取，不造假数据）', () => {
    const offlineContent = overlayFile('src/components/offline-content.tsx')
    expect(offlineContent).toContain('OfflineSnapshotSections')
    expect(offlineContent).toContain('OfflineRecentList')
    const snapshot = overlayFile('src/components/offline-snapshot-sections.tsx')
    expect(snapshot).toContain('收藏（本机）')
    expect(snapshot).toContain('readOfflineSnapshot')
    const recent = overlayFile('src/components/offline-recent-list.tsx')
    expect(recent).toContain('readOfflineVisits')
  })
})

describe('A6 llms.txt 真实性与覆盖率', () => {
  it('覆盖全部主要可索引静态路由且每条路由在 main 实存 page.tsx', () => {
    const listed = new Set(LLMS_ENTRIES.map((e) => e.path))
    for (const staticPath of STATIC_PATHS) {
      expect(listed.has(staticPath), `llms.txt 缺少真实路由: ${staticPath}`).toBe(true)
    }
    for (const entry of LLMS_ENTRIES) {
      expect(pageExists(entry.path), `${entry.path} 无实存 page.tsx`).toBe(true)
    }
  })

  it('llms.txt 仅写真实站内结构：无硬编码域名、无易过期计数、无 aggregateRating/广告词', () => {
    const txt = buildLlmsTxt('https://www.example.test')
    expect(txt).not.toContain('58q8.com')
    expect(txt).not.toMatch(/共\s*\d+\s*个|收录\s*\d+/)
    expect(txt).not.toMatch(/aggregateRating|广告|赞助|推广|4\.\d分|5\.0分/)
    expect(txt).toContain('/offline')
    expect(txt).toContain('/feed.xml')
    expect(txt).toContain('/manifest.webmanifest')
    expect(txt).toContain('Ctrl/⌘+Shift+K')
  })
})
