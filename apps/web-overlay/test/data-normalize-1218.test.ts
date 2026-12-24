/**
 * 数据归一守卫（2026-12-18 人工测试 P2，实施线 E）。
 * 真实旧错：/brief 知乎抓取失败 828 小时仍整列展示旧缓存、头条标签
 * hot/new/refuteRumors 未本地化；/drama 搜索不过滤榜单、快照 6 天前
 * 无时效标注；/tags 同义词/大小写变体重复未归一；/graph 工具栏不
 * 换行溢出、开源只认精确「开源」标签漏标变体。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { localizeHotLabel } from '../src/lib/format-hot-value'
import {
  HOTLIST_CACHE_EXPIRED_MS,
  formatHotlistSubline,
  isHotlistCacheExpired,
} from '../src/lib/relative-time'
import { buildTagCloudPayload, dedupeTagCloudRows } from '../src/lib/tag-cloud-payload'
import {
  dramaSnapshotAge,
  filterRankingDramas,
  type UnifiedDrama,
} from '../src/lib/drama-unified'
import { isOpenSourceTags, resolveIsOpenSource } from '../src/lib/graph-polish'

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')
const HOUR = 3600_000
const NOW = Date.UTC(2026, 11, 18, 5, 0, 0)

describe('brief：标签本地化 + 过期缓存不冒充榜单', () => {
  it('英文热榜标签本地化，未知英文不原样露出，中文原样', () => {
    expect(localizeHotLabel('hot')).toBe('热')
    expect(localizeHotLabel('new')).toBe('新')
    expect(localizeHotLabel('refuteRumors')).toBe('辟谣')
    expect(localizeHotLabel('boiling')).toBe('沸')
    expect(localizeHotLabel('someUnknownFlag')).toBeNull()
    expect(localizeHotLabel('沸')).toBe('沸')
    expect(localizeHotLabel(null)).toBeNull()
    expect(localizeHotLabel('  ')).toBeNull()
  })

  it('828 小时旧缓存判定过期（48h 口径与简报精选一致），副行如实说不再展示', () => {
    expect(HOTLIST_CACHE_EXPIRED_MS).toBe(48 * HOUR)
    expect(isHotlistCacheExpired('stale', NOW - 828 * HOUR, NOW)).toBe(true)
    expect(isHotlistCacheExpired('stale', NOW - 47 * HOUR, NOW)).toBe(false)
    // 线137 brief：过期改纯年龄复判，ok+828h（刷新停滞）同样过期——
    // 旧断言 toBe(false) 正是「ok 永不过期」真实旧错，按新行为改写（R7）。
    expect(isHotlistCacheExpired('ok', NOW - 828 * HOUR, NOW)).toBe(true)
    expect(isHotlistCacheExpired('stale', null, NOW)).toBe(false)
    const sub = formatHotlistSubline('stale', NOW - 828 * HOUR, NOW)
    expect(sub).toContain('34 天')
    expect(sub).toContain('不再展示')
    expect(sub).not.toContain('下面是旧缓存')
  })

  it('brief 页过期源不渲染条目列、标签走本地化', () => {
    const page = read('apps/web-overlay/src/app/brief/page.tsx')
    expect(page).toContain('isHotlistCacheExpired')
    expect(page).toContain('localizeHotLabel(item.hotLabel)')
    expect(page).toContain('旧榜单已过期，不再展示')
    expect(page).not.toContain('{item.hotLabel}')
  })
})

describe('drama：搜索过滤榜单 + 快照时效', () => {
  const drama = (id: string, title: string, genre: string): UnifiedDrama =>
    ({ id, title, genres: [genre], format: 'live_action' }) as UnifiedDrama
  const list = [drama('dr_1', '家里家外', '年代'), drama('dr_2', '盛夏芬德拉', '爱情')]

  it('榜单按搜索词/题材过滤，无匹配为空（不回退全榜）', () => {
    expect(filterRankingDramas(list, '盛夏', '', 'all').map((d) => d.id)).toEqual(['dr_2'])
    expect(filterRankingDramas(list, '不存在的剧', '', 'all')).toEqual([])
    expect(filterRankingDramas(list, '', '年代', 'all').map((d) => d.id)).toEqual(['dr_1'])
    expect(filterRankingDramas(list, '', '', 'all')).toHaveLength(2)
  })

  it('快照年龄：今日/昨日/6 天前过期如实标注，坏日期不编', () => {
    expect(dramaSnapshotAge('2026-12-18', '2026-12-18')).toMatchObject({ days: 0, stale: false })
    expect(dramaSnapshotAge('2026-12-17', '2026-12-18')?.label).toContain('昨日')
    const old = dramaSnapshotAge('2026-12-12', '2026-12-18')
    expect(old).toMatchObject({ days: 6, stale: true })
    expect(old?.label).toContain('6 天前')
    expect(old?.label).toContain('不是今日榜单')
    expect(dramaSnapshotAge(null, '2026-12-18')).toBeNull()
    expect(dramaSnapshotAge('坏日期', '2026-12-18')).toBeNull()
  })

  it('榜单组件接收搜索词并过滤，页头徽章带时效', () => {
    const rankings = read('apps/web-overlay/src/components/drama-rankings-section.tsx')
    expect(rankings).toContain('filterRankingDramas')
    expect(rankings).toContain('query')
    const content = read('apps/web-overlay/src/components/drama-content.tsx')
    expect(content).toContain('<DramaRankingsSection unified={unified} query={query}')
    expect(content).toContain('dramaSnapshotAge')
  })
})

describe('tags：同义词/大小写/连字符变体归一去重', () => {
  it('dedupeTagCloudRows 合并变体、计数相加、规范名展示', () => {
    const rows = dedupeTagCloudRows([
      { id: 'a', name: 'AI视频', slug: 'ai视频', count: 10 },
      { id: 'b', name: '视频生成', slug: '视频生成', count: 5 },
      { id: 'c', name: 'react', slug: 'react', count: 3 },
      { id: 'd', name: 'React', slug: 'React', count: 2 },
      { id: 'e', name: '开源免费', slug: '开源免费', count: 4 },
      { id: 'f', name: '开源', slug: '开源', count: 6 },
    ])
    expect(rows).toHaveLength(3)
    const byName = new Map(rows.map((r) => [r.name, r]))
    expect(byName.get('AI 视频')?.count ?? byName.get('AI视频')?.count).toBe(15)
    expect(byName.get('React')?.count).toBe(5)
    expect(byName.get('开源')?.count).toBe(10)
  })

  it('buildTagCloudPayload 汇总按归一后口径（总数不重复计）', () => {
    const payload = buildTagCloudPayload([
      { name: 'AI编程', slug: 'ai编程', count: 8 },
      { name: 'ai-编程', slug: 'ai-编程', count: 2 },
      { name: '孤独标签', slug: '孤独标签', count: 1 },
    ])
    expect(payload?.summary.total).toBe(2)
    expect(payload?.tags).toHaveLength(1)
    expect(payload?.tags[0]?.count).toBe(10)
  })

  it('slug 保留 DB 真实值，不按规范名重算（拉丁/中文相邻名内链不 404）', () => {
    const rows = dedupeTagCloudRows([
      { id: 'x', name: 'E2E标签云标签', slug: 'e2e标签云标签', count: 3 },
      { id: 'y', name: 'AI编程', slug: 'ai编程', count: 8 },
      { id: 'z', name: 'ai-编程', slug: 'ai-编程', count: 2 },
    ])
    const e2e = rows.find((r) => r.count === 3)
    expect(e2e?.slug).toBe('e2e标签云标签')
    expect(e2e?.id).toBe('e2e标签云标签')
    const merged = rows.find((r) => r.count === 10)
    // 合并组取计数最高行的 DB slug
    expect(merged?.slug).toBe('ai编程')
  })

  it('客户端标签云取数同样归一（不只 SSR）', () => {
    const cloud = read('apps/web-overlay/src/components/tag-cloud.tsx')
    expect(cloud).toContain('dedupeTagCloudRows')
  })
})

describe('graph：工具栏不溢出 + 开源标注归一', () => {
  it('开源变体标签命中，自托管/免费单独不冒充开源', () => {
    expect(isOpenSourceTags(['开源'])).toBe(true)
    expect(isOpenSourceTags(['开源免费'])).toBe(true)
    expect(isOpenSourceTags(['#Open Source'])).toBe(true)
    expect(isOpenSourceTags(['open-source'])).toBe(true)
    expect(isOpenSourceTags(['自托管'])).toBe(false)
    expect(isOpenSourceTags(['免费'])).toBe(false)
    expect(isOpenSourceTags([])).toBe(false)
    expect(isOpenSourceTags(undefined)).toBe(false)
  })

  it('代码托管主机本身不等于开源项目，仓库路径才算', () => {
    expect(resolveIsOpenSource({ url: 'https://github.com' })).toBe(false)
    expect(resolveIsOpenSource({ url: 'https://github.com/facebook' })).toBe(false)
    expect(resolveIsOpenSource({ url: 'https://github.com/facebook/react' })).toBe(true)
    expect(resolveIsOpenSource({ url: 'https://gitlab.com' })).toBe(false)
    expect(resolveIsOpenSource({ url: 'https://example.com', openSource: true })).toBe(true)
    expect(resolveIsOpenSource({ url: 'https://github.com/a/b', openSource: false })).toBe(false)
  })

  it('组件用归一判定、工具栏可换行且不超宽', () => {
    const graph = read('apps/web-overlay/src/components/ecosystem-graph.tsx')
    expect(graph).toContain('isOpenSourceTags(s.tags)')
    expect(graph).not.toContain("=== '开源'")
    // 第 1 行工具栏须可换行（旧版 flex 不换行，窄屏标题+场景胶囊溢出）
    expect(graph).toContain('flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 sm:px-6 pt-2 pb-1.5 max-w-full')
  })
})
