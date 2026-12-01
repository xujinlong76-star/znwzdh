import { describe, expect, it } from 'vitest'
import { fillLocalGaps, mergeCloudFavorites, type CloudFavoriteLike, type LocalFavoriteLike } from '../src/lib/favorites-merge'

/**
 * 云端权威合并：成员集合以云端为准，本地只补展示字段。
 * 回归重点：其它设备删掉的收藏不能因为本地缓存还在而被并回来。
 */
const local = (over: Partial<LocalFavoriteLike> & { siteId: string }): LocalFavoriteLike => ({
  title: `本地-${over.siteId}`,
  href: `https://local/${over.siteId}`,
  icon: `https://icon/${over.siteId}.png`,
  createdAt: 100,
  ...over,
})

const remote = (over: Partial<CloudFavoriteLike> & { siteId: string }): CloudFavoriteLike => ({
  folderId: null,
  note: null,
  createdAt: 200,
  site: { title: `云端-${over.siteId}`, url: `https://cloud/${over.siteId}`, description: '云端描述' },
  ...over,
})

describe('mergeCloudFavorites', () => {
  it('成员集合以云端为准：本机多出来的收藏被丢弃', () => {
    const merged = mergeCloudFavorites(
      [local({ siteId: 'a' }), local({ siteId: 'gone' })],
      [remote({ siteId: 'a' })],
    )
    expect(merged.map((i) => i.siteId)).toEqual(['a'])
  })

  it('云端新增收藏会出现在本地，并用云端标题/地址', () => {
    const merged = mergeCloudFavorites([], [remote({ siteId: 'new' })])
    expect(merged[0]).toMatchObject({
      siteId: 'new',
      title: '云端-new',
      href: 'https://cloud/new',
      description: '云端描述',
    })
  })

  it('图标保留本地值（云端列表不返回图标）', () => {
    const merged = mergeCloudFavorites([local({ siteId: 'a' })], [remote({ siteId: 'a' })])
    expect(merged[0]?.icon).toBe('https://icon/a.png')
  })

  it('快捷链接字段（quickPrefix/templateUrl）随本地缓存保留，不被云端合并洗掉', () => {
    const merged = mergeCloudFavorites(
      [local({ siteId: 'a', quickPrefix: 'gh', templateUrl: 'https://github.com/search?q={q}' })],
      [remote({ siteId: 'a' })],
    )
    expect(merged[0]?.quickPrefix).toBe('gh')
    expect(merged[0]?.templateUrl).toBe('https://github.com/search?q={q}')
  })

  it('备注与文件夹严格采用云端值：云端 null 表示已清空，不回退本地', () => {
    const merged = mergeCloudFavorites(
      [local({ siteId: 'a', note: '旧备注', folderId: 'folder-old' })],
      [remote({ siteId: 'a', note: null, folderId: null })],
    )
    expect(merged[0]?.note).toBeUndefined()
    expect(merged[0]?.folderId).toBeNull()
  })

  it('站点已删但本地仍有缓存时保留可渲染信息', () => {
    const merged = mergeCloudFavorites(
      [local({ siteId: 'a', note: '本地备注' })],
      [remote({ siteId: 'a', site: null })],
    )
    expect(merged[0]).toMatchObject({ siteId: 'a', title: '本地-a', href: 'https://local/a' })
  })

  it('站点与本地缓存都没有时跳过，不产出空卡片', () => {
    const merged = mergeCloudFavorites([], [remote({ siteId: 'ghost', site: null })])
    expect(merged).toEqual([])
  })
})

/**
 * 下线迁移双行去重（2026-11-30 19:22 轮）：云端同时持有旧 id 行与新 id 行时
 * 只产一行 canonical id；胜者按水位（服务端 updatedAt），展示字段取 canonical 行快照。
 */
describe('mergeCloudFavorites 下线迁移双行去重', () => {
  const OLD_ID = 'nav-03b44480b539'
  const NEW_ID = 'nav-6f5f8bed5bfb'
  const oldRow = () =>
    remote({
      siteId: OLD_ID,
      note: '旧备注',
      tags: ['旧'],
      folderId: 'folder-old',
      createdAt: 100,
      updatedAt: 500,
      site: { title: 'Remove.bg', url: 'https://remove.bg/', description: '旧站' },
    })
  const newRow = () =>
    remote({
      siteId: NEW_ID,
      note: '新备注',
      tags: ['新'],
      folderId: null,
      createdAt: 200,
      updatedAt: 300,
      site: { title: 'Pixlr Remove BG', url: 'https://pixlr.com/remove-background/', description: '新站' },
    })

  it('旧 id 行 + 新 id 行合并为一行：siteId 写 canonical，用户字段取水位胜者，展示字段取新站快照', () => {
    const merged = mergeCloudFavorites([] as LocalFavoriteLike[], [oldRow(), newRow()])
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({
      siteId: NEW_ID,
      note: '旧备注',
      folderId: 'folder-old',
      title: 'Pixlr Remove BG',
      href: 'https://pixlr.com/remove-background/',
    })
    // 标签取并集（胜者在前），不是胜者独占
    expect(merged[0]?.tags).toEqual(['旧', '新'])
  })

  it('云端只有新 id、本地只有旧 id 时，旧行用户字段不丢', () => {
    const merged = mergeCloudFavorites(
      [
        local({
          siteId: OLD_ID,
          note: '本地备注',
          tags: ['本地'],
          quickPrefix: 'gh',
          templateUrl: 'https://github.com/search?q={q}',
        }),
      ],
      [remote({ siteId: NEW_ID, note: null, tags: null, folderId: null, createdAt: 200, updatedAt: 300 })],
    )
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({
      siteId: NEW_ID,
      note: '本地备注',
      quickPrefix: 'gh',
      templateUrl: 'https://github.com/search?q={q}',
    })
    expect(merged[0]?.tags).toEqual(['本地'])
  })

  it('双行去重与云端返回顺序无关', () => {
    const a = mergeCloudFavorites([] as LocalFavoriteLike[], [oldRow(), newRow()])
    const b = mergeCloudFavorites([] as LocalFavoriteLike[], [newRow(), oldRow()])
    expect(a).toEqual(b)
    expect(a).toHaveLength(1)
    expect(a[0]?.siteId).toBe(NEW_ID)
  })
})

/**
 * S4（2026-12-01）：fillLocalGaps 的 null 挡填空。
 * 本地类型里 note/tags 没有 null 语义，null 只能是未归一化的脏数据（parseFavorites /
 * importJson 直通），当缺失处理；folderId: null 是合法值（“不在文件夹里”），绝不当缺失。
 */
describe('fillLocalGaps S4 null 挡填空', () => {
  it('旧行 note: null、新行 note 有值 → 合并后 note 被救回', () => {
    const base = { ...local({ siteId: 'a' }), note: null } as unknown as LocalFavoriteLike
    const extra = local({ siteId: 'a', note: '旧备注' })
    expect(fillLocalGaps(base, extra).note).toBe('旧备注')
  })

  it('旧行 tags: null、新行 tags 有值 → 合并后 tags 被救回', () => {
    const base = { ...local({ siteId: 'a' }), tags: null } as unknown as LocalFavoriteLike
    const extra = local({ siteId: 'a', tags: ['a', 'b'] })
    expect(fillLocalGaps(base, extra).tags).toEqual(['a', 'b'])
  })

  it('守卫：旧行 folderId: null、新行 folderId: f1 → 合并后 folderId 仍为 null', () => {
    const base = local({ siteId: 'a', folderId: null })
    const extra = local({ siteId: 'a', folderId: 'f1' })
    expect(fillLocalGaps(base, extra).folderId).toBeNull()
  })

  it('集成：本地新旧双行并存（旧行 note: null）经 mergeCloudFavorites 去重后备注不丢', () => {
    const OLD_ID = 'nav-03b44480b539'
    const NEW_ID = 'nav-6f5f8bed5bfb'
    const oldLocal = { ...local({ siteId: OLD_ID }), note: null } as unknown as LocalFavoriteLike
    const newLocal = local({ siteId: NEW_ID, note: '旧备注' })
    const merged = mergeCloudFavorites(
      [oldLocal, newLocal],
      [remote({ siteId: NEW_ID, note: null, createdAt: 200, updatedAt: 300 })],
    )
    expect(merged).toHaveLength(1)
    expect(merged[0]?.siteId).toBe(NEW_ID)
    expect(merged[0]?.note).toBe('旧备注')
  })
})
