/**
 * 长期 C · 首页任务胶囊重构守卫（William 点选乙，2026-12-25）。
 *
 * 锁住核心产品与工程契约：
 *  1. 任务胶囊覆盖查快递 / 看剧 / 找免费AI / 办政务 / 抠图 / 写论文等高频任务；
 *  2. 所有站内条目指向真实存在的 /site/<slug>（2026-12-27 起直写 slug、不靠旧 nav- id 301）或真实垂直路由 / 真实 SCENE_PACKS；
 *  3. 真图标零广告：引用的 /brand-icons/* 资产磁盘实存且非空，无广告/赞助/推广或虚假评分；
 *  4. 搜索主角原生 <form action="/search" method="GET">，零结果/快捷多引擎复用 buildZeroResultEngines 单一来源；
 *  5. 旧分类默认折叠为二级区（不删、动态计数、编辑/聚焦/筛选工作区自动展开）；
 *  6. 保持首页既有不变量：目录带在 <NavigationCategorySection 之后、SEO 链接与 Brief/Plugin 守卫不退化；
 *  7. 服务端渲染烟测：默认精选视图无 undefined/NaN，且核心任务胶囊与入口均直出。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TASK_CAPSULE_ID,
  HOME_FEATURED_HUB_LINKS,
  HOME_TASK_CAPSULES,
  getTaskCapsuleById,
} from '@/lib/home-task-capsules'
import { HomeTaskCapsuleHub } from '@/components/home-task-capsule-hub'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(REPO_ROOT, 'apps/web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error(`无法定位 overlay 文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

function loadNavigationSiteHrefs(): Set<string> {
  const raw = overlayFile('src/navsphere/content/navigation.json')
  const parsed = JSON.parse(raw) as {
    navigationItems?: Array<{
      items?: Array<{ href?: string }>
      subCategories?: Array<{ items?: Array<{ href?: string }> }>
    }>
  }
  const hrefs = new Set<string>()
  const norm = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase()
  for (const cat of parsed.navigationItems ?? []) {
    for (const item of cat.items ?? []) {
      if (item.href) hrefs.add(norm(item.href))
    }
    for (const sub of cat.subCategories ?? []) {
      for (const item of sub.items ?? []) {
        if (item.href) hrefs.add(norm(item.href))
      }
    }
  }
  return hrefs
}

function loadScenePackIds(): Set<string> {
  const src = readFileSync(resolve(REPO_ROOT, 'apps/api/src/ai-finder.ts'), 'utf8')
  const matches = [...src.matchAll(/^\s+id:\s+"([^"]+)",/gm)]
  return new Set(matches.map((m) => m[1]!))
}

describe('任务胶囊数据契约（真图标 / 零广告 / 真实入口）', () => {
  it('覆盖 William 点名核心任务并支持安全回退默认精选', () => {
    const labels = HOME_TASK_CAPSULES.map((c) => c.label)
    for (const required of ['精选', '查快递', '看剧', '找免费AI', '办政务', '抠图', '写论文']) {
      expect(labels, `缺少任务胶囊「${required}」`).toContain(required)
    }
    expect(HOME_TASK_CAPSULES.length).toBeGreaterThanOrEqual(10)
    expect(getTaskCapsuleById('express').id).toBe('express')
    expect(getTaskCapsuleById('non-existent-task').id).toBe(DEFAULT_TASK_CAPSULE_ID)
    expect(getTaskCapsuleById(undefined).id).toBe(DEFAULT_TASK_CAPSULE_ID)
  })

  it('所有条目指向真实存在站内站点、真实场景包或真实路由，且无重复 ID', () => {
    const siteHrefs = loadNavigationSiteHrefs()
    const sceneIds = loadScenePackIds()
    for (const capsule of HOME_TASK_CAPSULES) {
      expect(capsule.entries.length, `${capsule.id} 入口不应为空`).toBeGreaterThanOrEqual(3)
      const seen = new Set<string>()
      for (const entry of capsule.entries) {
        expect(seen.has(entry.id), `${capsule.id} 存在重复入口 id: ${entry.id}`).toBe(false)
        seen.add(entry.id)
        expect(entry.title.trim().length).toBeGreaterThan(0)
        expect(entry.subtitle.trim().length).toBeGreaterThan(0)
        expect(entry.href.startsWith('/'), `${entry.id} 应走站内相对路径: ${entry.href}`).toBe(true)
        expect(entry.href).not.toMatch(/javascript:|data:|vbscript:/i)

        if (entry.href.startsWith('/site/')) {
          // 2026-12-27 slug 化：href 直写生产 slug（navigation.json 无 slug 字段，
          // 旧 nav- id 在生产已 404/靠 301）；真实性改由 siteUrl 精确命中
          // navigation.json 站点外链锚定，slug 形态另由 site-slug-url 守卫锁死。
          const slug = decodeURIComponent(entry.href.slice('/site/'.length).split('?')[0]!)
          expect(slug, `${capsule.id}/${entry.id} href 须为 slug: ${entry.href}`).toMatch(
            /^[a-z0-9][a-z0-9-]*$/,
          )
          expect(slug).not.toMatch(/^(?:nav-[0-9a-f]+|[0-9a-f-]{36})$/i)
          expect(entry.siteUrl, `${capsule.id}/${entry.id} /site/ 条目须带 siteUrl 锚点`).toBeTruthy()
          const norm = entry.siteUrl!.trim().replace(/\/+$/, '').toLowerCase()
          expect(siteHrefs.has(norm), `${capsule.id}/${entry.id} siteUrl 不在 navigation.json: ${entry.siteUrl}`).toBe(true)
        } else if (entry.href.startsWith('/scenes/') && entry.href.length > '/scenes/'.length) {
          const sceneId = decodeURIComponent(entry.href.slice('/scenes/'.length).split('?')[0]!)
          expect(sceneIds.has(sceneId), `${capsule.id}/${entry.id} 引用了不存在场景 ${sceneId}`).toBe(true)
        } else {
          const routePath = entry.href.split('?')[0]!.replace(/^\/+/, '')
          const pagePath = resolve(REPO_ROOT, 'apps/web-overlay/src/app', routePath, 'page.tsx')
          expect(existsSync(pagePath), `${capsule.id}/${entry.id} 路由不存在: ${entry.href}`).toBe(true)
        }
      }
      if (capsule.sceneHref) {
        const sceneId = decodeURIComponent(capsule.sceneHref.slice('/scenes/'.length).split('?')[0]!)
        expect(sceneIds.has(sceneId), `${capsule.id} sceneHref 不存在: ${capsule.sceneHref}`).toBe(true)
      }
      expect(capsule.moreHref.startsWith('/'), `${capsule.id} moreHref 应为站内路径`).toBe(true)
    }

    for (const hub of HOME_FEATURED_HUB_LINKS) {
      const routePath = hub.href.split('?')[0]!.replace(/^\/+/, '')
      expect(existsSync(resolve(REPO_ROOT, 'apps/web-overlay/src/app', routePath, 'page.tsx')), `精选频道路由缺失: ${hub.href}`).toBe(true)
    }
  })

  it('真图标实存且非空，严格零广告与零虚假评分', () => {
    const adPattern = /(广告|赞助|推广|sponsored|advert|联盟返佣|竞价排名)/i
    const fakePattern = /(4\.\d分|5\.0分|5星|10万\+|4,639|4639|4,839|4839|全网最全|最强神器|全网第一)/i
    for (const capsule of HOME_TASK_CAPSULES) {
      const blob = `${capsule.label} ${capsule.description} ${capsule.searchQuery}`
      expect(blob).not.toMatch(adPattern)
      expect(blob).not.toMatch(fakePattern)
      for (const entry of capsule.entries) {
        const entryBlob = `${entry.title} ${entry.subtitle} ${entry.tag ?? ''}`
        expect(entryBlob, `${entry.id} 出现广告词汇`).not.toMatch(adPattern)
        expect(entryBlob, `${entry.id} 出现虚假评分/硬编码总数`).not.toMatch(fakePattern)
        if (entry.icon) {
          expect(entry.icon.startsWith('/brand-icons/'), `${entry.id} 应使用本地已验证图标: ${entry.icon}`).toBe(true)
          const assetPath = resolve(REPO_ROOT, 'apps/web-overlay/public', entry.icon.replace(/^\/+/, ''))
          expect(existsSync(assetPath), `${entry.id} 图标文件缺失: ${entry.icon}`).toBe(true)
          expect(statSync(assetPath).size, `${entry.id} 图标文件为空: ${entry.icon}`).toBeGreaterThan(0)
        } else {
          expect(entry.hubIcon, `${entry.id} 频道入口须显式指定图标键`).toBeTruthy()
        }
      }
    }
  })
})

describe('首页任务胶囊组件（阶段 1 方案 B：搜索已收敛至顶栏唯一窗）', () => {
  it('不再渲染重复搜索框与外搜表；原生 GET /search 表单由顶栏统一承接', () => {
    const src = overlayFile('src/components/home-task-capsule-hub.tsx')
    expect(src).not.toContain('<form')
    expect(src).not.toContain('<input')
    expect(src).not.toContain('hero-spotlight-trigger')
    expect(src).toContain('rounded-none')
    for (const host of ['baidu.com', 'bing.com', 'google.com', 'sogou.com', 'zhihu.com']) {
      expect(src).not.toContain(`https://${host}/`)
      expect(src).not.toContain(`https://www.${host}/`)
    }

    const toolbarSrc = overlayFile('src/components/navigation-toolbar.tsx')
    expect(toolbarSrc).toContain('action="/search"')
    expect(toolbarSrc).toContain('method="get"')
    expect(toolbarSrc).toContain('name="q"')
    expect(toolbarSrc).toContain('data-search-input')
  })

  it('SSR 首帧直出全部核心任务胶囊、精选入口与垂直频道链接（无重复搜索框）', () => {
    const html = renderToString(createElement(HomeTaskCapsuleHub, { totalCategories: 19 }))
    expect(html).not.toContain('<form')
    expect(html).not.toContain('<input')
    expect(html).toContain('查快递')
    expect(html).toContain('看剧')
    expect(html).toContain('找免费AI')
    expect(html).toContain('办政务')
    expect(html).toContain('抠图')
    expect(html).toContain('写论文')
    expect(html).toContain('/site/')
    expect(html).toContain('/brand-icons/')
    expect(html).toContain('/scenes')
    expect(html).toContain('/drama')
    expect(html).toContain('/similar')
    expect(html).not.toMatch(/undefined|NaN|广告|赞助|推广/)
  })
})

describe('navigation-content.tsx 最小挂载与旧分类降二级契约', () => {
  const navSrc = overlayFile('src/components/navigation-content.tsx')

  it('挂载 HomeTaskCapsuleHub 且旧分类默认折叠、动态计数、自动展开分支齐全', () => {
    expect(navSrc).toContain("import { HomeTaskCapsuleHub } from '@/components/home-task-capsule-hub'")
    expect(navSrc).toContain('<HomeTaskCapsuleHub')
    expect(navSrc).toContain('const [categoriesExpanded, setCategoriesExpanded] = useState(false)')
    expect(navSrc).toContain('aria-expanded={categoriesExpanded}')
    expect(navSrc).toContain('data-testid="toggle-legacy-categories"')
    expect(navSrc).toContain('data-testid="home-legacy-categories-section"')
    expect(navSrc).toContain('sortedCategories.length')
    // 编辑态、单分类聚焦或非 all 工作区筛选时自动呈现分类网格，不挡原有功能
    expect(navSrc).toMatch(/showLegacyCategories\s*=\s*categoriesExpanded\s*\|\|\s*isEditingLayout\s*\|\|\s*Boolean\(focusedCategory\)\s*\|\|\s*activeWorkspace\s*!==\s*'all'/)
  })

  it('保留 SEO 目录带顺序、插件精选与无快讯守卫', () => {
    const sectionsIdx = navSrc.indexOf('<NavigationCategorySection')
    const dirIdx = navSrc.indexOf('aria-labelledby="home-directory-title"')
    expect(sectionsIdx).toBeGreaterThan(-1)
    expect(dirIdx).toBeGreaterThan(sectionsIdx)
    expect(navSrc).toContain('<DirectoryPillToolbar links={directoryLinks}')
    expect(navSrc).toContain('isEditingLayout ? <PluginSpotlightContent')
    expect(navSrc.match(/BriefStripContent/g) ?? []).toHaveLength(2)
  })
})
