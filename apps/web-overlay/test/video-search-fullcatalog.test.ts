/**
 * /videos 搜索全量目录守卫（fullscan-1211 H1）。
 *
 * 缺陷：搜索索引只用首屏切片 navigationData 构建，全量池 loadFullCatalog
 * 拉回后只替换检索池、不重建索引——切片外约 84% 视频永远搜不到；
 * 字幕搜索与推荐池同病；平台/时长筛选在切片上过滤会把「前 10 条不匹配、
 * 第 11 条后有匹配」的子分类整体丢弃。
 *
 * 守卫口径：
 *  ① searchIndex 必须以全量目录（fullCatalogRef，加载后）为源构建，
 *     且依赖 catalogVersion 以便全量到达后重建；
 *  ② 字幕条目与 videoById 必须取全量目录（加载后）；
 *  ③ 平台/时长筛选激活时必须触发全量加载并在全量上过滤。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
function loadSource(rel: string): string {
  const candidates = [
    resolve(HERE, '..', rel),
    resolve(HERE, '..', '..', 'web-overlay', rel),
  ]
  const hit = candidates.find(p => { try { readFileSync(p, 'utf8'); return true } catch { return false } })
  if (!hit) throw new Error('File not found: ' + rel)
  return readFileSync(hit, 'utf8')
}

const contentSource = loadSource('src/components/video-content.tsx')

describe('videos 搜索全量目录（H1）', () => {
  it('searchIndex 以全量目录为源并随 catalogVersion 重建', () => {
    const m = contentSource.match(/const searchIndex = useMemo\(([\s\S]*?)\n    \)/)
    expect(m, 'searchIndex useMemo 应存在').toBeTruthy()
    const block = m![1]
    expect(block).toContain('buildVideoSearchIndex(effectiveCatalog)')
    expect(block).not.toMatch(/buildVideoSearchIndex\(navigationData\)/)
    const eff = contentSource.match(/const effectiveCatalog = useMemo<NavigationData>\(([\s\S]*?)\n    \}, \[/)
    expect(eff, 'effectiveCatalog 应存在').toBeTruthy()
    expect(eff![1]).toContain('fullCatalogRef.current')
    expect(contentSource).toMatch(/effectiveCatalog[\s\S]{0,400}catalogVersion/)
  })

  it('字幕条目与 videoById 取全量目录', () => {
    expect(contentSource).toMatch(/collectBuiltinCaptionEntries\(\s*(fullCatalog|searchCatalog|effectiveCatalog)/)
    const byId = contentSource.match(/const videoById = useMemo\(([\s\S]*?)\n    \}, \[/)
    expect(byId).toBeTruthy()
    expect(byId![1]).toMatch(/fullCatalog|searchCatalog|effectiveCatalog/)
  })

  it('筛选激活时触发全量加载', () => {
    expect(contentSource).toMatch(/durationFilter !== 'all' \|\| platformFilter !== 'all'[\s\S]{0,200}loadFullCatalog/)
  })
})
