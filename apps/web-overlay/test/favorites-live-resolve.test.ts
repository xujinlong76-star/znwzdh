import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import {
  buildLiveIndex,
  dismissMovedNoticeAliases,
  findMovedFavorites,
  flattenNavigationItems,
  MOVED_NOTICE_DISMISSED_KEY,
  readDismissedMovedNoticeAliases,
  resolveFavorite,
  resolveFavorites,
  resolveMovedSiteId,
  resolveMovedSiteIdById,
  type FavoriteDisplayFields,
  type LiveSiteEntry,
} from '../src/lib/favorites-live-resolve'
import { parseUniversalBookmarks } from '../src/lib/favorites-export-import'

/**
 * 收藏快照 live 回填（渲染时，不写盘）。
 * 回归重点：旧收藏在条目改链/改名后仍指向旧值；回填只覆盖展示字段，
 * 查不到就原样返回，自定义链接与最近使用绝不碰。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayJson(rel: string): unknown {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return JSON.parse(readFileSync(hit, 'utf8')) as unknown
}

const PIXLR_ENTRY: LiveSiteEntry = {
  id: 'nav-6f5f8bed5bfb',
  title: 'Pixlr Remove BG',
  href: 'https://pixlr.com/remove-background',
  icon: 'https://pixlr.com/favicon.ico',
  description: '免费在线 AI 抠图去背景',
}

const OTHER_ENTRY: LiveSiteEntry = {
  id: 'nav-other',
  title: '某站新名',
  href: 'https://example.com/new',
  icon: 'https://example.com/favicon.ico',
  description: '新描述',
}

const NO_ICON_ENTRY: LiveSiteEntry = {
  id: 'nav-no-icon',
  title: '无图标站',
  href: 'https://noicon.example.com/',
}

const INDEX = buildLiveIndex([PIXLR_ENTRY, OTHER_ENTRY, NO_ICON_ENTRY])

const fav = (over: Partial<FavoriteDisplayFields> & { siteId: string }): FavoriteDisplayFields => ({
  title: '旧标题',
  href: 'https://old.example.com/',
  icon: 'https://old.example.com/favicon.ico',
  description: '旧描述',
  ...over,
})

const OLD_REMOVE_BG = (): FavoriteDisplayFields =>
  fav({
    siteId: 'nav-03b44480b539',
    title: 'Remove.bg',
    href: 'https://www.remove.bg',
    icon: 'https://remove.bg/favicon.ico',
    description: 'AI 一键抠图去背景',
    note: '抠图备用',
    tags: ['设计'],
    folderId: 'folder-1',
    createdAt: 1700000000000,
  } as FavoriteDisplayFields & { note: string; tags: string[]; folderId: string; createdAt: number })

describe('flattenNavigationItems', () => {
  it('展平 navigationItems → subCategories → items 三层', () => {
    const entries = flattenNavigationItems({
      navigationItems: [
        {
          id: 'reg-a',
          title: '分类 A',
          subCategories: [
            { id: 'sub-a', items: [PIXLR_ENTRY, OTHER_ENTRY] },
            { id: 'sub-b', items: [NO_ICON_ENTRY] },
          ],
        },
      ],
    })
    expect(entries.map((e) => e.id)).toEqual(['nav-6f5f8bed5bfb', 'nav-other', 'nav-no-icon'])
  })

  it('兼容平铺数组与 { items } 包裹', () => {
    expect(flattenNavigationItems([PIXLR_ENTRY]).map((e) => e.id)).toEqual(['nav-6f5f8bed5bfb'])
    expect(flattenNavigationItems({ items: [OTHER_ENTRY] }).map((e) => e.id)).toEqual(['nav-other'])
  })

  it('跳过 enabled=false 与缺 id/title/href 的条目，同 id 只留第一条', () => {
    const entries = flattenNavigationItems({
      navigationItems: [
        {
          subCategories: [
            {
              items: [
                { ...OTHER_ENTRY, enabled: false },
                { id: 'bad', title: '缺链接' },
                PIXLR_ENTRY,
                { ...PIXLR_ENTRY, title: '重复 id 改名版' },
              ],
            },
          ],
        },
      ],
    })
    expect(entries).toEqual([PIXLR_ENTRY])
  })
})

describe('resolveFavorite', () => {
  it('siteId 命中：旧快照换成 live 标题/链接/图标/描述，用户字段原样保留', () => {
    const old = OLD_REMOVE_BG()
    const resolved = resolveFavorite(old, INDEX)
    expect(resolved).toMatchObject({
      siteId: 'nav-03b44480b539',
      title: 'Pixlr Remove BG',
      href: 'https://pixlr.com/remove-background',
      icon: 'https://pixlr.com/favicon.ico',
      description: '免费在线 AI 抠图去背景',
      note: '抠图备用',
      tags: ['设计'],
      folderId: 'folder-1',
      createdAt: 1700000000000,
    })
    expect(resolved).not.toBe(old)
  })

  it('别名命中：浏览器导入的 bm-* 收藏按旧 href 指纹找到新条目', () => {
    const imported = fav({
      siteId: 'bm-12345678-16',
      title: 'Remove.bg',
      href: 'https://www.remove.bg',
      icon: 'https://remove.bg/favicon.ico',
    })
    expect(resolveFavorite(imported, INDEX).href).toBe('https://pixlr.com/remove-background')
  })

  it('别名命中容忍 www/尾斜杠/追踪参数等 href 变体', () => {
    for (const href of [
      'https://remove.bg/',
      'http://www.remove.bg',
      'https://www.remove.bg/?utm_source=nav',
    ]) {
      const imported = fav({ siteId: 'bm-999-16', title: 'Remove.bg', href })
      expect(resolveFavorite(imported, INDEX).href).toBe(
        'https://pixlr.com/remove-background',
      )
    }
  })

  it('自定义链接 custom_site_* 绝不回填，哪怕 href 是已下线域名', () => {
    const custom = fav({
      siteId: 'custom_site_1700000000000_ab12',
      title: '我自己的抠图',
      href: 'https://www.remove.bg',
    })
    expect(resolveFavorite(custom, INDEX)).toBe(custom)
  })

  it('live 查不到：原样返回同一对象，不删不改', () => {
    const gone = fav({ siteId: 'nav-gone', title: '已下架站', href: 'https://gone.example.com/' })
    expect(resolveFavorite(gone, INDEX)).toBe(gone)
  })

  it('索引为空（未加载/拉取失败/离线）：原样返回同一对象', () => {
    const old = OLD_REMOVE_BG()
    expect(resolveFavorite(old, null)).toBe(old)
  })

  it('live 条目缺图标/描述时保留快照值，不洗成 undefined', () => {
    const old = fav({
      siteId: 'nav-no-icon',
      title: '旧名',
      href: 'https://old.example.com/',
      icon: 'https://old.example.com/favicon.ico',
      description: '旧描述',
    })
    expect(resolveFavorite(old, INDEX)).toMatchObject({
      title: '无图标站',
      href: 'https://noicon.example.com/',
      icon: 'https://old.example.com/favicon.ico',
      description: '旧描述',
    })
  })

  it('快照已是 live 值：返回同一对象，不产生新引用', () => {
    const current = fav({
      siteId: 'nav-6f5f8bed5bfb',
      title: 'Pixlr Remove BG',
      href: 'https://pixlr.com/remove-background',
      icon: 'https://pixlr.com/favicon.ico',
      description: PIXLR_ENTRY.description,
    })
    expect(resolveFavorite(current, INDEX)).toBe(current)
  })
})

describe('resolveFavorites', () => {
  it('混合列表：变的换新引用，不变的保持原引用', () => {
    const old = OLD_REMOVE_BG()
    const gone = fav({ siteId: 'nav-gone', title: '已下架站', href: 'https://gone.example.com/' })
    const out = resolveFavorites([old, gone], INDEX)
    expect(out[0]).not.toBe(old)
    expect(out[0]?.href).toBe('https://pixlr.com/remove-background')
    expect(out[1]).toBe(gone)
  })

  it('索引为空或列表为空：返回原数组引用，不触发下游重算', () => {
    const list = [OLD_REMOVE_BG()]
    expect(resolveFavorites(list, null)).toBe(list)
    expect(resolveFavorites([], INDEX)).toEqual([])
  })
})

describe('真实 navigation.json 端到端（本基底 1649 站）', () => {
  it('旧 Remove.bg 收藏按真实数据解析到 Pixlr', () => {
    const nav = overlayJson('src/navsphere/content/navigation.json')
    const entries = flattenNavigationItems(nav)
    expect(entries.length).toBe(1649)
    const index = buildLiveIndex(entries)
    const resolved = resolveFavorite(OLD_REMOVE_BG(), index)
    expect(resolved).toMatchObject({
      title: 'Pixlr Remove BG',
      href: 'https://pixlr.com/remove-background',
      icon: 'https://pixlr.com/favicon.ico',
    })
    expect(resolved.description).toBe('免费在线 AI 抠图去背景')
  })
})

/**
 * 别名归一后条目的渲染（W8 §4 测试 9，05:22 轮 W7）。
 * 归一产物（新 siteId + 旧 href）经 resolveFavorites 显示为 Pixlr；
 * live 索引为空时原样返回旧 href（离线降级回归，不静默改写、不删除）。
 */
describe('归一后条目经 resolveFavorites 显示（W8 §4 9）', () => {
  const normalizedFromParse = () => {
    const json = JSON.stringify({
      version: 1,
      items: [
        {
          siteId: 'bm-1a2b3c4d-10',
          title: 'Remove.bg',
          href: 'https://remove.bg',
          description: 'AI 一键抠图去背景',
          note: '抠图备用',
          tags: ['设计'],
        },
      ],
    })
    const parsed = parseUniversalBookmarks(json)
    expect(parsed.ok).toBe(true)
    expect(parsed.items).toHaveLength(1)
    // 解析层已归一：siteId 是新导航 id，href 仍是旧文件值。
    expect(parsed.items[0]!.siteId).toBe('nav-6f5f8bed5bfb')
    expect(parsed.items[0]!.href).toBe('https://remove.bg/')
    return parsed.items
  }

  it('9：归一后条目经 resolveFavorites 显示为 Pixlr，siteId 不变、用户字段保留', () => {
    const items = normalizedFromParse()
    const out = resolveFavorites(items, INDEX)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      siteId: 'nav-6f5f8bed5bfb',
      title: 'Pixlr Remove BG',
      href: 'https://pixlr.com/remove-background',
      icon: 'https://pixlr.com/favicon.ico',
      note: '抠图备用',
      tags: ['设计'],
    })
    expect(out[0]!.description).toBe('免费在线 AI 抠图去背景')
    expect(out[0]).not.toBe(items[0])
  })

  it('9-离线降级：live 索引为空 Map 时原样返回旧 href，不改写不删除', () => {
    const items = normalizedFromParse()
    const out = resolveFavorites(items, new Map())
    expect(out).toBe(items)
    expect(out[0]).toMatchObject({ siteId: 'nav-6f5f8bed5bfb', href: 'https://remove.bg/' })
  })

  it('9-离线降级：live 索引为 null（未加载/拉取失败）时原样返回旧 href', () => {
    const items = normalizedFromParse()
    const out = resolveFavorites(items, null)
    expect(out).toBe(items)
    expect(out[0]).toMatchObject({ siteId: 'nav-6f5f8bed5bfb', href: 'https://remove.bg/' })
  })
})

describe('resolveMovedSiteIdById（下线迁移 id 归一）', () => {
  it('旧 remove.bg id 归一到 Pixlr', () => {
    expect(resolveMovedSiteIdById('nav-03b44480b539')).toBe('nav-6f5f8bed5bfb')
  })

  it('未迁移的 id 原样返回', () => {
    expect(resolveMovedSiteIdById('nav-6f5f8bed5bfb')).toBe('nav-6f5f8bed5bfb')
    expect(resolveMovedSiteIdById('nav-other')).toBe('nav-other')
    expect(resolveMovedSiteIdById('')).toBe('')
  })
})

/**
 * F5：子路径 host-only 回退（2026-11-30 18:22 轮）。
 * 目录条目以 host 标识服务：同一服务的子路径/语言页/非追踪 query 一律
 * 归一到根条目；回退只认完整 host，绝不 substring。
 */
describe('resolveMovedSiteId（host-only 回退）', () => {
  it('根路径回归：精确命中不变', () => {
    expect(resolveMovedSiteId('https://remove.bg')).toBe('nav-6f5f8bed5bfb')
    expect(resolveMovedSiteId('https://www.remove.bg/')).toBe('nav-6f5f8bed5bfb')
    expect(resolveMovedSiteId('http://www.remove.bg')).toBe('nav-6f5f8bed5bfb')
  })

  it('子路径：工具页归一到 Pixlr', () => {
    expect(resolveMovedSiteId('https://www.remove.bg/remove-background')).toBe('nav-6f5f8bed5bfb')
    expect(resolveMovedSiteId('https://remove.bg/remove-background/')).toBe('nav-6f5f8bed5bfb')
  })

  it('语言页与非追踪 query：同属同一服务，归一到 Pixlr', () => {
    expect(resolveMovedSiteId('https://remove.bg/zh')).toBe('nav-6f5f8bed5bfb')
    expect(resolveMovedSiteId('https://remove.bg/?lang=zh')).toBe('nav-6f5f8bed5bfb')
    expect(resolveMovedSiteId('https://remove.bg/pricing')).toBe('nav-6f5f8bed5bfb')
  })

  it('后缀 host 不误伤：完整 host 相等才命中', () => {
    expect(resolveMovedSiteId('https://remove.bg.evil.com/remove-background')).toBeUndefined()
    expect(resolveMovedSiteId('https://notremove.bg/')).toBeUndefined()
    expect(resolveMovedSiteId('https://sub.remove.bg/')).toBeUndefined()
    expect(resolveMovedSiteId('https://example.com/')).toBeUndefined()
  })

  it('空串与非法 URL 返回 undefined', () => {
    expect(resolveMovedSiteId('')).toBeUndefined()
    expect(resolveMovedSiteId('not a url')).toBeUndefined()
  })

  it('原型链 host 不误命中：constructor/__proto__ 返回 undefined 而非函数/Object', () => {
    expect(resolveMovedSiteId('https://constructor/')).toBeUndefined()
    expect(resolveMovedSiteId('https://constructor/tool')).toBeUndefined()
    expect(resolveMovedSiteId('https://__proto__/')).toBeUndefined()
    expect(resolveMovedSiteId('https://__proto__/tool')).toBeUndefined()
  })

  it('导入原型链 host 书签：siteId 为生成字符串，不被写成非字符串', () => {
    const json = JSON.stringify({
      version: 1,
      items: [{ siteId: 'bm-ctor-10', title: 'Constructor', href: 'https://constructor/' }],
    })
    const parsed = parseUniversalBookmarks(json)
    expect(parsed.ok).toBe(true)
    expect(parsed.items).toHaveLength(1)
    expect(typeof parsed.items[0]!.siteId).toBe('string')
    expect(parsed.items[0]!.siteId).not.toBe('')
  })
})

describe('resolveFavorite 子路径归一（F5）', () => {
  it('浏览器导入的 bm-* 子页收藏按 host 回退显示为 Pixlr', () => {
    for (const href of [
      'https://www.remove.bg/remove-background',
      'https://remove.bg/zh',
      'https://remove.bg/?lang=zh',
    ]) {
      const imported = fav({ siteId: 'bm-777-16', title: 'Remove.bg', href })
      expect(resolveFavorite(imported, INDEX).href).toBe('https://pixlr.com/remove-background')
    }
  })

  it('自定义链接 custom_site_* 的子路径仍豁免，不回填', () => {
    const custom = fav({
      siteId: 'custom_site_1700000000000_ab12',
      title: '我自己的抠图',
      href: 'https://www.remove.bg/remove-background',
    })
    expect(resolveFavorite(custom, INDEX)).toBe(custom)
  })
})

describe('parseUniversalBookmarks 子路径归一（F5）', () => {
  it('浏览器导入的 remove.bg 子页书签按 host 回退归一到 Pixlr，href 保持原值', () => {
    const json = JSON.stringify({
      version: 1,
      items: [
        { siteId: 'bm-aaa-10', title: 'Remove BG 工具页', href: 'https://www.remove.bg/remove-background' },
        { siteId: 'bm-bbb-10', title: 'Remove BG 中文页', href: 'https://remove.bg/zh' },
        { siteId: 'bm-ccc-10', title: 'Remove BG 语言参数', href: 'https://remove.bg/?lang=zh' },
      ],
    })
    const parsed = parseUniversalBookmarks(json)
    expect(parsed.ok).toBe(true)
    expect(parsed.items).toHaveLength(3)
    for (const item of parsed.items) expect(item.siteId).toBe('nav-6f5f8bed5bfb')
    expect(parsed.items[0]!.href).toContain('/remove-background')
    expect(parsed.items[1]!.href).toContain('/zh')
  })
})

/**
 * S1 收藏页已迁移弱提示（2026-12-01 16:22 轮 W7）。
 * 触发须同时满足：live 索引就绪、当前可见视图里有已迁移行、目标在索引中、
 * 回填后 title/href 确实不同；自定义链接排除。
 */
describe('findMovedFavorites（S1 弱提示触发判定）', () => {
  it('id 归一：旧 remove.bg id 行命中，目标 Pixlr，别名键为旧 id', () => {
    const old = OLD_REMOVE_BG()
    const moved = findMovedFavorites([old], INDEX)
    expect(moved).toHaveLength(1)
    expect(moved[0]).toMatchObject({
      targetId: 'nav-6f5f8bed5bfb',
      aliasKey: 'id:nav-03b44480b539',
    })
    expect(moved[0]!.favorite).toBe(old)
  })

  it('href 归一：浏览器导入的 bm-* 行按旧 href 命中，别名键为别名表键', () => {
    const imported = fav({ siteId: 'bm-12345678-16', title: 'Remove.bg', href: 'https://www.remove.bg' })
    const moved = findMovedFavorites([imported], INDEX)
    expect(moved).toHaveLength(1)
    expect(moved[0]).toMatchObject({ targetId: 'nav-6f5f8bed5bfb', aliasKey: 'href:remove.bg' })
  })

  it('href 子路径同样命中（host-only 回退）', () => {
    const imported = fav({ siteId: 'bm-777-16', title: 'Remove.bg', href: 'https://remove.bg/remove-background' })
    expect(findMovedFavorites([imported], INDEX)).toHaveLength(1)
  })

  it('自定义链接 custom_site_* 排除，哪怕 href 是已下线域名', () => {
    const custom = fav({
      siteId: 'custom_site_1700000000000_ab12',
      title: '我自己的抠图',
      href: 'https://www.remove.bg',
    })
    expect(findMovedFavorites([custom], INDEX)).toEqual([])
  })

  it('索引未就绪（null）：返回空，横幅隐藏但不记为已关闭', () => {
    expect(findMovedFavorites([OLD_REMOVE_BG()], null)).toEqual([])
  })

  it('目标 id 不在索引中：不提示（不说“已为你更新”的假话）', () => {
    const indexWithoutPixlr = buildLiveIndex([OTHER_ENTRY, NO_ICON_ENTRY])
    expect(findMovedFavorites([OLD_REMOVE_BG()], indexWithoutPixlr)).toEqual([])
  })

  it('快照已是新值（title/href 与 live 一致）：不提示，用户看不到变化', () => {
    const alreadyNew = fav({
      siteId: 'nav-03b44480b539',
      title: 'Pixlr Remove BG',
      href: 'https://pixlr.com/remove-background',
    })
    expect(findMovedFavorites([alreadyNew], INDEX)).toEqual([])
  })

  it('混合列表：只返回已迁移行，未迁移行排除，计数按行数', () => {
    const other = fav({ siteId: 'nav-other', title: '某站新名', href: 'https://example.com/new' })
    const imported = fav({ siteId: 'bm-999-16', title: 'Remove.bg', href: 'https://remove.bg' })
    const moved = findMovedFavorites([OLD_REMOVE_BG(), other, imported], INDEX)
    expect(moved).toHaveLength(2)
    expect(moved.map((m) => m.favorite.siteId)).toEqual(['nav-03b44480b539', 'bm-999-16'])
  })

  it('空列表返回空数组', () => {
    expect(findMovedFavorites([], INDEX)).toEqual([])
  })
})

/** S1 关闭持久化：按别名键存进 localStorage，node 环境下用内存替身。 */
describe('moved notice dismissal storage（S1 关闭持久化）', () => {
  const realLocalStorage = (globalThis as Record<string, unknown>).localStorage
  let store: Map<string, string>

  beforeEach(() => {
    store = new Map<string, string>()
    ;(globalThis as Record<string, unknown>).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => store.clear(),
      key: (index: number) => [...store.keys()][index] ?? null,
      length: 0,
    } as Storage
  })

  afterEach(() => {
    if (realLocalStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage
    } else {
      ;(globalThis as Record<string, unknown>).localStorage = realLocalStorage
    }
  })

  it('默认未关闭：读到空集；关闭后读回已存别名键', () => {
    expect(readDismissedMovedNoticeAliases()).toEqual(new Set())
    dismissMovedNoticeAliases(['id:nav-03b44480b539'])
    expect(readDismissedMovedNoticeAliases()).toEqual(new Set(['id:nav-03b44480b539']))
    expect(store.get(MOVED_NOTICE_DISMISSED_KEY)).toBe('["id:nav-03b44480b539"]')
  })

  it('关闭合并已有键，不覆盖其他别名', () => {
    dismissMovedNoticeAliases(['id:nav-03b44480b539'])
    dismissMovedNoticeAliases(['href:remove.bg'])
    expect(readDismissedMovedNoticeAliases()).toEqual(
      new Set(['id:nav-03b44480b539', 'href:remove.bg']),
    )
  })

  it('损坏或非数组的存值按未关闭处理，不抛错', () => {
    store.set(MOVED_NOTICE_DISMISSED_KEY, 'not json{')
    expect(readDismissedMovedNoticeAliases()).toEqual(new Set())
    store.set(MOVED_NOTICE_DISMISSED_KEY, '{"a":1}')
    expect(readDismissedMovedNoticeAliases()).toEqual(new Set())
  })
})
