/**
 * Batch 3 第 8 项 P2 · 体验收尾。
 *
 * 锁：
 *   - manifest 加 /offline 快捷方式（事实源 apps/web-overlay/src/app/manifest.ts）
 *   - /offline 标题过滤：只过滤本机快照标题（最近访问 + 收藏 + 稍后再看/续播），
 *     不调 /api/search、不建全文索引，占位文案写明「仅搜本机内容」
 *   - data-prefetch-target 认领：Provider 扫描时优先处理带标记的卡片链接
 *     （选了「认领」而非「删除」：标记在外站卡片链接上，与 A0 预连接扫描
 *     天然匹配，改动只是调整扫描顺序；删除则丢掉卡片优先级的语义）
 *   - speculative-prerender 去留：保留 + 文件头注明「仅演示用、生产不用」，
 *     守卫钉死生产代码无调用方（选了保留而非删除：删除要动演示页，
 *     演示页由 algorithm-lab-structure.test.ts 与 e2e 双守卫锁定）
 *   - P1 遗留：场景切换成功后发事件，Provider 空闲预取目标场景首页 1 条
 *   - P0 遗留：/me/data「离线可看」改成「元数据已存本机」，守卫钉死不再出现
 *
 * 体例：纯函数直接测，组件接线用源码守卫（仿 route-prefetch.test.ts）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  SCENE_SWITCHED_EVENT,
  buildSceneLandingCandidate,
  createRoutePrefetchSession,
  pickIdlePrefetchCandidate,
  MAX_POINTER_PREFETCH_TARGETS,
  takePointerPrefetchTargets,
} from '@/lib/route-prefetch'
import { matchesOfflineTitle } from '@/lib/offline-shell'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

/** 定位仓库根下的文件（core 事实源等不在 overlay 里的文件） */
function repoSource(rel: string): string {
  const hit = resolve(HERE, '..', '..', '..', rel)
  if (!existsSync(hit)) throw new Error('无法定位仓库文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('matchesOfflineTitle：只过滤本机标题', () => {
  it('空查询不过滤', () => {
    expect(matchesOfflineTitle('任意标题', '')).toBe(true)
    expect(matchesOfflineTitle('任意标题', '   ')).toBe(true)
  })

  it('子串匹配，去空格、大小写不敏感', () => {
    expect(matchesOfflineTitle('React 官方文档', 'react')).toBe(true)
    expect(matchesOfflineTitle('React 官方文档', ' 官方 ')).toBe(true)
    expect(matchesOfflineTitle('React 官方文档', 'Vue')).toBe(false)
  })
})

describe('manifest：/offline 快捷方式', () => {
  it('shortcuts 里有离线阅读 /offline，既有三条不动', () => {
    const src = overlaySource('src/app/manifest.ts')
    expect(src).toContain("{ name: '离线阅读', url: '/offline' }")
    expect(src).toContain("url: '/hot'")
    expect(src).toContain("url: '/tags'")
    expect(src).toContain("url: '/favorites'")
  })
})

describe('/offline 标题过滤：三个分区共用同一查询，不调搜索接口', () => {
  it('过滤框在客户端容器里，占位文案写明仅搜本机内容', () => {
    const src = overlaySource('src/components/offline-content.tsx')
    expect(src).toContain('仅搜本机内容')
    expect(src).toContain('OfflineSnapshotSections query={query}')
    expect(src).toContain('OfflineRecentList query={query}')
    // 不调搜索接口：无 fetch 调用、无 '/api/search' 字面量
    //（文件头注释里「不调 /api/search」是约束说明，不算调用）
    expect(src).not.toMatch(/\bfetch\s*\(/)
    expect(src).not.toContain("'/api/search'")
    expect(src).not.toContain('"/api/search"')
    expect(src).not.toContain('已下载')
    expect(src).not.toContain('离线可播')
  })

  it('/offline 页挂客户端容器，不再直挂两个分区', () => {
    const page = overlaySource('src/app/offline/page.tsx')
    expect(page).toContain('OfflineContent')
    expect(page).not.toContain('OfflineSnapshotSections')
    expect(page).not.toContain('OfflineRecentList')
  })

  it('三个分区都用 matchesOfflineTitle 过滤标题，无匹配时不明说「还没有」', () => {
    const sections = overlaySource('src/components/offline-snapshot-sections.tsx')
    expect(sections).toContain('matchesOfflineTitle(f.title, query)')
    expect(sections).toContain('matchesOfflineTitle(row.title, query)')
    expect(sections).toContain('没有标题包含')
    expect(sections).not.toMatch(/\bfetch\s*\(/)
    expect(sections).not.toContain("'/api/search'")
    const recent = overlaySource('src/components/offline-recent-list.tsx')
    expect(recent).toContain('matchesOfflineTitle(v.title, query)')
    expect(recent).toContain('没有标题包含')
    expect(recent).not.toMatch(/\bfetch\s*\(/)
    expect(recent).not.toContain("'/api/search'")
  })
})

describe('data-prefetch-target 认领：Provider 扫描优先处理带标记的卡片链接', () => {
  it('navigation-card 三处标记都在（外站卡片链接），未被删除', () => {
    const card = overlaySource('src/components/navigation-card.tsx')
    // S2 迁移（2026-11-26）：标准档经 SiteCard overlayProps 传（对象字面量形态），
    // 紧凑/富卡仍是 JSX 属性形态——两种接线合计 3 处。
    const hits =
      (card.match(/data-prefetch-target="true"/g) ?? []).length +
      (card.match(/'data-prefetch-target': 'true'/g) ?? []).length
    expect(hits).toBe(3)
  })

  it('Provider 的 A0 扫描先扫标记链接、再补位普通 http 链接，仍只取前 12 个', () => {
    const src = overlaySource('src/components/predictive-prefetch-provider.tsx')
    const markedIdx = src.indexOf('a[data-prefetch-target="true"]')
    expect(markedIdx).toBeGreaterThan(-1)
    expect(markedIdx).toBeLessThan(src.indexOf('a[href^="http"]'))
    // 12 条上限已由共享 helper 执行，而不是先拼整页数组再截断。
    expect(src).toContain('const orderedLinks = takePointerPrefetchTargets(')
    expect(src).toContain('i < orderedLinks.length')
    expect(MAX_POINTER_PREFETCH_TARGETS).toBe(12)
    const marked = [1, 2, 3]
    expect(takePointerPrefetchTargets(marked, () => [2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]))
      .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    const full = Array.from({ length: 13 }, (_, index) => index)
    expect(takePointerPrefetchTargets(full, () => { throw new Error('满额时不应查普通链接') }))
      .toEqual(full.slice(0, 12))
  })
})

describe('场景切换后空闲预取目标场景首页 1 条（P1 遗留）', () => {
  it('事件名是常量，值为 navhub:scene-switched', () => {
    expect(SCENE_SWITCHED_EVENT).toBe('navhub:scene-switched')
    const lib = overlaySource('src/lib/route-prefetch.ts')
    expect(lib).toContain("export const SCENE_SWITCHED_EVENT = 'navhub:scene-switched'")
  })

  it('performSceneSwitch 成功时发事件（带 sceneId），失败 / 已是当前场景不发', () => {
    const src = overlaySource('src/components/scene-switcher.tsx')
    expect(src).toContain('SCENE_SWITCHED_EVENT')
    expect(src).toContain('detail: { sceneId: scene.id }')
    // 事件只在成功分支发：dispatch 出现在最后一个 return true 之前，
    // 而「已是当前场景」「切换失败」两个提前 return 在它之前。
    const dispatchIdx = src.indexOf('new CustomEvent(SCENE_SWITCHED_EVENT')
    const alreadyIdx = src.indexOf("title: '已是当前场景'")
    const failedIdx = src.indexOf("title: '场景切换失败，已恢复到切换前状态'")
    expect(dispatchIdx).toBeGreaterThan(alreadyIdx)
    expect(dispatchIdx).toBeGreaterThan(failedIdx)
  })

  it('Provider 接事件：空闲预取 buildSceneLandingCandidate 的 1 条候选', () => {
    const src = overlaySource('src/components/predictive-prefetch-provider.tsx')
    expect(src).toContain('addEventListener(SCENE_SWITCHED_EVENT, onSceneSwitched)')
    expect(src).toContain('buildSceneLandingCandidate(sceneId)')
    expect(src).toContain('pickIdlePrefetchCandidate([candidate]')
    expect(src).toContain('router.prefetch(picked.href)')
  })

  it('单候选拾取只认领 1 条，重复拾取不再认领', () => {
    const candidate = buildSceneLandingCandidate('s1')
    expect(candidate).toMatchObject({ href: '/scenes/s1', priority: 'low', source: 'scene-landing' })
    const session = createRoutePrefetchSession()
    const picked = pickIdlePrefetchCandidate([candidate!], session, {
      networkAllowed: true,
      currentHref: '/',
    })
    expect(picked?.href).toBe('/scenes/s1')
    expect(session.claimed.size).toBe(1)
    expect(
      pickIdlePrefetchCandidate([candidate!], session, { networkAllowed: true, currentHref: '/' }),
    ).toBeNull()
  })
})

describe('/me/data 文案诚实：不再出现「离线可看」', () => {
  it('视频卡片写「元数据已存本机」，全文件无「离线可看」', () => {
    const src = overlaySource('src/components/user-center/local-data-manager.tsx')
    expect(src).not.toContain('离线可看')
    expect(src).toContain('元数据已存本机')
  })
})
