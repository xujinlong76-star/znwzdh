import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  guardedImportFavorites,
  restoreGuardedImport,
  type GuardedImportItem,
  type GuardedImportJsonResult,
} from '../src/lib/guarded-favorites-import'
import type { ImportRollbackPoint } from '../src/lib/import-rollback-snapshot'

/**
 * 导入旁路收口 PR1 守卫（线127 brief 定版 + 线174 两修正）。
 *
 * 三组：①直写点扫描棘轮（B 类恢复 5 处 allowlist + 债务 5 处只许减 +
 * 统一入口内部 1 处，集合精确相等，多一处红、少一处也红）；
 * ②统一入口行为（注入 deps，不 mock 模块）：快照失败零写入、调用序、
 * chunk 聚合、chunk 中途失败带回滚点、私密分流计数、空集、撤销组合；
 * ③书签按钮接线（统一入口 / 10MB 上限在读文件之前 / 私密分层文案 /
 * tier=memory 明示 / 撤销 action）与 lib 无网络静态断言。
 *
 * 先红口径（R7）：目标清单版扫描守卫在 main 898b606c 上必红——书签按钮
 * 直写点不在目标清单（旧错机器化复现）；行为组在 main 上因统一入口
 * 文件不存在 import 失败而红（新文件先红，与旧错复现红分开标注）。
 */

/* ------------------------------------------------------------------ *
 * ① 直写点扫描守卫
 * ------------------------------------------------------------------ */

/**
 * 扫描根：overlay 源码是事实源。测试在 overlay/test 运行时 ../src 即
 * overlay；在镜像 apps/web/test 运行时 ../../web-overlay/src 是同一棵
 * overlay（镜像同步由 check-web-overlay 强制），避免把上游 vendor 文件
 * 扫进来。两处都不存在时回退 ../src 让断言如实失败。
 */
function resolveSrcRoot(): string {
  const candidates = [
    fileURLToPath(new URL('../src/', import.meta.url)),
    fileURLToPath(new URL('../../web-overlay/src/', import.meta.url)),
  ]
  for (const c of candidates) {
    if (existsSync(`${c}lib/guarded-favorites-import.ts`)) return c
  }
  return candidates[0]
}

const SRC_ROOT = resolveSrcRoot()

function listSourceFiles(dir: string, rel = ''): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listSourceFiles(`${dir}/${entry.name}`, r))
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(r)
  }
  return out
}

/**
 * 注释剥离口径：先剥块注释，再逐行剥行注释。字符串字面量不剥——
 * 现树 importJson 命中全在代码位；若将来字符串里出现该词，守卫会红
 * 并迫使登记口径，不静默放过。行注释剥离可能截断同行字符串里的
 * `https://` 之后内容，现树无 importJson 命中位于其后（已实查）。
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => {
      const idx = line.indexOf('//')
      return idx >= 0 ? line.slice(0, idx) : line
    })
    .join('\n')
}

const CALL_PATTERN = /\.importJson\s*\(|\bimportFavoritesJson\s*\(/g
const ALIAS_PATTERN = /\bimportJson\s*:/g

let scanCache: { calls: string[]; aliasDecls: string[] } | null = null

function scanDirectWrites(): { calls: string[]; aliasDecls: string[] } {
  if (scanCache) return scanCache
  const calls: string[] = []
  const aliasDecls: string[] = []
  for (const rel of listSourceFiles(SRC_ROOT.replace(/\/$/, ''))) {
    const source = stripComments(readFileSync(`${SRC_ROOT}${rel}`, 'utf8'))
    for (const _m of source.matchAll(CALL_PATTERN)) calls.push(rel)
    for (const _m of source.matchAll(ALIAS_PATTERN)) aliasDecls.push(rel)
  }
  scanCache = { calls: calls.sort(), aliasDecls: aliasDecls.sort() }
  return scanCache
}

/**
 * B 类恢复直写点（allowlist，理由码固定）：恢复路径本就是回滚语义，
 * 不经统一入口（否则撤销时又打一层快照）。
 * - components/bookmark-importer.tsx undo-restore（改判更新旧值恢复）
 * - components/bookmark-importer.tsx rollback-restore（汇总页恢复导入前）
 * - app/favorites/page.tsx vault-restore（金库恢复）
 * - components/user-center/quarantine-zone.tsx quarantine-restore（隔离区恢复）
 * - app/favorites/stale/page.tsx single-restore（单条恢复）
 */
const ALLOWLIST_CALLS = [
  'app/favorites/page.tsx',
  'app/favorites/stale/page.tsx',
  'components/bookmark-importer.tsx',
  'components/bookmark-importer.tsx',
  'components/user-center/quarantine-zone.tsx',
]

/**
 * 债务直写点（只许减不许增，棘轮）：PR2 清 A 类剩余 4 处，
 * PR3 迁主链 1 处；迁移后必须同步删本清单对应行，否则集合断言红。
 * - app/favorites/page.tsx debt-pr2-universal（通用导入）
 * - app/favorites/page.tsx debt-pr2-paste（粘贴导入）
 * - app/pack/page.tsx debt-pr2-pack（链接包导入）
 * - components/user-center/local-data-manager.tsx debt-pr2-backup（备份还原，别名调用）
 * - components/bookmark-importer.tsx debt-pr3-mainchain（/import 主链 writePrivate）
 */
const DEBT_CALLS = [
  'app/favorites/page.tsx',
  'app/favorites/page.tsx',
  'app/pack/page.tsx',
  'components/bookmark-importer.tsx',
  'components/user-center/local-data-manager.tsx',
]

/** 统一入口内部唯一直写点 */
const INTERNAL_CALLS = ['lib/guarded-favorites-import.ts']

describe('直写点扫描棘轮', () => {
  it('直写点集合 == B 类 allowlist ∪ 债务清单 ∪ 统一入口内部（多一少一都红）', () => {
    const { calls } = scanDirectWrites()
    const expected = [...ALLOWLIST_CALLS, ...DEBT_CALLS, ...INTERNAL_CALLS].sort()
    expect(calls).toEqual(expected)
  })

  it('债务清单 <= 5 且只许减（PR2 清 4 处、PR3 清主链）', () => {
    expect(DEBT_CALLS.length).toBeLessThanOrEqual(5)
  })

  it('别名声明只有备份还原一处 + 定义处豁免 + 统一入口 deps 类型', () => {
    const { aliasDecls } = scanDirectWrites()
    // hooks/useFavorites.ts 是 importJson 定义处（显式豁免，否则误红）；
    // local-data-manager 是 debt-pr2-backup 的别名声明（PR2 删除）；
    // guarded lib 内 3 处是 deps 接口/参数类型，不是调用别名。
    expect(aliasDecls).toEqual([
      'components/user-center/local-data-manager.tsx',
      'hooks/useFavorites.ts',
      'lib/guarded-favorites-import.ts',
      'lib/guarded-favorites-import.ts',
      'lib/guarded-favorites-import.ts',
    ])
  })

  it('书签按钮已迁出直写点（PR1 目标：不在扫描集合内）', () => {
    const { calls } = scanDirectWrites()
    expect(calls).not.toContain('components/user-center/bookmark-import-button.tsx')
  })
})

/* ------------------------------------------------------------------ *
 * ② 统一入口行为守卫（注入 deps）
 * ------------------------------------------------------------------ */

function makePoint(over: Partial<ImportRollbackPoint> = {}): ImportRollbackPoint {
  return {
    snapshot: {
      id: 'snap-1',
      createdAt: 1000,
      label: '测试回滚点',
      source: 'baseline',
      favorites: [
        { siteId: 'old-1', title: '旧收藏', href: 'https://example.com/old', createdAt: 500 },
      ],
      folders: [{ id: 'local-a', name: '夹 A', sort: 0, createdAt: 400 }],
      fingerprint: { itemCount: 1, folderCount: 1, digest: 'deadbeef' },
    },
    tier: 'indexeddb',
    providerSnapshotId: null,
    persisted: true,
    ...over,
  }
}

function makeItem(i: number, over: Partial<GuardedImportItem> = {}): GuardedImportItem {
  return {
    siteId: `bm-${i}`,
    title: `书签 ${i}`,
    href: `https://example.com/${i}`,
    createdAt: 2000,
    ...over,
  }
}

function okResult(items: Array<{ siteId: string }>): GuardedImportJsonResult {
  return {
    ok: true,
    imported: items.length,
    updated: 0,
    alreadyExisted: 0,
    addedSiteIds: items.map((i) => i.siteId),
    skippedInvalid: 0,
  }
}

describe('guardedImportFavorites 行为', () => {
  it('prepare 返回 ok:false → importJson 零调用、一条不写、point 为 null', async () => {
    let importCalls = 0
    const result = await guardedImportFavorites(
      { label: 't', items: [makeItem(1)] },
      {
        preparePoint: async () => ({ ok: false, reason: '快照建不出来' }),
        readFolders: () => [],
        importJson: () => {
          importCalls += 1
          return okResult([])
        },
        currentFavorites: [],
      },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.point).toBeNull()
      expect(result.imported).toBe(0)
      expect(result.addedSiteIds).toEqual([])
    }
    expect(importCalls).toBe(0)
  })

  it('readFolders 返回 null → 同样零调用零写入', async () => {
    let importCalls = 0
    let prepareCalls = 0
    const result = await guardedImportFavorites(
      { label: 't', items: [makeItem(1)] },
      {
        preparePoint: async () => {
          prepareCalls += 1
          return { ok: true, point: makePoint() }
        },
        readFolders: () => null,
        importJson: () => {
          importCalls += 1
          return okResult([])
        },
        currentFavorites: [],
      },
    )
    expect(result.ok).toBe(false)
    expect(importCalls).toBe(0)
    expect(prepareCalls).toBe(0)
  })

  it('调用序：prepare 先于首次 importJson（落库前必打快照）', async () => {
    const sequence: string[] = []
    const result = await guardedImportFavorites(
      { label: 't', items: [makeItem(1), makeItem(2)] },
      {
        preparePoint: async () => {
          sequence.push('prepare')
          return { ok: true, point: makePoint() }
        },
        readFolders: () => [],
        importJson: (json) => {
          sequence.push('importJson')
          return okResult(JSON.parse(json).items)
        },
        currentFavorites: [],
      },
    )
    expect(result.ok).toBe(true)
    expect(sequence).toEqual(['prepare', 'importJson'])
  })

  it('250 条 → 3 次 chunk（100/100/50）、计数聚合、payload 形状与额外字段透传', async () => {
    const payloads: Array<{ version: number; items: Array<Record<string, unknown>> }> = []
    const items = Array.from({ length: 250 }, (_, i) =>
      makeItem(i, i === 0 ? { tags: ['甲'], folderId: 'local-a', note: '备注' } : {}),
    )
    const result = await guardedImportFavorites(
      { label: 't', items },
      {
        preparePoint: async () => ({ ok: true, point: makePoint() }),
        readFolders: () => [],
        importJson: (json) => {
          const payload = JSON.parse(json)
          payloads.push(payload)
          return {
            ok: true,
            imported: payload.items.length - 1,
            updated: 1,
            alreadyExisted: 0,
            addedSiteIds: payload.items.map((i: { siteId: string }) => i.siteId),
            skippedInvalid: 0,
          }
        },
        currentFavorites: [],
      },
    )
    expect(payloads.map((p) => p.items.length)).toEqual([100, 100, 50])
    expect(payloads.every((p) => p.version === 1)).toBe(true)
    expect(payloads[0].items[0].tags).toEqual(['甲'])
    expect(payloads[0].items[0].folderId).toBe('local-a')
    expect(payloads[0].items[0].note).toBe('备注')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.imported).toBe(247)
      expect(result.updated).toBe(3)
      expect(result.addedSiteIds).toHaveLength(250)
      expect(result.point?.snapshot.id).toBe('snap-1')
    }
  })

  it('第 2 chunk 失败 → 第 3 chunk 不写、结果带 point 与已写 addedSiteIds', async () => {
    let calls = 0
    const items = Array.from({ length: 250 }, (_, i) => makeItem(i))
    const result = await guardedImportFavorites(
      { label: 't', items },
      {
        preparePoint: async () => ({ ok: true, point: makePoint() }),
        readFolders: () => [],
        importJson: (json) => {
          calls += 1
          if (calls === 2) {
            return {
              ok: false,
              imported: 0,
              updated: 0,
              alreadyExisted: 0,
              addedSiteIds: [],
              skippedInvalid: 0,
              error: '本地存储不可用',
            }
          }
          return okResult(JSON.parse(json).items)
        },
        currentFavorites: [],
      },
    )
    expect(calls).toBe(2)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.point?.snapshot.id).toBe('snap-1')
      expect(result.imported).toBe(100)
      expect(result.addedSiteIds).toHaveLength(100)
      expect(result.reason).toBe('本地存储不可用')
    }
  })

  it('混合私密样本：privateCount/privateReasons 正确、私密条目仍进个人收藏 payload', async () => {
    const items: GuardedImportItem[] = [
      makeItem(1, { href: 'https://example.com/public' }),
      makeItem(2, { href: 'http://192.168.1.10/router' }),
      makeItem(3, { href: 'https://example.com/x?token=abc123' }),
      makeItem(4, { href: 'https://docs.google.com/document/d/xyz' }),
      makeItem(5, { href: 'javascript:alert(1)' }),
    ]
    const seenHrefs: string[] = []
    const result = await guardedImportFavorites(
      { label: 't', items },
      {
        preparePoint: async () => ({ ok: true, point: makePoint() }),
        readFolders: () => [],
        importJson: (json) => {
          const payload = JSON.parse(json)
          seenHrefs.push(...payload.items.map((i: { href: string }) => i.href))
          return okResult(payload.items)
        },
        currentFavorites: [],
      },
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.privateCount).toBe(4)
      expect(result.privateReasons['内网 / 本地地址']).toBe(1)
      expect(result.privateReasons['查询参数疑似鉴权凭证（token）']).toBe(1)
      expect(result.privateReasons['疑似个人协作文档']).toBe(1)
      expect(result.privateReasons['非网页协议（javascript:）']).toBe(1)
    }
    // 私密条目进个人收藏（不出端/不进公共），一条不丢
    expect(seenHrefs).toHaveLength(5)
    expect(seenHrefs).toContain('http://192.168.1.10/router')
  })

  it('空 items → point 为 null、prepare 零调用、全零计数', async () => {
    let prepareCalls = 0
    const result = await guardedImportFavorites(
      { label: 't', items: [] },
      {
        preparePoint: async () => {
          prepareCalls += 1
          return { ok: true, point: makePoint() }
        },
        readFolders: () => [],
        importJson: () => okResult([]),
        currentFavorites: [],
      },
    )
    expect(result).toEqual({
      ok: true,
      point: null,
      imported: 0,
      updated: 0,
      alreadyExisted: 0,
      skippedInvalid: 0,
      addedSiteIds: [],
      privateCount: 0,
      privateReasons: {},
    })
    expect(prepareCalls).toBe(0)
  })
})

describe('restoreGuardedImport 撤销组合', () => {
  it('正常恢复全序：取快照 → 删新增 → 回灌收藏 → 写回文件夹', async () => {
    const sequence: string[] = []
    const point = makePoint()
    const result = await restoreGuardedImport(point, ['bm-1', 'bm-2'], {
      restoreSnapshot: async () => {
        sequence.push('restoreSnapshot')
        return { ok: true, restoredFrom: 'local', snapshot: point.snapshot }
      },
      removeLocal: (ids, source) => {
        sequence.push(`removeLocal:${source}:${ids.join(',')}`)
        return { removed: [], batchId: 'b1', skippedSiteIds: [] }
      },
      importJson: (json) => {
        sequence.push('importJson')
        const payload = JSON.parse(json)
        expect(payload.items).toEqual(point.snapshot.favorites)
        return okResult(payload.items)
      },
      writeFolders: (folders) => {
        sequence.push('writeFolders')
        expect(folders).toEqual(point.snapshot.folders)
      },
    })
    expect(result).toEqual({ ok: true, restoredFrom: 'local' })
    expect(sequence).toEqual([
      'restoreSnapshot',
      'removeLocal:batch:bm-1,bm-2',
      'importJson',
      'writeFolders',
    ])
  })

  it('文件夹写失败单独 stage 报错，不假报成功', async () => {
    const point = makePoint()
    const result = await restoreGuardedImport(point, ['bm-1'], {
      restoreSnapshot: async () => ({ ok: true, restoredFrom: 'local', snapshot: point.snapshot }),
      removeLocal: () => ({ removed: [], batchId: 'b1', skippedSiteIds: [] }),
      importJson: (json) => okResult(JSON.parse(json).items),
      writeFolders: () => {
        throw new Error('storage unavailable')
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.stage).toBe('folders')
      expect(result.error).toContain('文件夹恢复失败')
    }
  })

  it('快照取不回 / 删除失败 / 回灌失败各自 stage 如实报', async () => {
    const point = makePoint()
    const noSnapshot = await restoreGuardedImport(point, [], {
      restoreSnapshot: async () => ({ ok: false, error: '回滚快照找不到了' }),
      importJson: () => okResult([]),
    })
    expect(noSnapshot).toEqual({ ok: false, stage: 'snapshot', error: '回滚快照找不到了' })

    const removeFails = await restoreGuardedImport(point, ['bm-1'], {
      restoreSnapshot: async () => ({ ok: true, restoredFrom: 'local', snapshot: point.snapshot }),
      removeLocal: () => null,
      importJson: () => okResult([]),
    })
    expect(removeFails.ok).toBe(false)
    if (!removeFails.ok) expect(removeFails.stage).toBe('remove')

    const backfillFails = await restoreGuardedImport(point, [], {
      restoreSnapshot: async () => ({ ok: true, restoredFrom: 'local', snapshot: point.snapshot }),
      importJson: () => ({
        ok: false,
        imported: 0,
        updated: 0,
        alreadyExisted: 0,
        addedSiteIds: [],
        skippedInvalid: 0,
        error: 'x',
      }),
    })
    expect(backfillFails.ok).toBe(false)
    if (!backfillFails.ok) expect(backfillFails.stage).toBe('favorites')
  })
})

/* ------------------------------------------------------------------ *
 * ③ 按钮接线 + 三铁律静态守卫
 * ------------------------------------------------------------------ */

const BUTTON = readFileSync(
  `${SRC_ROOT}components/user-center/bookmark-import-button.tsx`,
  'utf8',
)
const LIB = readFileSync(`${SRC_ROOT}lib/guarded-favorites-import.ts`, 'utf8')
const IMPORTER = readFileSync(`${SRC_ROOT}components/bookmark-importer.tsx`, 'utf8')
const ROLLBACK = readFileSync(`${SRC_ROOT}lib/import-rollback-snapshot.ts`, 'utf8')

describe('书签按钮接线守卫', () => {
  it('改走统一入口且无直写点', () => {
    expect(BUTTON).toContain('guardedImportFavorites(')
    expect(BUTTON).not.toContain('.importJson(')
    expect(BUTTON).toContain('restoreGuardedImport(')
  })

  it('10MB 上限检查位于 readAsText 之前（超限未读文件）', () => {
    const checkIdx = BUTTON.indexOf('file.size > IMPORT_MAX_FILE_BYTES')
    const readIdx = BUTTON.indexOf('readAsText')
    expect(checkIdx).toBeGreaterThan(-1)
    expect(readIdx).toBeGreaterThan(-1)
    expect(checkIdx).toBeLessThan(readIdx)
    expect(BUTTON).toContain('未读取文件内容')
  })

  it('私密分层文案定版：未外发/未进公共 + 登录同步如实，禁绝对表述不宣称加密', () => {
    expect(BUTTON).toContain(
      '条为私密链接，导入过程未外发、未进公共收录；登录后会随你的收藏同步到你的账号',
    )
    expect(BUTTON).not.toContain('只存本机')
    expect(BUTTON).not.toContain('永不出端')
    expect(BUTTON).not.toContain('加密')
  })

  it('tier=memory 明示仅本次页面内可撤销 + 撤销 toast action', () => {
    expect(BUTTON).toContain("result.point?.tier === 'memory'")
    expect(BUTTON).toContain('仅本次页面内可撤销')
    expect(BUTTON).toContain('撤销本次导入')
    expect(BUTTON).toContain('ToastAction')
  })
})

describe('三铁律静态守卫', () => {
  it('统一入口 lib 无网络调用（隐私链接不出端）', () => {
    expect(LIB).not.toContain('fetch(')
    expect(LIB).not.toContain('XMLHttpRequest')
    expect(LIB).not.toContain('sendBeacon')
  })

  it('folders 读取已抽出导出、主链改 import 且无私有副本', () => {
    expect(ROLLBACK).toContain('export function readCurrentFoldersForRollback')
    expect(IMPORTER).toContain('readCurrentFoldersForRollback,')
    expect(IMPORTER).not.toContain('const readCurrentFoldersForRollback')
  })
})
