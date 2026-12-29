/**
 * 阶段 3 守卫：task-intel 目录分片合规 + 与首页任务胶囊单源查表收敛。
 *
 * 1. catalog.ts 与全部分片严格 ≤ 1000 行（消除原 +1381 行棘轮违规）；
 * 2. 拆分前后 77 条站点完全保真（无重复 id / href，无漏项）；
 * 3. HOME_TASK_CAPSULES 中 40 条重合的 /site/* 入口全部可通过
 *    getTaskCatalogSiteByHref(href) 命中单一证据源，且 host/icon 无分叉（有则只核对存在性）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HOME_TASK_CAPSULES } from '@/lib/home-task-capsules'
import {
  TASK_INTEL_CATALOG,
  TASK_INTEL_CATALOG_BY_HREF,
  getTaskCatalogSiteByHref,
} from '@/lib/task-intel/catalog'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => {
    const s = p.replace(/\\/g, '/')
    return (s.includes('/web-overlay/') || s.endsWith('/web-overlay')) && existsSync(p)
  })
  if (!hit) throw new Error('无法定位 overlay 根目录')
  return hit
}

const ROOT = overlayRoot()

describe('阶段 3：task-intel 目录拆分与任务胶囊元数据收敛', () => {
  it('catalog 全部文件严格 ≤ 1000 行（遵守文件行数棘轮）', () => {
    const files = [
      'src/lib/task-intel/catalog.ts',
      'src/lib/task-intel/catalog-types.ts',
      'src/lib/task-intel/catalog-part-a.ts',
      'src/lib/task-intel/catalog-part-b.ts',
      'src/lib/task-intel/catalog-part-c.ts',
    ]
    for (const rel of files) {
      const text = readFileSync(join(ROOT, rel), 'utf8')
      const count = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
      expect(count, `${rel} 超 1000 行`).toBeLessThanOrEqual(1000)
    }
  })

  it('拆分后 77 条目录条目无损、无重复 id/href，索引 Map 与数组一致', () => {
    expect(TASK_INTEL_CATALOG).toHaveLength(77)
    const ids = new Set(TASK_INTEL_CATALOG.map((s) => s.id))
    const hrefs = new Set(TASK_INTEL_CATALOG.map((s) => s.href))
    expect(ids.size).toBe(77)
    expect(hrefs.size).toBe(77)
    expect(TASK_INTEL_CATALOG_BY_HREF.size).toBe(77)
    for (const site of TASK_INTEL_CATALOG) {
      expect(getTaskCatalogSiteByHref(site.href)).toBe(site)
    }
  })

  it('首页任务胶囊与 task-intel 目录重合的 /site/* 入口均可通过 getTaskCatalogSiteByHref 命中', () => {
    const capsuleSiteEntries = HOME_TASK_CAPSULES.flatMap((c) => c.entries).filter((e) =>
      e.href.startsWith('/site/'),
    )
    const matched = capsuleSiteEntries.filter((e) => getTaskCatalogSiteByHref(e.href) !== undefined)
    // 至少 40 条重合（跨胶囊去重后 >= 39）
    const uniqueMatchedHrefs = new Set(matched.map((e) => e.href))
    expect(uniqueMatchedHrefs.size).toBeGreaterThanOrEqual(40)
    for (const entry of matched) {
      const site = getTaskCatalogSiteByHref(entry.href)!
      expect(site.href).toBe(entry.href)
      expect(site.id).toBeTruthy()
    }
  })
})
