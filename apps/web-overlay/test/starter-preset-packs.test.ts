/**
 * 新手预设包（4 套角色预设）回归测试。
 *
 * 钉住三件事，全部以 navigation.json（基底 d8bf8eaf，14/57/392）为真源：
 *  1. 4 套 JSON 本身合法：pins 恰 6 个且全是目录站、fallback 目标真实存在、
 *     Bento 全部引用目录站（local-ports 占位除外）、搜索 URL 含 {q}、
 *     微文件夹 ≤4 站、可选扩展默认全关；
 *  2. 转换层：12 列无重叠、md/sm 断点正确派生、CustomCategory 与 widget
 *     一一对应、缺失引用安全过滤计数；
 *  3. 套用与回滚：一次提交同时改置顶 + 布局 + 搜索引擎，一次撤销回到
 *     套用前（同页内走 Ctrl+Z 历史；刷新后内存栈已空，走套用前备份恢复；
 *     搜索引擎始终按套用前备份恢复）。
 *
 * 注意：vitest 是 node 环境，测试从 apps/web/test 运行（overlay 镜像）。
 * 运行前须先 `pnpm mirror:web`，否则 @/ 解析到旧镜像。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  APPLIED_STARTER_PRESET_KEY,
  PRESET_SITE_META,
  STARTER_PRESETS,
  STARTER_PRESET_PRE_APPLY_KEY,
  SUPPORTED_DEFAULT_SEARCH_ENGINE_IDS,
  applyStarterPresetPack,
  buildNextHomeDiyConfig,
  buildPresetSearchEngines,
  convertStarterPresetToLayout,
  getAppliedStarterPresetId,
  resolvePresetDefaultSearchEngine,
  rollbackStarterPresetApply,
  toDeclarativeLayoutPack,
  validateStarterPresetPack,
  type StarterPresetPack,
} from '@/lib/modular/starter-preset-packs'
import { validateDeclarativeLayoutPackV2 } from '@/lib/modular/declarative-layout-pack'
import { SEARCH_ENGINE_OPTIONS } from '@/lib/user-settings'
import {
  getCustomSearchEngines,
  matchSearchShortcut,
} from '@/lib/plugins/search-pack-runtime'
import { readLocalUserSettings } from '@/lib/user-settings'
import {
  DEFAULT_CONFIG,
  getHomeDiySnapshot,
  hydrateHomeDiy,
  resetHomeDiySharedState,
} from '@/lib/modular/use-home-diy'
import { flushHomeDiyDiskWrites, undoHomeDiy } from '@/lib/modular/home-diy-storage'
import { isWorkspaceSnapshotProviderAvailable } from '@/lib/modular/preset-safety-bridge'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function loadJson(rel: string): unknown {
  return JSON.parse(overlayFile(rel))
}

interface NavItem {
  id: string
  title: string
  href: string
  icon?: string
}

function loadNavigation(): { ids: Set<string>; byId: Map<string, NavItem> } {
  const nav = loadJson('src/navsphere/content/navigation.json') as {
    navigationItems: Array<{
      subCategories?: Array<{ items?: NavItem[] }>
    }>
  }
  const ids = new Set<string>()
  const byId = new Map<string, NavItem>()
  for (const cat of nav.navigationItems) {
    for (const sub of cat.subCategories || []) {
      for (const item of sub.items || []) {
        ids.add(item.id)
        byId.set(item.id, item)
      }
    }
  }
  return { ids, byId }
}

const PRESET_FILES = [
  'preset-ai-explorer',
  'preset-fullstack-dev',
  'preset-design-creative',
  'preset-office-pro',
] as const

function loadPresets(): StarterPresetPack[] {
  return PRESET_FILES.map(
    (name) =>
      loadJson(`src/lib/modular/starter-presets/${name}.json`) as StarterPresetPack,
  )
}

describe('新手预设包 JSON：4 套全过 Schema 与目录核对', () => {
  it('4 套 id / scene 唯一且与 TS 入口的 STARTER_PRESETS 一致', () => {
    const fromDisk = loadPresets()
    expect(fromDisk.map((p) => p.id)).toEqual([
      'preset-ai-explorer',
      'preset-fullstack-dev',
      'preset-design-creative',
      'preset-office-pro',
    ])
    expect(STARTER_PRESETS.map((p) => p.id)).toEqual(fromDisk.map((p) => p.id))
    expect(new Set(fromDisk.map((p) => p.scene)).size).toBe(4)
  })

  it.each(PRESET_FILES)('%s：pins 恰 6 个且全是 navigation.json 已收录站', (name) => {
    const { ids } = loadNavigation()
    const pack = loadJson(
      `src/lib/modular/starter-presets/${name}.json`,
    ) as StarterPresetPack
    const res = validateStarterPresetPack(pack, ids)
    if (!res.ok) expect(`校验失败：${res.errors.join('；')}`).toBe('')
    expect(res.ok).toBe(true)
    expect(pack.pins).toHaveLength(6)
    for (const pin of pack.pins) expect(ids.has(pin)).toBe(true)
  })

  it.each(PRESET_FILES)('%s：fallback 目标真实存在；Bento 引用全是目录站', (name) => {
    const { ids } = loadNavigation()
    const pack = loadJson(
      `src/lib/modular/starter-presets/${name}.json`,
    ) as StarterPresetPack
    for (const target of Object.values(pack.pinFallbacks)) expect(ids.has(target)).toBe(true)
    for (const widget of pack.bentoGrid.widgets) {
      if (widget.type === 'local-ports') {
        expect(widget.items).toEqual(['local-3000', 'local-5173'])
        continue
      }
      for (const siteId of widget.items) expect(ids.has(siteId)).toBe(true)
      if (widget.type === 'micro-folder') expect(widget.items.length).toBeLessThanOrEqual(4)
    }
  })

  it.each(PRESET_FILES)('%s：搜索 URL 含 {q} 且为 http(s) 或站内 /search；可选扩展默认全关', (name) => {
    const pack = loadJson(
      `src/lib/modular/starter-presets/${name}.json`,
    ) as StarterPresetPack
    for (const sc of pack.searchEngines.shortcuts) {
      expect(sc.url).toContain('{q}')
      expect(sc.url.startsWith('https://') || sc.url === '/search?q={q}').toBe(true)
      expect(sc.prefix.startsWith('!')).toBe(false)
    }
    for (const addon of pack.optionalAddons) expect(addon.enabled).toBe(false)
  })

  it('PRESET_SITE_META 与 navigation.json 逐项一致（标题与 href）', () => {
    const { byId } = loadNavigation()
    for (const [siteId, meta] of Object.entries(PRESET_SITE_META)) {
      const navItem = byId.get(siteId)
      expect(navItem, `PRESET_SITE_META 里的 ${siteId} 不在目录里`).toBeDefined()
      expect(meta.title).toBe(navItem!.title)
      expect(meta.href).toBe(navItem!.href)
    }
    // 每个预设引用的目录站都必须在元数据表里（否则运行期解析不到标题/链接）
    for (const pack of loadPresets()) {
      const used = new Set([...pack.pins, ...pack.bentoGrid.widgets.flatMap((w) => w.items)])
      for (const siteId of used) {
        if (siteId.startsWith('local-')) continue
        expect(PRESET_SITE_META[siteId], `${pack.id} 引用的 ${siteId} 缺元数据`).toBeDefined()
      }
    }
  })

  it('默认引擎映射口径与 user-settings.ts 的 SearchEngineId 同步', () => {
    expect(new Set(SEARCH_ENGINE_OPTIONS.map((o) => o.value))).toEqual(
      SUPPORTED_DEFAULT_SEARCH_ENGINE_IDS,
    )
  })

  it('默认引擎映射：AI=perplexity、研发=google、设计=不动、办公=bing（互备）', () => {
    const byId = new Map(loadPresets().map((p) => [p.id, p]))
    expect(resolvePresetDefaultSearchEngine(byId.get('preset-ai-explorer')!).engineToSet).toBe(
      'perplexity',
    )
    expect(resolvePresetDefaultSearchEngine(byId.get('preset-fullstack-dev')!).engineToSet).toBe(
      'google',
    )
    // 设计：pinterest 不在 SearchEngineId 里，fallback 又是 internal → 不动用户默认
    expect(
      resolvePresetDefaultSearchEngine(byId.get('preset-design-creative')!).engineToSet,
    ).toBeNull()
    // 办公：metaso 不在 SearchEngineId 里，按规格互备落到 bing
    expect(resolvePresetDefaultSearchEngine(byId.get('preset-office-pro')!).engineToSet).toBe(
      'bing',
    )
  })
})

describe('转换层：Bento → WorkspaceLayoutV2 + CustomCategory', () => {
  it.each(PRESET_FILES)('%s：lg 12 列无重叠；md/sm 正确派生；分类与 widget 一一对应', (name) => {
    const pack = loadPresets().find((p) => p.id === name)!
    const converted = convertStarterPresetToLayout(pack, { createdAt: 1700000000000 })
    expect(converted.ignoredMissingSiteCount).toBe(0)
    expect(converted.droppedWidgetIds).toEqual([])
    expect(converted.appliedPinIds).toHaveLength(6)

    const lg = converted.layout.breakpoints.lg
    expect(converted.layout.version).toBe(2)
    expect(converted.layout.gridConfig.columns).toBe(12)
    expect(lg.length).toBe(pack.bentoGrid.widgets.length)
    // 无重叠：任意两区块矩形不相交
    for (let i = 0; i < lg.length; i += 1) {
      for (let j = i + 1; j < lg.length; j += 1) {
        const a = lg[i]
        const b = lg[j]
        const overlap =
          a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
        expect(overlap, `区块 ${a.id} 与 ${b.id} 重叠`).toBe(false)
      }
      expect(lg[i].x + lg[i].w).toBeLessThanOrEqual(12)
      expect(lg[i].type).toBe('custom_group')
      expect(lg[i].minW).toBeLessThanOrEqual(lg[i].w)
    }
    // 尺寸映射：1x1→3列、2x1→6列、2x2→6列
    for (const block of lg) {
      const widget = pack.bentoGrid.widgets.find((w) => block.id.endsWith(`--${w.id}`))!
      expect(block.w).toBe(widget.size === '1x1' ? 3 : 6)
      expect(block.h).toBe(widget.size === '1x1' ? 3 : widget.size === '2x1' ? 4 : 6)
    }
    // md 8 列、sm 4 列派生后同样无重叠且不出界
    for (const bp of ['md', 'sm'] as const) {
      const cols = bp === 'md' ? 8 : 4
      const list = converted.layout.breakpoints[bp]
      expect(list.length).toBe(lg.length)
      for (const b of list) expect(b.x + b.w).toBeLessThanOrEqual(cols)
    }
    // CustomCategory 与 widget 一一对应，items 与 itemOrder 展平一致
    expect(converted.customCategories.map((c) => c.id).sort()).toEqual(
      converted.appliedBlockIds.slice().sort(),
    )
    for (const blockId of converted.appliedBlockIds) {
      const ov = converted.blockOverrides[blockId]
      const cat = converted.customCategories.find((c) => c.id === blockId)!
      const flat = (ov.itemOrder || []).flatMap((n) =>
        n.kind === 'site' ? [n.siteId] : n.siteIds,
      )
      expect(flat).toEqual(cat.items.map((i) => i.id))
      expect(ov.siteOrder).toEqual(flat)
    }
  })

  it('缺失引用安全过滤并计数，不编假站', () => {
    const pack = loadPresets().find((p) => p.id === 'preset-ai-explorer')!
    const broken: StarterPresetPack = {
      ...pack,
      pins: [...pack.pins.slice(0, 5), 'nav-does-not-exist'],
      bentoGrid: {
        columns: 12,
        widgets: [
          ...pack.bentoGrid.widgets,
          {
            id: 'ghost',
            size: '1x1',
            type: 'list',
            title: '不存在的站',
            items: ['nav-does-not-exist'],
          },
        ],
      },
    }
    const converted = convertStarterPresetToLayout(broken, { createdAt: 1700000000000 })
    expect(converted.ignoredMissingSiteIds).toContain('nav-does-not-exist')
    expect(converted.ignoredMissingSiteCount).toBeGreaterThanOrEqual(2)
    expect(converted.droppedWidgetIds).toContain('ghost')
    expect(converted.appliedPinIds).toHaveLength(5)
  })

  it('转出的标准布局包能通过 DeclarativeLayoutPackV2 严格校验', () => {
    for (const pack of loadPresets()) {
      const layoutPack = toDeclarativeLayoutPack(pack, { createdAt: 1700000000000 })
      const res = validateDeclarativeLayoutPackV2(layoutPack)
      expect(res.ok, `${pack.id} 的布局包校验失败：${JSON.stringify(res)}`).toBe(true)
      if (res.ok) {
        expect(res.pack.layout.breakpoints.lg.length).toBe(pack.bentoGrid.widgets.length)
      }
    }
  })

  it('直达前缀注册时补 ! 且 nav 按当前域名补全，命中即直达', () => {
    const pack = loadPresets().find((p) => p.id === 'preset-ai-explorer')!
    const engines = buildPresetSearchEngines(pack, 'https://www.shanyanghu.com')
    expect(engines.every((e) => e.prefix.startsWith('!'))).toBe(true)
    expect(engines.every((e) => e.searchUrl.includes('{q}'))).toBe(true)
    const nav = engines.find((e) => e.prefix === '!nav')!
    expect(nav.searchUrl).toBe('https://www.shanyanghu.com/search?q={q}')
    const hit = matchSearchShortcut('!hf diffusion models', engines)
    expect(hit.matched).toBe(true)
    expect(hit.directUrl).toBe('https://huggingface.co/search/full-text?q=diffusion%20models')
  })
})

/* ------------------------------------------------------------------ *
 * 套用与回滚：fake window（沿用 home-diy-store.test.ts 的脚手架形状）
 * ------------------------------------------------------------------ */

interface FakeBrowser {
  get: (key: string) => string | null
}

function installBrowser(): FakeBrowser {
  const store = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => store.clear(),
    get length() {
      return store.size
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
  }
  const windowStub = {
    localStorage,
    sessionStorage: { getItem: () => null, setItem: () => {} },
    dispatchEvent: () => true,
    location: {
      hash: '',
      pathname: '/custom',
      search: '',
      origin: 'https://www.shanyanghu.com',
      href: 'https://www.shanyanghu.com/custom',
    },
    history: { replaceState: () => {} },
  }
  ;(globalThis as unknown as { window: unknown }).window = windowStub
  // search-pack-runtime 与 user-settings 有的读裸 localStorage、有的读
  // window.localStorage；真浏览器里两者是同一个对象，fake 里也要对齐。
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = localStorage
  if (typeof (globalThis as unknown as { CustomEvent?: unknown }).CustomEvent === 'undefined') {
    ;(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class CustomEventStub {
      type: string
      detail: unknown
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type
        this.detail = init?.detail
      }
    }
  }
  return { get: (key: string) => (store.has(key) ? (store.get(key) as string) : null) }
}

function uninstallBrowser() {
  delete (globalThis as unknown as { window?: unknown }).window
  delete (globalThis as unknown as { localStorage?: unknown }).localStorage
}

let browser: FakeBrowser

beforeEach(() => {
  resetHomeDiySharedState()
  browser = installBrowser()
  hydrateHomeDiy()
})

afterEach(() => {
  resetHomeDiySharedState()
  uninstallBrowser()
})

describe('一键套用与回滚（fake window）', () => {
  it.each(PRESET_FILES)('%s：套用后置顶 6 个 + 布局 + 搜索生效；回滚一次回到套用前', (name) => {
    // 安全线未落盘：桥接返回 null，回滚走基线（本测试即测这一层）
    expect(isWorkspaceSnapshotProviderAvailable()).toBe(false)

    const pack = loadPresets().find((p) => p.id === name)!
    const beforePins = getHomeDiySnapshot().config.speedDialPinnedIds || []
    expect(beforePins).toEqual([])

    const res = applyStarterPresetPack(pack)
    expect(res.ok).toBe(true)
    expect(res.snapshotId).toBeNull()
    expect(res.snapshotBacked).toBe(false)
    expect(res.appliedPinIds).toEqual(pack.pins)
    expect(res.appliedBlockIds).toHaveLength(pack.bentoGrid.widgets.length)

    const after = getHomeDiySnapshot().config
    expect(after.speedDialPinnedIds).toEqual(pack.pins)
    expect(after.speedDialEnabled).toBe(true)
    expect(after.workspaceLayoutV2?.version).toBe(2)
    expect(after.workspaceLayoutV2?.breakpoints.lg.length).toBe(pack.bentoGrid.widgets.length)
    expect(after.customCategories.map((c) => c.id).sort()).toEqual(
      res.appliedBlockIds.slice().sort(),
    )
    expect(getAppliedStarterPresetId()).toBe(pack.id)
    expect(browser.get(APPLIED_STARTER_PRESET_KEY)).toBe(pack.id)

    // 搜索引擎：直达前缀已注册（带 !），默认引擎按映射落盘
    const engines = getCustomSearchEngines()
    expect(engines.length).toBeGreaterThanOrEqual(pack.searchEngines.shortcuts.length)
    expect(engines.every((e) => e.prefix.startsWith('!'))).toBe(true)
    const expectedDefault =
      name === 'preset-ai-explorer'
        ? 'perplexity'
        : name === 'preset-fullstack-dev'
          ? 'google'
          : name === 'preset-design-creative'
            ? 'internal'
            : 'bing'
    expect(readLocalUserSettings().defaultSearchEngine).toBe(expectedDefault)

    // 回滚一次：布局与置顶回到套用前，搜索引擎恢复套用前备份
    const back = rollbackStarterPresetApply(pack, res.snapshotId)
    expect(back.ok).toBe(true)
    expect(back.method).toBe('history')
    const restored = getHomeDiySnapshot().config
    expect(restored.speedDialPinnedIds).toEqual([])
    expect(restored.customCategories).toEqual([])
    expect(restored.workspaceLayoutV2).toBeUndefined()
    expect(getCustomSearchEngines()).toEqual([])
    expect(readLocalUserSettings().defaultSearchEngine).toBe('internal')
    expect(getAppliedStarterPresetId()).toBeNull()
    expect(browser.get(STARTER_PRESET_PRE_APPLY_KEY)).toBeNull()
  })

  it('连套两套：后一套清掉前一套的 preset-* 自定义分类，只留新一套', () => {
    const ai = loadPresets().find((p) => p.id === 'preset-ai-explorer')!
    const dev = loadPresets().find((p) => p.id === 'preset-fullstack-dev')!
    const first = applyStarterPresetPack(ai)
    expect(first.ok).toBe(true)
    const second = applyStarterPresetPack(dev)
    expect(second.ok).toBe(true)
    const config = getHomeDiySnapshot().config
    expect(config.speedDialPinnedIds).toEqual(dev.pins)
    expect(config.categoryOrder).toEqual(second.appliedBlockIds)
    expect(config.customCategories.every((c) => c.id.startsWith('preset-fullstack-dev--'))).toBe(
      true,
    )
    // 再回滚一次只撤销最近一次套用（回到 AI 那套），已套用标记跟随恢复后的布局
    const back = rollbackStarterPresetApply(dev, second.snapshotId)
    expect(back.ok).toBe(true)
    expect(getHomeDiySnapshot().config.speedDialPinnedIds).toEqual(ai.pins)
    expect(getAppliedStarterPresetId()).toBe('preset-ai-explorer')
  })

  it('刷新后回滚仍生效：内存撤销栈已空时走套用前备份恢复', () => {
    const pack = loadPresets().find((p) => p.id === 'preset-ai-explorer')!
    const res = applyStarterPresetPack(pack)
    expect(res.ok).toBe(true)
    // 先把防抖的磁盘写刷盘（真实浏览器里定时器/beforeunload 会刷），
    // 再模拟整页刷新：共享态重置后从 localStorage 重新 hydrate，撤销栈重建为空
    flushHomeDiyDiskWrites()
    resetHomeDiySharedState()
    hydrateHomeDiy()
    expect(getHomeDiySnapshot().config.speedDialPinnedIds).toEqual(pack.pins)
    expect(undoHomeDiy()).toBeNull()
    // 回滚必须走备份路径且恢复到套用前
    const back = rollbackStarterPresetApply(pack, res.snapshotId)
    expect(back.ok).toBe(true)
    expect(back.method).toBe('backup')
    const restored = getHomeDiySnapshot().config
    expect(restored.speedDialPinnedIds).toEqual([])
    expect(restored.customCategories).toEqual([])
    expect(restored.workspaceLayoutV2).toBeUndefined()
    expect(getCustomSearchEngines()).toEqual([])
    expect(readLocalUserSettings().defaultSearchEngine).toBe('internal')
    expect(getAppliedStarterPresetId()).toBeNull()
    expect(browser.get(STARTER_PRESET_PRE_APPLY_KEY)).toBeNull()
  })

  it('buildNextHomeDiyConfig 是纯构造：不改旧配置对象', () => {
    const pack = loadPresets().find((p) => p.id === 'preset-office-pro')!
    const prev = getHomeDiySnapshot().config
    const built = buildNextHomeDiyConfig(prev, pack)
    expect(built.config).not.toBe(prev)
    expect(prev.speedDialPinnedIds).toEqual([])
    expect(prev.customCategories).toEqual([])
    expect(built.config.speedDialPinnedIds).toEqual(pack.pins)
    expect(built.config.categoryOrder).toEqual(built.appliedBlockIds)
    expect(DEFAULT_CONFIG.speedDialPinnedIds).toEqual([])
  })
})
