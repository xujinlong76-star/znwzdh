/**
 * Wave C 第 15 项守卫：`/sites` 默认“收录顺序”必须是真收录顺序。
 *
 * 根因（实测，非猜测）：默认档以前是“中枢返回顺序”，而中枢 ORDER BY 是
 * `sort ASC, weight DESC, trend_score DESC, id ASC`——sort 是 0–72 的手工分桶
 * （单桶约 210 站）、weight 与 trend_score 在当前库里全是 0，桶内实际是 UUID
 * 升序，在人眼里就是随机；且 trend_score 由 recompute_rank 每小时重写，一旦有
 * 了真实点击/收藏信号，默认顺序每小时洗一次牌。首屏 60 条里 createdAt 逆序
 * 23/59 对，真按 createdAt 升序排前 5 与实际前 5 完全不同（见 data/c15/NOTES.md）。
 * 修法：默认档改按 `(createdAt ?? 0) ASC, id ASC`，与输入顺序、取数顺序、热度
 * 任务都无关；SSR（loadSitesPage）与 BFF（/api/sites/catalog）双处接线。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  compareDirectoryDefaultOrder,
  sortDirectoryCatalog,
  type DirectoryCatalogSite,
} from '../src/lib/sites-directory-filter'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function site(partial: Partial<DirectoryCatalogSite> & { id: string }): DirectoryCatalogSite {
  return {
    title: 'Site',
    url: 'https://example.com/',
    description: null,
    iconKey: null,
    categoryId: 'reg-ai-tools',
    tags: [],
    createdAt: null,
    ...partial,
  }
}

describe('C15 默认档：真收录顺序（createdAt 升序 + id 决胜）', () => {
  it('按 createdAt 升序；同毫秒按 id 升序决胜', () => {
    const sites = [
      site({ id: 'late', title: 'Late', createdAt: 300 }),
      site({ id: 'z-tie', title: 'ZTie', createdAt: 200 }),
      site({ id: 'early', title: 'Early', createdAt: 100 }),
      site({ id: 'a-tie', title: 'ATie', createdAt: 200 }),
    ]
    expect(sortDirectoryCatalog(sites, 'default').map((s) => s.id)).toEqual([
      'early',
      'a-tie',
      'z-tie',
      'late',
    ])
  })

  it('与输入顺序无关：同一集合两种打乱 → 同一输出', () => {
    const mk = () => [
      site({ id: 'm', createdAt: 200 }),
      site({ id: 'a', createdAt: 100 }),
      site({ id: 'z', createdAt: 200 }),
      site({ id: 'b', createdAt: 100 }),
      site({ id: 'n', createdAt: null }),
      site({ id: 'k', createdAt: 300 }),
    ]
    const perm1 = [mk()[5], mk()[0], mk()[4], mk()[2], mk()[3], mk()[1]]
    const perm2 = [mk()[2], mk()[3], mk()[5], mk()[1], mk()[4], mk()[0]]
    const expected = ['n', 'a', 'b', 'm', 'z', 'k']
    expect(sortDirectoryCatalog(perm1, 'default').map((s) => s.id)).toEqual(expected)
    expect(sortDirectoryCatalog(perm2, 'default').map((s) => s.id)).toEqual(expected)
  })

  it('缺失 createdAt 按 0（最旧，与 newest 档同一约定）', () => {
    const sites = [
      site({ id: 'dated', createdAt: 100 }),
      site({ id: 'no-date', createdAt: null }),
    ]
    expect(sortDirectoryCatalog(sites, 'default').map((s) => s.id)).toEqual(['no-date', 'dated'])
  })

  it('比较器只读 id / createdAt；排序不动原数组', () => {
    expect(compareDirectoryDefaultOrder({ id: 'b', createdAt: 100 }, { id: 'a', createdAt: 100 })).toBeGreaterThan(0)
    expect(compareDirectoryDefaultOrder({ id: 'a', createdAt: null }, { id: 'a', createdAt: 100 })).toBeLessThan(0)
    const sites = [site({ id: 'b', createdAt: 300 }), site({ id: 'a', createdAt: 100 })]
    const out = sortDirectoryCatalog(sites, 'default')
    expect(out).not.toBe(sites)
    expect(sites.map((s) => s.id)).toEqual(['b', 'a'])
  })
})

describe('C15 接线守卫：SSR 与 BFF 双处都按默认档排序', () => {
  it('loadSitesPage 取到全量后先排好序再算总页数/切片', () => {
    const src = overlayFile('src/app/sites/sites-directory.tsx')
    expect(src).toContain('compareDirectoryDefaultOrder')
    expect(src).toContain('[...catalog.items].sort(compareDirectoryDefaultOrder)')
    expect(src).toContain('all: ordered')
  })

  it('BFF /api/sites/catalog 下发前先排好序', () => {
    const src = overlayFile('src/app/api/sites/catalog/route.ts')
    expect(src).toContain('compareDirectoryDefaultOrder')
    expect(src).toContain('[...catalog.items].sort(compareDirectoryDefaultOrder).map(stripDirectoryCatalogSite)')
  })
})
