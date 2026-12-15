import { describe, expect, it } from 'vitest'
import type { ParsedUniversalItem } from '../src/lib/favorites-export-import'
import { fingerprintUrl } from '../src/lib/import-workbench'
import {
  buildDedupReport,
  buildLocalFingerprintIndex,
  freezeExecutionPlan,
} from '../src/lib/import-dedup-report'
import {
  formatImportFailureLine,
  toImportBookmarkItem,
  toImportBookmarkItems,
  toStagingItem,
  toStagingItems,
  toVaultItem,
} from '../src/lib/import-workbench'

function parsedItem(href: string, title = '站点', folderName?: string): ParsedUniversalItem {
  return { siteId: `test-${href}`, title, href, folderName, tags: [], createdAt: 1 }
}

describe('入口转换：ParsedUniversalItem → ImportBookmarkItem（一次完成）', () => {
  it('字段透传：标题/文件夹/标签/描述/创建时间原样保留', () => {
    const item = toImportBookmarkItem({
      siteId: 'bm-1',
      title: '示例站',
      href: 'https://example.com/docs',
      folderName: '工作',
      tags: ['a', 'b'],
      description: '简介',
      createdAt: 123,
    })
    expect(item.id).toBe('bm-1')
    expect(item.title).toBe('示例站')
    expect(item.folder).toBe('工作')
    expect(item.tags).toEqual(['a', 'b'])
    expect(item.description).toBe('简介')
    expect(item.createdAt).toBe(123)
  })

  it('URL 规范化：utm 剥离、尾斜杠去掉；originalUrl 留原文', () => {
    const item = toImportBookmarkItem(parsedItem('https://www.Example.com/docs/?utm_source=x&spm=a&q=rust#part'))
    expect(item.url).toBe('https://www.example.com/docs?q=rust')
    expect(item.originalUrl).toBe('https://www.Example.com/docs/?utm_source=x&spm=a&q=rust#part')
  })

  it('去重键唯一口径：指纹就是 fingerprintUrl，不造第三套键', () => {
    const variants = [
      'https://www.Example.com/docs/?utm_source=x&spm=a&q=rust#part',
      'http://example.com/docs/?q=rust',
      'https://example.com:443/docs/?q=rust',
      'https://example.com/docs/?q=rust',
    ]
    const items = variants.map((href) => toImportBookmarkItem(parsedItem(href)))
    const fps = new Set(items.map((i) => i.fingerprint))
    expect(fps.size).toBe(1)
    expect(items[0]!.fingerprint).toBe(fingerprintUrl(variants[0]!))
    expect(items[0]!.fingerprint).toBe('example.com/docs?q=rust')
  })

  it('隐私拦截：内网地址 privacy.blocked + publicLocked，默认值 health 未检 / 加密明文', () => {
    const item = toImportBookmarkItem(parsedItem('http://192.168.1.10:8080/'))
    expect(item.privacy.blocked).toBe(true)
    expect(item.publicLocked).toBe(true)
    expect(item.health).toEqual({
      state: 'unchecked',
      httpStatus: null,
      latencyMs: null,
      checkedAt: null,
      reason: '未体检',
    })
    expect(item.encryption).toEqual({ encrypted: false, envelopeId: null, status: 'plain' })
    expect(item.sourceRef).toEqual({ fileName: '', line: null })
  })

  it('归类：GitHub 走 code-hosting 叶子（不硬塞一级根）', () => {
    const item = toImportBookmarkItem(parsedItem('https://github.com/foo', 'GitHub 代码托管'))
    expect(item.suggestedCategorySlug).toBe('code-hosting')
    expect(item.confidence).not.toBe('none')
  })

  it('sourceRef 透传：文件名 + 行号 + 摘录原样保留', () => {
    const item = toImportBookmarkItem(parsedItem('https://example.com/'), [], {
      fileName: 'bookmarks.html',
      line: 42,
      excerpt: '<A HREF="https://example.com/">',
    })
    expect(item.sourceRef).toEqual({
      fileName: 'bookmarks.html',
      line: 42,
      excerpt: '<A HREF="https://example.com/">',
    })
  })

  it('批量转换 1:1：不丢条、不重排，批内重复留给下游去重报告', () => {
    const parsed = [
      parsedItem('https://a.example.com/', 'A'),
      parsedItem('https://a.example.com/?utm_source=x', 'A 换个写法'),
      parsedItem('https://b.example.com/', 'B'),
    ]
    const items = toImportBookmarkItems(parsed, [], { fileName: 'bookmarks.html' })
    expect(items).toHaveLength(3)
    expect(items.map((i) => i.title)).toEqual(['A', 'A 换个写法', 'B'])
    expect(items[0]!.fingerprint).toBe(items[1]!.fingerprint)
    expect(items.every((i) => i.sourceRef.fileName === 'bookmarks.html')).toBe(true)
  })

  it('sourceRefFor 逐条覆盖：行号按条指定', () => {
    const items = toImportBookmarkItems(
      [parsedItem('https://a.example.com/'), parsedItem('https://b.example.com/')],
      [],
      { sourceRefFor: (_raw, index) => ({ fileName: 'f.html', line: index + 10 }) },
    )
    expect(items[0]!.sourceRef.line).toBe(10)
    expect(items[1]!.sourceRef.line).toBe(11)
  })
})

describe('出口映射之一：ImportBookmarkItem → StagingItem（与 buildStagingItems 同口径）', () => {
  const parsed = [
    parsedItem('https://new.example.com/', '新站', '工作'),
    parsedItem('http://localhost:3000/admin', '本地后台', '私有'),
    parsedItem('https://public.example.com/', '公开站', '阅读'),
  ]
  const publicIndex = ['public.example.com/']

  it('状态/锁定/流向与 buildStagingItems 逐条一致', () => {
    const items = toImportBookmarkItems(parsed)
    const got = toStagingItems(items, publicIndex, 'split')
    expect(got.items.map((i) => [i.url, i.status, i.publicLocked, i.toPrivate, i.toPublic])).toEqual([
      ['https://new.example.com/', 'ready', false, true, true],
      ['http://localhost:3000/admin', 'private', true, true, false],
      ['https://public.example.com/', 'duplicate', true, true, false],
    ])
    expect(got.skippedDuplicates).toBe(0)
    expect(got.dedupeUnavailable).toBe(false)
  })

  it('批内重复：首条保留、重复计入 skippedDuplicates；索引 null 时 dedupeUnavailable', () => {
    const dupParsed = [
      parsedItem('https://a.example.com/', 'A'),
      parsedItem('http://www.a.example.com/?utm_source=x', 'A 换个写法'),
    ]
    const got = toStagingItems(toImportBookmarkItems(dupParsed), [], 'split')
    expect(got.items).toHaveLength(1)
    expect(got.skippedDuplicates).toBe(1)
    const unavailable = toStagingItems(toImportBookmarkItems(parsed), null, 'split')
    expect(unavailable.dedupeUnavailable).toBe(true)
    expect(unavailable.items.map((i) => i.status)).toEqual(['ready', 'private', 'ready'])
  })

  it('toStagingItem 单条：private 模式不进公共投稿，public 模式隐私条仍锁死', () => {
    const [normal, priv] = toImportBookmarkItems([
      parsedItem('https://new.example.com/'),
      parsedItem('http://localhost:3000/admin'),
    ])
    expect(toStagingItem(normal!, { mode: 'private', duplicated: false }).toPublic).toBe(false)
    expect(toStagingItem(priv!, { mode: 'public', duplicated: false })).toMatchObject({
      status: 'private',
      toPrivate: false,
      toPublic: false,
    })
  })
})

describe('出口映射之二：ImportBookmarkItem → VaultItem（commit 6 落库用）', () => {
  it('叶子分类进 category、隐私条 isInternal、JSON 保真字段透传', () => {
    const item = toImportBookmarkItem({
      siteId: 'bm-9',
      title: 'GitHub',
      href: 'https://github.com/foo',
      tags: ['code'],
      quickPrefix: 'gh',
      templateUrl: 'https://github.com/search?q={q}',
      createdAt: 7,
    })
    expect(toVaultItem(item)).toEqual({
      id: 'bm-9',
      title: 'GitHub',
      url: 'https://github.com/foo',
      tags: ['code'],
      category: 'code-hosting',
      isInternal: false,
      createdAt: 7,
      quickPrefix: 'gh',
      templateUrl: 'https://github.com/search?q={q}',
    })
  })

  it('空标签/无分类/隐私条：tags 与 category 省略，isInternal 为 true', () => {
    const item = toImportBookmarkItem(parsedItem('http://192.168.1.10:8080/', '内网'))
    const vault = toVaultItem(item)
    expect(vault.isInternal).toBe(true)
    expect('tags' in vault).toBe(false)
    expect('category' in vault).toBe(false)
  })
})

describe('失败行格式：social-import-failures.txt 同款', () => {
  it('文件名 + 行号 + 原因 + 摘录', () => {
    expect(
      formatImportFailureLine({ fileName: 'bookmarks.html', line: 3, excerpt: '<A HREF="x">' }, '无法解析的链接'),
    ).toBe('【bookmarks.html】第 3 行：无法解析的链接（<A HREF="x">）')
  })

  it('无行号时不写「第 N 行」，无文件无行号时只有原因', () => {
    expect(formatImportFailureLine({ fileName: 'a.html', line: null }, '原因')).toBe('【a.html】原因')
    expect(formatImportFailureLine({ fileName: '', line: null }, '原因')).toBe('原因')
  })
})

