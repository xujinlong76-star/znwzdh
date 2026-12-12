import { describe, expect, it } from 'vitest'
import {
  extractSiteFromFolderInLayout,
  isSafeHttpUrl,
  expandInlineSiteIds,
  mergeSiteIntoTargetInLayout,
  mergeSiteOrderWithStored,
  migrateLayoutToV2,
  moveBatchSitesInLayout,
  packSitesToFolderInLayout,
  renameFolderInLayout,
  resolveBlockItemNodes,
  restoreFolderFromTrashInLayout,
  setSiteSpanInLayout,
  trashFolderInLayout,
} from '@/lib/modular/workspace-layout-v2'
import {
  applyLayoutPackAppendMerge,
  applyLayoutPackOverwrite,
  buildDeclarativeLayoutPackV2,
  decodeLayoutPackInput,
  encodeLayoutPackShareCode,
  validateDeclarativeLayoutPackV2,
} from '@/lib/modular/declarative-layout-pack'
import { canMergeDragNodes, classifyCardHoverZone } from '@/lib/modular/diy-drag'

describe('DIY Phase 3: Bento 异形卡、微型文件夹、批量移动与声明式插件包', () => {
  const baseLayout = () =>
    migrateLayoutToV2(
      {
        version: 1,
        categoryOrder: ['ai-tools', 'frontend'],
        siteOrderByCategory: {
          'ai-tools': ['s1', 's2', 's3', 's4'],
          frontend: ['f1', 'f2'],
        },
      },
      { catalogCategoryIds: ['ai-tools', 'frontend'] },
    )

  it('向后兼容旧版 siteOrder 并支持 1x1 / 2x1 / 2x2 异形卡切换', () => {
    const v2 = baseLayout()
    const nodes = resolveBlockItemNodes(v2.blockOverrides['ai-tools'], ['s1', 's2', 's3', 's4'])
    expect(nodes.every((n) => n.kind === 'site' && n.span === '1x1')).toBe(true)

    const updated = setSiteSpanInLayout(v2, 'ai-tools', 's1', '2x2', ['s1', 's2', 's3', 's4'])
    expect(updated).not.toBeNull()
    const after = resolveBlockItemNodes(updated!.blockOverrides['ai-tools'], ['s1', 's2', 's3', 's4'])
    expect(after[0]).toMatchObject({ kind: 'site', siteId: 's1', span: '2x2' })
    // 幂等迁移保留 itemOrder 与 span
    const remigrated = migrateLayoutToV2(updated)
    expect(remigrated.blockOverrides['ai-tools']?.itemOrder?.[0]).toMatchObject({
      kind: 'site',
      siteId: 's1',
      span: '2x2',
    })
  })

  it('25% / 50% / 25% 意图分区与防套娃红线', () => {
    const rect = { left: 100, width: 200 }
    expect(classifyCardHoverZone(120, rect)).toBe('left')
    expect(classifyCardHoverZone(200, rect)).toBe('center')
    expect(classifyCardHoverZone(280, rect)).toBe('right')
    expect(canMergeDragNodes('site', 'site')).toBe(true)
    expect(canMergeDragNodes('site', 'folder')).toBe(true)
    expect(canMergeDragNodes('folder', 'folder')).toBe(false)
    expect(canMergeDragNodes('folder', 'site')).toBe(false)
  })

  it('悬停合并为微型文件夹、重命名、移出自动解散（<=1）与回收站原位还原', () => {
    const v2 = baseLayout()
    // 卡片 s1 合并到 s2
    const merged = mergeSiteIntoTargetInLayout(v2, {
      sourceSiteId: 's1',
      sourceContainerId: 'ai-tools',
      targetContainerId: 'ai-tools',
      targetNodeId: 's2',
      sourceDisplayedIds: ['s1', 's2', 's3', 's4'],
      targetDisplayedIds: ['s1', 's2', 's3', 's4'],
      defaultFolderTitle: '大模型组',
      folderId: 'folder_test_1',
    })
    expect(merged?.created).toBe(true)
    const nodesAfterMerge = merged!.layout.blockOverrides['ai-tools']?.itemOrder || []
    expect(nodesAfterMerge[0]).toMatchObject({
      kind: 'folder',
      id: 'folder_test_1',
      title: '大模型组',
      siteIds: ['s2', 's1'],
    })

    // 追加第三张卡 s3 进同一文件夹
    const appended = mergeSiteIntoTargetInLayout(merged!.layout, {
      sourceSiteId: 's3',
      sourceContainerId: 'ai-tools',
      targetContainerId: 'ai-tools',
      targetNodeId: 'folder_test_1',
      sourceDisplayedIds: ['s2', 's1', 's3', 's4'],
      targetDisplayedIds: ['s2', 's1', 's3', 's4'],
    })
    expect(appended?.created).toBe(false)
    expect(appended!.layout.blockOverrides['ai-tools']?.itemOrder?.[0]).toMatchObject({
      kind: 'folder',
      siteIds: ['s2', 's1', 's3'],
    })

    // 重命名
    const renamed = renameFolderInLayout(appended!.layout, 'ai-tools', 'folder_test_1', '常用AI')
    expect(renamed!.blockOverrides['ai-tools']?.itemOrder?.[0]).toMatchObject({ title: '常用AI' })

    // 软删除文件夹至回收站并原位还原
    const trashed = trashFolderInLayout(renamed!, 'ai-tools', 'folder_test_1')
    expect(trashed!.trash.some((t) => t.id === 'folder_test_1' && t.type === 'folder')).toBe(true)
    const restored = restoreFolderFromTrashInLayout(trashed!, 'folder_test_1')
    expect(restored!.blockOverrides['ai-tools']?.itemOrder?.[0]).toMatchObject({
      kind: 'folder',
      id: 'folder_test_1',
      title: '常用AI',
      siteIds: ['s2', 's1', 's3'],
    })

    // 连续移出 2 张卡 → 剩余 1 张卡时自动解散文件夹
    const ex1 = extractSiteFromFolderInLayout(restored!, 'ai-tools', 'folder_test_1', 's3')
    expect(ex1?.dissolved).toBe(false)
    const ex2 = extractSiteFromFolderInLayout(ex1!.layout, 'ai-tools', 'folder_test_1', 's1')
    expect(ex2?.dissolved).toBe(true)
    expect(ex2!.layout.blockOverrides['ai-tools']?.itemOrder?.every((n) => n.kind === 'site')).toBe(true)
  })

  it('批量打包文件夹与跨分类原子批量移动保持相对顺序', () => {
    const v2 = baseLayout()
    const sourceMap = new Map([
      ['s1', { containerId: 'ai-tools', displayedIds: ['s1', 's2', 's3', 's4'] }],
      ['s2', { containerId: 'ai-tools', displayedIds: ['s1', 's2', 's3', 's4'] }],
      ['s3', { containerId: 'ai-tools', displayedIds: ['s1', 's2', 's3', 's4'] }],
    ])

    const moved = moveBatchSitesInLayout(v2, {
      siteIds: ['s1', 's2', 's3'],
      sourceContainerMap: sourceMap,
      targetContainerId: 'frontend',
      targetIndex: 1,
      targetDisplayedIds: ['f1', 'f2'],
    })
    expect(moved!.blockOverrides['frontend']?.siteOrder).toEqual(['f1', 's1', 's2', 's3', 'f2'])
    expect(moved!.blockOverrides['ai-tools']?.siteOrder).toEqual(['s4'])

    const packed = packSitesToFolderInLayout(v2, {
      targetContainerId: 'ai-tools',
      siteIds: ['s1', 's3'],
      sourceContainerMap: sourceMap,
      targetDisplayedIds: ['s1', 's2', 's3', 's4'],
      title: '批量包',
      folderId: 'folder_batch',
    })
    expect(packed!.layout.blockOverrides['ai-tools']?.itemOrder?.[0]).toMatchObject({
      kind: 'folder',
      id: 'folder_batch',
      siteIds: ['s1', 's3'],
    })
  })

  it('声明式插件包导出剥离 trash、拦截 javascript: XSS 并支持覆盖与追加合并双模式', async () => {
    const v2 = setSiteSpanInLayout(baseLayout(), 'ai-tools', 's1', '2x1', ['s1', 's2', 's3', 's4'])!
    const withFolder = mergeSiteIntoTargetInLayout(v2, {
      sourceSiteId: 's3',
      sourceContainerId: 'ai-tools',
      targetContainerId: 'ai-tools',
      targetNodeId: 's2',
      sourceDisplayedIds: ['s1', 's2', 's3', 's4'],
      targetDisplayedIds: ['s1', 's2', 's3', 's4'],
      folderId: 'folder_pack_1',
    })!.layout

    const pack = buildDeclarativeLayoutPackV2({
      layout: {
        ...withFolder,
        trash: [{ id: 'stale', type: 'site', title: '垃圾', deletedAt: Date.now() }],
      },
      name: '全栈工作台',
      inlineCustomSites: {
        custom_1: { title: 'MDN', url: 'https://developer.mozilla.org/' },
      },
    })

    expect('trash' in pack.layout).toBe(false)
    expect(pack.meta.stats).toEqual({ blockCount: 2, folderCount: 1, bentoCardCount: 1 })

    // 分享码编解码往返一致
    const code = await encodeLayoutPackShareCode(pack)
    const decoded = await decodeLayoutPackInput(code)
    expect(decoded.ok).toBe(true)

    // XSS 协议严格拦截
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false)
    const badPack = validateDeclarativeLayoutPackV2({
      ...pack,
      inlineCustomSites: {
        evil: { title: 'XSS', url: 'javascript:alert(1)' },
      },
    })
    expect(badPack.ok).toBe(false)
    if (!badPack.ok) {
      expect(badPack.errors.some((e) => e.includes('安全拦截'))).toBe(true)
    }

    // 覆盖应用 vs 追加合并（冲突 block.id 与 folder.id 自动重映射）
    const current = baseLayout()
    const overwritten = applyLayoutPackOverwrite(current, pack)
    expect(overwritten.layout.blockOverrides['ai-tools']?.itemOrder?.some((n) => n.kind === 'folder')).toBe(true)

    const appended = applyLayoutPackAppendMerge(
      overwritten.layout,
      pack,
      [
        { id: 'ai-tools', type: 'category' },
        { id: 'frontend', type: 'category' },
      ],
    )
    expect(appended.layout.breakpoints.lg.length).toBe(4)
    expect(appended.addedCustomCategories.length).toBe(2)
    // 追加块的 y 坐标严格位于原画布最大 y+h 之下
    const originalMaxBottom = overwritten.layout.breakpoints.lg.reduce((m, b) => Math.max(m, b.y + b.h), 0)
    const appendedBlocks = appended.layout.breakpoints.lg.filter((b) => b.id.startsWith('custom_pack_'))
    expect(appendedBlocks.every((b) => b.y >= originalMaxBottom)).toBe(true)
  })

  it('原型键站点 id 不产生幻影条目（带/不带 knownSiteIds 两路，F1 行为守卫）', () => {
    const current = baseLayout()
    const pack = buildDeclarativeLayoutPackV2({
      layout: {
        ...current,
        blockOverrides: {
          ...current.blockOverrides,
          'ai-tools': {
            itemOrder: [
              { kind: 'site', id: 's1', siteId: 's1', span: '1x1' },
              { kind: 'site', id: 'constructor', siteId: 'constructor', span: '1x1' },
              { kind: 'site', id: 'toString', siteId: 'toString', span: '1x1' },
              { kind: 'site', id: 'custom_1', siteId: 'custom_1', span: '1x1' },
            ],
          },
        },
      },
      name: '原型键探针',
      inlineCustomSites: {
        custom_1: { title: 'MDN', url: 'https://developer.mozilla.org/' },
      },
    })

    // 带 knownSiteIds：原型键按缺失站点过滤并计数
    const withKnown = applyLayoutPackOverwrite(current, pack, new Set(['s1', 's2', 's3', 's4']))
    expect(withKnown.ignoredMissingSiteCount).toBe(2)
    const keptIds = (withKnown.layout.blockOverrides['ai-tools']?.itemOrder ?? []).flatMap((n) =>
      n.kind === 'site' ? [n.siteId] : n.siteIds,
    )
    expect(keptIds).not.toContain('constructor')
    expect(keptIds).not.toContain('toString')
    expect(keptIds).toContain('custom_1')

    // 不带 knownSiteIds 追加合并：重映射自建分类条目不得含原型键幻影
    const appended = applyLayoutPackAppendMerge(current, pack, [
      { id: 'ai-tools', type: 'category' },
      { id: 'frontend', type: 'category' },
    ])
    for (const cat of appended.addedCustomCategories) {
      for (const item of cat.items) {
        expect(['constructor', 'toString']).not.toContain(item.id)
        expect(typeof item.title).toBe('string')
        expect(typeof item.href).toBe('string')
      }
    }
  })

  it('渲染层 expandInlineSiteIds 不合成原型键幻影（F1 守卫，旧谓词 inlineMap[sid] 会红）', () => {
    const { allIds, synthesized } = expandInlineSiteIds(
      new Set(['s1']),
      ['s1'],
      {
        itemOrder: [
          { kind: 'site', id: 's1', siteId: 's1', span: '1x1' },
          { kind: 'site', id: 'constructor', siteId: 'constructor', span: '1x1' },
          { kind: 'site', id: 'toString', siteId: 'toString', span: '1x1' },
          { kind: 'site', id: 'custom_1', siteId: 'custom_1', span: '1x1' },
        ],
      },
      { custom_1: { title: 'MDN', url: 'https://developer.mozilla.org/' } },
    )
    expect(synthesized.map((s) => s.id)).toEqual(['custom_1'])
    expect(allIds).toEqual(['s1', 'custom_1'])
    for (const site of synthesized) {
      expect(typeof site.title).toBe('string')
      expect(typeof site.href).toBe('string')
    }
  })
})

describe('DIY 1.2/3.3：折叠窗口绝不能当成容器全量顺序写回', () => {
  it('mergeSiteOrderWithStored：已存为准在前、传入独有 id 追加，不丢不乱序', () => {
    expect(mergeSiteOrderWithStored(['a', 'b', 'c'], ['b', 'c', 'd'])).toEqual(['a', 'b', 'c', 'd'])
    expect(mergeSiteOrderWithStored([], ['a', 'b'])).toEqual(['a', 'b'])
    expect(mergeSiteOrderWithStored(['a', 'b'], [])).toEqual(['a', 'b'])
    expect(mergeSiteOrderWithStored(['a', 'b', 'a'], ['b', 'c', 'c'])).toEqual(['a', 'b', 'c'])
  })

  it('moveBatchSitesInLayout：传入折叠窗口时仍保留窗口外的已存站点并按落点卡换算索引', () => {
    const v2 = migrateLayoutToV2(
      {
        version: 1,
        categoryOrder: ['ai-tools', 'frontend'],
        siteOrderByCategory: {
          'ai-tools': ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10'],
          frontend: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7'],
        },
      },
      { catalogCategoryIds: ['ai-tools', 'frontend'] },
    )
    // 模拟 1.2/3.3 实测：目标子组 7 站只渲染窗口 4 项，落点卡 f2 在窗口下标 1；
    // 源容器 10 站只传窗口 4 项。旧实现会把目标写回 4+2=6 项、源写回 4-2=2 项。
    const moved = moveBatchSitesInLayout(v2, {
      siteIds: ['s1', 's2'],
      sourceContainerMap: new Map([
        ['s1', { containerId: 'ai-tools', displayedIds: ['s1', 's2', 's3', 's4'] }],
        ['s2', { containerId: 'ai-tools', displayedIds: ['s1', 's2', 's3', 's4'] }],
      ]),
      targetContainerId: 'frontend',
      targetIndex: 1,
      targetDisplayedIds: ['f1', 'f2', 'f3', 'f4'],
    })
    expect(moved!.blockOverrides['frontend']?.siteOrder).toEqual([
      'f1',
      's1',
      's2',
      'f2',
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
    ])
    expect(moved!.blockOverrides['ai-tools']?.siteOrder).toEqual([
      's3',
      's4',
      's5',
      's6',
      's7',
      's8',
      's9',
      's10',
    ])
  })
})
