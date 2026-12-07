import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { ParsedUniversalItem } from '../src/lib/favorites-export-import'
import { fingerprintUrl } from '../src/lib/import-workbench'
import {
  buildDedupReport,
  buildLocalFingerprintIndex,
  freezeExecutionPlan,
} from '../src/lib/import-dedup-report'
import {
  advancePipelineStep,
  applyHealthResults,
  buildResumeSnapshot,
  canAdvanceTo,
  createInitialPipelineState,
  createPipelineStateFromParsed,
  createUnlockedEncryptionState,
  emptyHealthSummary,
  freezePipelinePlan,
  markEncryptionLocked,
  markEncryptionPending,
  parseResumeSnapshot,
  setPipelineReport,
  setPipelineWriteResult,
  summarizeHealth,
  WIZARD_STEPS,
  type ImportPipelineState,
  type ImportWriteResult,
} from '../src/lib/import-pipeline-state'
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

/**
 * #487（a508c5dd）把导入器拆成 6 个文件：主文件 + input/lock/mode/summary/meta。
 * 镜像守卫钉的是「导入器整体」的步骤机，读 6 文件拼接后的源码；断言本身一个字没动，
 * 拼接顺序固定（主文件在前），跨文件拼接不产生新锚点（逐项核对见 PR 说明）。
 */
const IMPORTER_FILES = [
  'bookmark-importer.tsx',
  'bookmark-importer-input.tsx',
  'bookmark-importer-lock.tsx',
  'bookmark-importer-mode.tsx',
  'bookmark-importer-summary.tsx',
  'bookmark-importer-meta.ts',
]
const IMPORTER_SRC = IMPORTER_FILES.map((f) =>
  readFileSync(fileURLToPath(new URL(`../src/components/${f}`, import.meta.url)), 'utf8'),
).join('\n')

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

describe('体检汇总 summarizeHealth', () => {
  it('空表全零；未检条目只计 unchecked，不计 checked', () => {
    expect(summarizeHealth([])).toEqual(emptyHealthSummary())
    const items = toImportBookmarkItems([parsedItem('https://a.example.com/')])
    expect(summarizeHealth(items)).toMatchObject({ total: 1, checked: 0, unchecked: 1, accessible: 0 })
  })

  it('按 state 分档：suspect-* 归组、dead/anomaly 单列、私密条计 privateSkipped', () => {
    const base = toImportBookmarkItems([
      parsedItem('https://a.example.com/'),
      parsedItem('https://b.example.com/'),
      parsedItem('https://c.example.com/'),
      parsedItem('https://d.example.com/'),
      parsedItem('http://localhost:3000/admin'),
    ])
    const now = 1700000000000
    const withHealth = base.map((item, i) => ({
      ...item,
      health: [
        { state: 'accessible' as const, httpStatus: 200, latencyMs: 120, checkedAt: now, reason: '' },
        { state: 'suspect-bot' as const, httpStatus: 403, latencyMs: 300, checkedAt: now, reason: '疑似反爬 (403)' },
        { state: 'dead' as const, httpStatus: 404, latencyMs: 200, checkedAt: now, reason: '未找到 (404)' },
        { state: 'anomaly' as const, httpStatus: null, latencyMs: null, checkedAt: now, reason: '近期检测异常' },
        { state: 'unchecked' as const, httpStatus: null, latencyMs: null, checkedAt: null, reason: '未体检' },
      ][i]!,
    }))
    expect(summarizeHealth(withHealth)).toEqual({
      total: 5,
      checked: 4,
      unchecked: 1,
      accessible: 1,
      suspect: 1,
      dead: 1,
      anomaly: 1,
      privateSkipped: 1,
    })
  })
})

describe('管道状态机 ImportPipelineState', () => {
  it('初始态：Step 1、空条目、未上锁、无报告/计划/结果', () => {
    expect(createInitialPipelineState()).toEqual({
      step: 1,
      mode: 'split',
      items: [],
      report: null,
      plan: null,
      healthSummary: emptyHealthSummary(),
      encryption: createUnlockedEncryptionState(),
      result: null,
    })
  })

  it('createPipelineStateFromParsed：入口转换 + 汇总派生', () => {
    const state = createPipelineStateFromParsed(
      [parsedItem('https://a.example.com/'), parsedItem('http://localhost:3000/admin')],
      [],
      'private',
    )
    expect(state.mode).toBe('private')
    expect(state.items).toHaveLength(2)
    expect(state.healthSummary).toMatchObject({ total: 2, unchecked: 2, privateSkipped: 1 })
  })

  it('步骤守卫：逐级前进、任意回退；未体检/未上锁不拦路（commit 2/6 再收紧）', () => {
    const empty = createInitialPipelineState()
    expect(canAdvanceTo(empty, 2)).toBe(false)
    expect(canAdvanceTo(empty, 3)).toBe(false)
    expect(advancePipelineStep(empty, 2)).toBe(empty)

    const withItems = createPipelineStateFromParsed([parsedItem('https://a.example.com/')])
    expect(canAdvanceTo(withItems, 2)).toBe(true)
    expect(canAdvanceTo(withItems, 3)).toBe(false)
    expect(canAdvanceTo(withItems, 4)).toBe(false)
    expect(canAdvanceTo(withItems, 1)).toBe(true)

    const report = buildDedupReport(
      [parsedItem('https://a.example.com/')],
      buildLocalFingerprintIndex([]),
      { publicIndex: [] },
    )
    const withReport = setPipelineReport(withItems, report)
    expect(canAdvanceTo(withReport, 3)).toBe(false)
    expect(canAdvanceTo(withReport, 4)).toBe(false)
    const step2 = advancePipelineStep(withReport, 2)
    expect(step2.step).toBe(2)
    expect(canAdvanceTo(step2, 3)).toBe(true)
    const step3 = advancePipelineStep(step2, 3)
    expect(step3.step).toBe(3)
    expect(canAdvanceTo(step3, 4)).toBe(true)
    expect(canAdvanceTo(step3, 1)).toBe(true)
    expect(advancePipelineStep(step3, 1).step).toBe(1)
  })

  it('setPipelineReport 使已冻结 plan 失效；无报告时 freezePipelinePlan 不编 plan', () => {
    const parsed = [parsedItem('https://a.example.com/')]
    const report = buildDedupReport(parsed, buildLocalFingerprintIndex([]), { publicIndex: [] })
    let state = setPipelineReport(createPipelineStateFromParsed(parsed), report)
    expect(freezePipelinePlan(state).plan).toEqual(freezeExecutionPlan(report))
    state = freezePipelinePlan(state)
    expect(state.plan).not.toBeNull()
    const report2 = buildDedupReport(parsed, buildLocalFingerprintIndex([]), { publicIndex: [] })
    expect(setPipelineReport(state, report2).plan).toBeNull()
    const init = createInitialPipelineState()
    expect(freezePipelinePlan(init)).toBe(init)
  })

  it('applyHealthResults：按指纹合并，未命中指纹的结果丢弃，汇总重算', () => {
    const state = createPipelineStateFromParsed([
      parsedItem('https://a.example.com/'),
      parsedItem('https://b.example.com/'),
    ])
    const now = 1700000000000
    const merged = applyHealthResults(state, [
      {
        fingerprint: fingerprintUrl('https://a.example.com/'),
        health: { state: 'accessible', httpStatus: 200, latencyMs: 90, checkedAt: now, reason: '' },
      },
      {
        fingerprint: 'ghost.example.com/',
        health: { state: 'dead', httpStatus: 404, latencyMs: 1, checkedAt: now, reason: '未找到 (404)' },
      },
    ])
    expect(merged.items[0]!.health.state).toBe('accessible')
    expect(merged.items[1]!.health.state).toBe('unchecked')
    expect(merged.healthSummary).toMatchObject({ checked: 1, unchecked: 1, accessible: 1 })
    expect(applyHealthResults(state, [])).toBe(state)
  })

  it('加密状态转移：pending 只置 passphraseSet；locked 落信封 id 并同步到全部条目', () => {
    const state = createPipelineStateFromParsed([parsedItem('https://a.example.com/')])
    const pending = markEncryptionPending(state)
    expect(pending.encryption).toEqual({ locked: false, envelopeId: null, passphraseSet: true })
    const locked = markEncryptionLocked(pending, 'env-1')
    expect(locked.encryption).toEqual({ locked: true, envelopeId: 'env-1', passphraseSet: true })
    expect(locked.items[0]!.encryption).toEqual({ encrypted: true, envelopeId: 'env-1', status: 'locked' })
  })

  it('setPipelineWriteResult 存 writePrivate 形状（imported/updated/alreadyExisted/skippedInvalid/addedSiteIds/updatedSnapshot）', () => {
    const result: ImportWriteResult = {
      imported: 2,
      updated: 1,
      alreadyExisted: 0,
      skippedInvalid: 1,
      addedSiteIds: ['s1', 's2'],
      updatedSnapshot: new Map([
        ['s0', { siteId: 's0', title: '旧标题', href: 'https://old.example.com/' }],
      ]),
    }
    const state = setPipelineWriteResult(createInitialPipelineState(), result)
    expect(state.result).toBe(result)
    expect(state.result!.updatedSnapshot.get('s0')!.title).toBe('旧标题')
  })
})

describe('断点续跑快照：与 bookmark-importer.tsx sessionStorage 同口径', () => {
  it('round-trip：建快照 → JSON → 解析，标题/URL/文件夹一致；批内重复只留首条', () => {
    const state: ImportPipelineState = {
      ...createPipelineStateFromParsed(
        [
          parsedItem('https://a.example.com/', 'A', '工作'),
          parsedItem('http://www.a.example.com/?utm_source=x', 'A 换个写法', '工作'),
          parsedItem('https://b.example.com/', 'B'),
        ],
        [],
        'private',
      ),
      step: 3,
    }
    const snap = buildResumeSnapshot(state)
    expect(snap.version).toBe(1)
    expect(snap.mode).toBe('private')
    expect(snap.items).toHaveLength(2)
    const restored = parseResumeSnapshot(JSON.parse(JSON.stringify(snap)))
    expect(restored).not.toBeNull()
    expect(restored!.mode).toBe('private')
    expect(restored!.items.map((i) => [i.title, i.href])).toEqual([
      ['A', 'https://a.example.com/'],
      ['B', 'https://b.example.com/'],
    ])
    const rebuilt = createPipelineStateFromParsed(restored!.items)
    expect(rebuilt.items.map((i) => i.fingerprint)).toEqual(
      state.items.slice(0, 1).map((i) => i.fingerprint).concat([fingerprintUrl('https://b.example.com/')]),
    )
  })

  it('非法快照一律 null：版本号错 / 空数组 / 非对象 / 条目缺 url / 模式非法回 split', () => {
    expect(parseResumeSnapshot(null)).toBeNull()
    expect(parseResumeSnapshot('x')).toBeNull()
    expect(parseResumeSnapshot({ version: 2, mode: 'split', items: [{ title: 'A', url: 'https://a.example.com/' }] })).toBeNull()
    expect(parseResumeSnapshot({ version: 1, mode: 'split', items: [] })).toBeNull()
    expect(parseResumeSnapshot({ version: 1, mode: 'split', items: [{ title: 'A' }] })).toBeNull()
    expect(parseResumeSnapshot({ version: 1, mode: 'split', items: [null] })).toBeNull()
    const weird = parseResumeSnapshot({
      version: 1,
      mode: 'nope',
      items: [{ title: 'A', url: 'https://a.example.com/' }],
    })
    expect(weird!.mode).toBe('split')
  })
})

describe('步骤机镜像守卫：lib 与组件的 WIZARD_STEPS 必须一致', () => {
  it('WIZARD_STEPS 四步与 bookmark-importer-meta.ts:47-54 逐字一致', () => {
    expect(WIZARD_STEPS).toEqual([
      { step: 1, title: '选择来源', hint: '文件 / 粘贴 / 示例' },
      { step: 2, title: '解析预览', hint: '解析结果一览' },
      { step: 3, title: '去重与选择', hint: '去重报告与改判' },
      { step: 4, title: '加密上锁', hint: '口令 + 恢复密钥，信封进云端金库' },
    ])
    for (const { title, hint } of WIZARD_STEPS) {
      expect(IMPORTER_SRC).toContain(`title: '${title}'`)
      expect(IMPORTER_SRC).toContain(`hint: '${hint}'`)
    }
    expect(IMPORTER_SRC).toContain('type WizardStep = 1 | 2 | 3 | 4')
  })
})
