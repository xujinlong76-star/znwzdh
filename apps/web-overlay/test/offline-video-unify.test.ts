import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  legacyPackageToOfflineItem,
  mergeOfflineItems,
} from '@/lib/offline-video-cache'
import type { NavigationSubItem } from '@/types/navigation'

/**
 * M3 守卫（2026-12-11 全站深扫）：视频「离线缓存」曾是双存储
 * （卡片写 offline-video-cache、播放器对话框写 video-offline-storage），
 * 两边互不可见且对话框无播放动作。统一后：旧包迁移成统一条目、
 * 合并去重、对话框只走统一存储且每行可播放。
 */

const item = (id: string, title = id): NavigationSubItem => ({
  id,
  title,
  href: `https://example.com/${id}`,
})

describe('legacyPackageToOfflineItem', () => {
  it('旧元数据包转成可播放的统一条目', () => {
    const converted = legacyPackageToOfflineItem({
      videoId: 'v1',
      title: '旧视频',
      downloadedAt: 1700000000000,
    })
    expect(converted.id).toBe('v1')
    expect(converted.title).toBe('旧视频')
    expect(converted.href).toContain('/videos/player?id=v1')
  })

  it('标题缺失时用占位标题不崩', () => {
    const converted = legacyPackageToOfflineItem({ videoId: 'v2' })
    expect(converted.id).toBe('v2')
    expect(converted.title.length).toBeGreaterThan(0)
  })
})

describe('mergeOfflineItems', () => {
  it('同 id 以既有条目为准（不覆盖完整元数据）', () => {
    const merged = mergeOfflineItems([item('v1', '完整条目')], [item('v1', '旧包标题'), item('v2')])
    expect(merged.map((i) => i.id)).toEqual(['v1', 'v2'])
    expect(merged[0].title).toBe('完整条目')
  })
})

describe('离线管理器走统一存储', () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components/video-offline-manager.tsx'),
    'utf8',
  )

  it('不再引用旧双存储 video-offline-storage', () => {
    expect(source).not.toContain('video-offline-storage')
    expect(source).toContain('offline-video-cache')
  })

  it('列表每行有播放动作且文案明示仅保存条目信息', () => {
    expect(source).toContain('/videos/player?id=')
    expect(source).toContain('播放仍需联网')
  })
})

describe('删除/清空双后端同清（防兜底复活）', () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/lib/offline-video-cache.ts'),
    'utf8',
  )

  it('removeOfflineVideo 的 finally 清 localStorage 兜底', () => {
    const fn = source.slice(source.indexOf('export async function removeOfflineVideo'))
    const body = fn.slice(0, fn.indexOf('\n}\n'))
    expect(body).toContain('finally')
    expect(body.slice(body.indexOf('finally'))).toContain('lsRemove(id)')
  })

  it('clearOfflineCache 的 finally 清 localStorage 兜底', () => {
    const fn = source.slice(source.indexOf('export async function clearOfflineCache'))
    expect(fn.slice(fn.indexOf('finally'))).toContain('lsClear()')
  })
})

describe('旧库迁移失败不删库（防读失败丢清单）', () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/lib/offline-video-cache.ts'),
    'utf8',
  )
  const fn = source.slice(source.indexOf('export async function migrateLegacyOfflinePackages'))
  const body = fn.slice(0, fn.indexOf('\n}\n'))

  it('读旧库失败与空库区分，失败早退不删库', () => {
    expect(body.match(/resolve\(null\)/g)?.length).toBeGreaterThanOrEqual(3)
    expect(body.indexOf('if (packages === null) return 0')).toBeGreaterThan(-1)
    expect(body.indexOf('if (packages === null) return 0')).toBeLessThan(
      body.indexOf('deleteDatabase'),
    )
  })

  it('脏包与未落盘时保留旧库，校验都在删库之前', () => {
    expect(body).toContain("typeof pkg?.videoId === 'string'")
    expect(body.indexOf('valid.length !== packages.length')).toBeLessThan(
      body.indexOf('deleteDatabase'),
    )
    expect(body.indexOf('afterIds.has(item.id)')).toBeLessThan(body.indexOf('deleteDatabase'))
  })
})
