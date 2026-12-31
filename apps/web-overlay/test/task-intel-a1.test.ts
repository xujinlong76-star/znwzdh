/**
 * A1 任务智能 2.0 守卫测试（先红后绿）。
 *
 * 覆盖：
 *  1. 100 条固定问句集：全部确定性运行不抛错，且对 ≥40 条关键样本显式断言槽位与入口/零结果；
 *  2. 真实证据铁律：所有目录 ID 真实存在于 navigation.json，本地图标磁盘实存非空，
 *     无广告/赞助/推广，无虚假评分，未知项诚实标注「未核验」（绝不默认写免费/免注册）；
 *  3. AI 边界与降级：只允许白名单站点与证据支持的理由改写，模型不可用/越权编造一律丢弃并降级确定性；
 *  4. 追问胶囊一键收窄（只要免费 / 要中文 / 免注册 / 国内直连 / 换平替 / 重置）；
 *  5. 零结果多引擎（百度 / Google / Bing / 360，复用 buildZeroResultEngines）+ 复用 ZeroResultActions / WantedActions；
 *  6. 统一收口与劣者删除：首页正文已卸载并删除劣者组件 task-intel-bar.tsx 及其懒加载死导出，
 *     全部能力由顶栏唯一搜索窗内的 search-palette-task-tab.tsx 承接（图标容器保持直角 rounded-none）；
 *  7. 碰撞红线：不触及 packages/core/src/query-intent.ts、wanted-actions.tsx、zero-result-actions.tsx 等集成 10 文件。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  applyTaskRefinement,
  buildTaskFollowUpChips,
  extractTaskSlots,
  type TaskDomain,
  type TaskPlatform,
} from '@/lib/task-intel/slots'
import { TASK_INTEL_CATALOG } from '@/lib/task-intel/catalog'
import {
  applySafeAiEnhancement,
  buildTaskZeroEngines,
  resolveTaskQuery,
} from '@/lib/task-intel/engine'
import { SearchPaletteTaskTab } from '@/components/search/search-palette-task-tab'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

function overlayFile(rel: string): string {
  const hit = resolve(REPO_ROOT, 'apps/web-overlay', rel)
  if (!existsSync(hit)) throw new Error(`找不到 overlay 文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

interface QueryFixture {
  id: string
  query: string
  expect?: {
    taskDomain?: TaskDomain
    free?: 'free' | 'open_source' | 'freemium' | 'paid'
    chinese?: boolean
    noLogin?: boolean
    noWatermark?: boolean
    platform?: TaskPlatform[]
    region?: 'cn_direct' | 'global'
    audience?: string
    zeroResult?: boolean
  }
}

const FIXTURES = JSON.parse(
  overlayFile('test/fixtures/task-intel-100-queries.json'),
) as QueryFixture[]

function loadNavIds(): Set<string> {
  const raw = JSON.parse(overlayFile('src/navsphere/content/navigation.json')) as {
    navigationItems?: Array<{
      items?: Array<{ id?: string }>
      subCategories?: Array<{ items?: Array<{ id?: string }> }>
    }>
  }
  const set = new Set<string>()
  for (const cat of raw.navigationItems ?? []) {
    for (const item of cat.items ?? []) if (item.id) set.add(item.id)
    for (const sub of cat.subCategories ?? []) {
      for (const item of sub.items ?? []) if (item.id) set.add(item.id)
    }
  }
  return set
}

describe('A1 任务智能 2.0：100 条固定问句集与槽位抽取', () => {
  it('问句集恰好 100 条且 ≥40 条带显式槽位/入口断言，全部确定性运行不抛错', () => {
    expect(FIXTURES).toHaveLength(100)
    const explicit = FIXTURES.filter((f) => f.expect)
    expect(explicit.length).toBeGreaterThanOrEqual(40)

    for (const item of FIXTURES) {
      const res = resolveTaskQuery(item.query)
      expect(res.mode, item.id).toBe('deterministic')
      expect(res.slots.rawQuery, item.id).toBe(item.query.trim())
      expect(res.entries.length === 0 || (res.entries.length >= 1 && res.entries.length <= 5), item.id).toBe(true)
      if (res.entries.length > 0) {
        for (const e of res.entries) {
          expect(e.reason.length, `${item.id}/${e.id} 理由不能为空`).toBeGreaterThan(4)
          expect(e.href.startsWith('/site/'), `${item.id}/${e.id} 应为站内详情链接`).toBe(true)
          expect(e.evidenceBadges.length, `${item.id}/${e.id} 必须带证据字段徽标`).toBeGreaterThanOrEqual(4)
        }
      }
    }
  })

  it('逐条校验显式样本的槽位（任务/免费/中文/免注册/平台/地区/人群/无水印）与入口或零结果', () => {
    for (const item of FIXTURES.filter((f) => f.expect)) {
      const ex = item.expect!
      const res = resolveTaskQuery(item.query)
      const s = res.slots
      if (ex.taskDomain) expect(s.taskDomain, `${item.id} taskDomain (${item.query})`).toBe(ex.taskDomain)
      if (ex.free !== undefined) expect(s.free, `${item.id} free (${item.query})`).toBe(ex.free)
      if (ex.chinese !== undefined) expect(s.chinese, `${item.id} chinese (${item.query})`).toBe(ex.chinese)
      if (ex.noLogin !== undefined) expect(s.noLogin, `${item.id} noLogin (${item.query})`).toBe(ex.noLogin)
      if (ex.noWatermark !== undefined) expect(s.noWatermark, `${item.id} noWatermark (${item.query})`).toBe(ex.noWatermark)
      if (ex.region !== undefined) expect(s.region, `${item.id} region (${item.query})`).toBe(ex.region)
      if (ex.audience !== undefined) expect(s.audience, `${item.id} audience (${item.query})`).toBe(ex.audience)
      if (ex.platform) {
        for (const p of ex.platform) {
          expect(s.platform, `${item.id} platform missing ${p} (${item.query})`).toContain(p)
        }
      }
      if (ex.zeroResult) {
        expect(res.entries.length, `${item.id} 应判零结果`).toBe(0)
        expect(res.zeroEngines.length).toBeGreaterThanOrEqual(4)
        for (const must of ['百度', 'Google', 'Bing', '360']) {
          expect(res.zeroEngines.some((e) => e.name.includes(must)), `${item.id} 零结果缺 ${must}`).toBe(true)
        }
      } else {
        expect(res.entries.length, `${item.id} (${item.query}) 应召回真实入口`).toBeGreaterThanOrEqual(1)
      }
    }
  })
})

describe('A1 任务智能 2.0：真实证据、图标实存与零广告红线', () => {
  it('目录中全部 ID 真实存在于 navigation.json，本地图标非空，零广告零假评分', () => {
    const navIds = loadNavIds()
    const adRe = /(赞助|推广|sponsored|竞价排名|联盟返佣|广告位|投放广告)/i
    const fakeRe = /(4\.\d分|5\.0分|5星|10万\+|全网最全|全网第一|最强神器)/i
    expect(TASK_INTEL_CATALOG.length).toBeGreaterThanOrEqual(40)
    const seen = new Set<string>()
    const seenHrefs = new Set<string>()

    for (const site of TASK_INTEL_CATALOG) {
      expect(seen.has(site.id), `重复 id ${site.id}`).toBe(false)
      seen.add(site.id)
      expect(navIds.has(site.id), `虚构或不在 navigation.json 的站点: ${site.id} ${site.title}`).toBe(true)
      // 2026-12-27 slug 化：id 仍是 navigation.json 的 nav- 锚点，href 须直写
      // 生产 slug（旧 nav- id 在生产已 404/靠 301），不再断言 href === /site/<id>。
      expect(site.href, `${site.id} href 须为 /site/<slug>: ${site.href}`).toMatch(
        /^\/site\/[a-z0-9][a-z0-9-]*$/,
      )
      expect(site.href).not.toMatch(/^\/site\/(?:nav-[0-9a-f]+|[0-9a-f-]{36})$/i)
      expect(seenHrefs.has(site.href), `重复 href slug ${site.href}`).toBe(false)
      seenHrefs.add(site.href)
      expect(`${site.title} ${site.summary} ${site.evidence.pricingNote ?? ''}`).not.toMatch(adRe)
      expect(`${site.title} ${site.summary} ${site.evidence.pricingNote ?? ''}`).not.toMatch(fakeRe)
      if (site.icon) {
        expect(site.icon.startsWith('/brand-icons/')).toBe(true)
        const p = resolve(REPO_ROOT, 'apps/web-overlay/public', site.icon.replace(/^\/+/, ''))
        expect(existsSync(p), `图标缺失: ${site.icon}`).toBe(true)
        expect(statSync(p).size, `图标为空: ${site.icon}`).toBeGreaterThan(0)
      }
      // 诚实证据：无依据的 pricing 必须标 unknown，无依据的 noLogin 必须标 unknown
      expect(['free', 'open_source', 'freemium', 'paid', 'unknown']).toContain(site.evidence.pricing)
      expect(['no_login', 'login_required', 'unknown']).toContain(site.evidence.noLogin)
      expect(['zh', 'en', 'unknown']).toContain(site.evidence.chinese)
      expect(['active', 'unverified']).toContain(site.evidence.alive)
    }
  })

  it('未核验项诚实显示「未核验」，付费工具绝不冒充免费', () => {
    const paidCutout = resolveTaskQuery('在线抠图')
    const pixelcut = paidCutout.entries.find((e) => e.title.includes('Pixelcut'))
    if (pixelcut) {
      expect(pixelcut.reason).not.toMatch(/免费可用|完全免费/)
      expect(pixelcut.evidenceBadges.find((b) => b.key === 'free')?.label).toContain('付费')
    }
    const freeCutout = resolveTaskQuery('免费不用注册的中文抠图')
    for (const e of freeCutout.entries) {
      expect(e.evidenceBadges.find((b) => b.key === 'free')?.label).not.toBe('付费')
      const site = TASK_INTEL_CATALOG.find((s) => s.id === e.id)!
      const noLoginLabel = e.evidenceBadges.find((b) => b.key === 'noLogin')?.label ?? ''
      if (site.evidence.noLogin === 'no_login') {
        expect(noLoginLabel).toMatch(/免登录|免注册/)
      } else {
        expect(noLoginLabel).toContain('未核验')
      }
    }
  })
})

describe('A1 任务智能 2.0：AI 护栏降级、追问胶囊与零结果复用', () => {
  it('AI 增强丢弃幻觉站点、拒绝无据“免费/免注册/评分”改写，失败时降级确定性', () => {
    const base = resolveTaskQuery('免费在线抠图')
    const realFirst = base.entries[0]!
    const enhanced = applySafeAiEnhancement({
      result: base,
      aiSuggestion: {
        rewrittenReasons: {
          'fake-site-9999': '全网第一的神器',
          [realFirst.id]: '无证据却声称免注册且评分4.9分',
        },
      },
    })
    expect(enhanced.entries.some((e) => e.id === 'fake-site-9999')).toBe(false)
    expect(enhanced.entries[0]!.reason).toBe(realFirst.reason)
    expect(enhanced.mode).toBe('deterministic')

    const failed = applySafeAiEnhancement({ result: base, aiSuggestion: null, aiError: 'timeout' })
    expect(failed.mode).toBe('deterministic')
    expect(failed.fallbackNote).toContain('降级')
  })

  it('追问胶囊支持一键收窄与重置，并给出换平替入口', () => {
    const base = extractTaskSlots('在线抠图')
    const chips = buildTaskFollowUpChips(base, 4)
    expect(chips.map((c) => c.label)).toEqual(expect.arrayContaining(['只要免费', '要中文', '免注册', '换平替']))
    const narrowed = applyTaskRefinement(base, 'only_free')
    expect(narrowed.free).toBe('free')
    const zh = applyTaskRefinement(narrowed, 'require_zh')
    expect(zh.chinese).toBe(true)
    const reset = applyTaskRefinement(zh, 'reset_constraints')
    expect(reset.free).toBeNull()
    expect(reset.chinese).toBeNull()
  })

  it('零结果多引擎包含百度/Google/Bing/360 且复用 buildZeroResultEngines，不重造 URL', () => {
    const engines = buildTaskZeroEngines('火星修鞋仪器')
    for (const name of ['百度', 'Google', 'Bing', '360']) {
      expect(engines.some((e) => e.name.includes(name))).toBe(true)
    }
    const src = overlayFile('src/lib/task-intel/engine.ts')
    expect(src).toContain('buildZeroResultEngines')
    for (const host of ['baidu.com', 'google.com', 'bing.com']) {
      expect(src).not.toContain(`https://${host}/`)
      expect(src).not.toContain(`https://www.${host}/`)
    }

    const uiSrc = overlayFile('src/components/search/search-palette-task-tab.tsx')
    expect(uiSrc).toContain('ZeroResultActions')
    expect(uiSrc).toContain('WantedActions')
    expect(uiSrc).toContain('rounded-none')
  })

  it('阶段 1+2 彻底收口：劣者 TaskIntelBar 组件与死导出已删，?taskq= 深链转发给顶栏唯一搜索窗', () => {
    const lazySrc = overlayFile('src/components/navigation-content-lazy.tsx')
    expect(lazySrc).not.toContain('TaskIntelBar')
    expect(lazySrc).not.toContain('task-intel-bar')
    expect(existsSync(resolve(REPO_ROOT, 'apps/web-overlay/src/components/task-intel-bar.tsx'))).toBe(false)

    const navSrc = overlayFile('src/components/navigation-content.tsx')
    expect(navSrc).not.toContain('<TaskIntelBar')
    expect(navSrc).toContain("get('taskq')")
    expect(navSrc).toContain('navhub:focus-search')

    const html = renderToString(
      createElement(SearchPaletteTaskTab, {
        query: '',
        onQueryChange: () => {},
        onClosePanel: () => {},
      }),
    )
    expect(html).toContain('data-testid="unified-task-tab-empty"')
    expect(html).toContain('免费不用注册的中文抠图')
    expect(html).toContain('给爸妈办社保')
    expect(html.replace(/零广告/g, '')).not.toMatch(/undefined|NaN|广告|赞助|推广/)
  })
})
