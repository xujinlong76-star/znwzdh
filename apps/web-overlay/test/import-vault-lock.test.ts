import { describe, expect, it } from 'vitest'
import {
  buildImportVaultItems,
  IMPORT_RECOVERY_KEY_ONCE_COPY,
  IMPORT_VAULT_CONFLICT_COPY,
  IMPORT_VAULT_ENVELOPE_APPROX_ITEM_LIMIT,
  IMPORT_VAULT_ENVELOPE_LIMIT_BYTES,
  IMPORT_VAULT_LOCK_BOUNDARY_COPY,
  IMPORT_VAULT_LOCK_PASSPHRASE_MIN_LENGTH,
  IMPORT_VAULT_TOO_LARGE_COPY,
} from '../src/lib/import-vault-lock'
import { generateBookmarkId } from '../src/lib/favorites-export-import'

describe('Step 4 加密上锁：私条 → VaultItem', () => {
  it('id 由 URL 指纹派生、folder 进 category、tags 原样透传', () => {
    const items = buildImportVaultItems(
      [
        { title: '示例站', url: 'https://example.com/a', folder: '常用', description: '描述', tags: ['工具'] },
        { title: '无文件夹', url: 'https://example.com/b', tags: [] },
      ],
      1700000000000,
    )
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: generateBookmarkId('https://example.com/a'),
      title: '示例站',
      url: 'https://example.com/a',
      description: '描述',
      category: '常用',
      tags: ['工具'],
      createdAt: 1700000000000,
    })
    expect(items[1]?.category).toBeUndefined()
    expect(items[1]?.tags).toEqual([])
  })

  it('同一 URL 两次映射 id 一致（指纹口径，不编新 id）', () => {
    const [a] = buildImportVaultItems([{ title: 'X', url: 'https://example.com/a', tags: [] }])
    const [b] = buildImportVaultItems([{ title: 'X2', url: 'https://example.com/a', tags: [] }])
    expect(a?.id).toBe(b?.id)
  })
})

describe('Step 4 加密上锁：承诺边界与上限文案（I5）', () => {
  it('边界文案写清加密只覆盖导入信封进云端、本地收藏仍为明文', () => {
    expect(IMPORT_VAULT_LOCK_BOUNDARY_COPY).toContain('加密覆盖的是本次导入的信封')
    expect(IMPORT_VAULT_LOCK_BOUNDARY_COPY).toContain('同步到云端金库')
    expect(IMPORT_VAULT_LOCK_BOUNDARY_COPY).toContain('本地收藏')
    expect(IMPORT_VAULT_LOCK_BOUNDARY_COPY).toContain('仍为明文')
    expect(IMPORT_VAULT_LOCK_BOUNDARY_COPY).toContain('不会因本次导入而自动变加密')
  })

  it('边界文案不含拔高表述：不写本地已加密、不写导入即加密落库', () => {
    for (const copy of [IMPORT_VAULT_LOCK_BOUNDARY_COPY]) {
      expect(copy).not.toContain('本地收藏已加密')
      expect(copy).not.toContain('导入即加密落库')
      expect(copy).not.toContain('已加密落库')
    }
  })

  it('超限文案点名 512KB 上限与约 1370 条，不许只弹通用错误', () => {
    expect(IMPORT_VAULT_ENVELOPE_LIMIT_BYTES).toBe(512 * 1024)
    expect(IMPORT_VAULT_ENVELOPE_APPROX_ITEM_LIMIT).toBe(1370)
    expect(IMPORT_VAULT_TOO_LARGE_COPY).toContain('512KB')
    expect(IMPORT_VAULT_TOO_LARGE_COPY).toContain('1370')
    expect(IMPORT_VAULT_TOO_LARGE_COPY).toContain('分批')
  })

  it('恢复密钥文案写清一次性展示、保存后不再全文显示', () => {
    expect(IMPORT_RECOVERY_KEY_ONCE_COPY).toContain('只在生成时显示一次')
    expect(IMPORT_RECOVERY_KEY_ONCE_COPY).toContain('不再全文显示')
  })

  it('冲突文案写清拉取合并 + 快照恢复两条路', () => {
    expect(IMPORT_VAULT_CONFLICT_COPY).toContain('拉取云端信封')
    expect(IMPORT_VAULT_CONFLICT_COPY).toContain('快照')
  })

  it('口令底线 6 位，与收藏导出页同口径', () => {
    expect(IMPORT_VAULT_LOCK_PASSPHRASE_MIN_LENGTH).toBe(6)
  })
})
