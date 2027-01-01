import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * /similar/[domain] 页面层降级缓存守卫（2026-12-28 fixall，#1779 未覆盖项）：
 * loadSimilarReport 曾无条件 cacheLife 300/3600/86400——中枢抖动时
 * 空报告（target=null / items=0）被长缓存，中枢恢复后平替页仍持续
 * notFound 约 1 小时。契约：有效报告（有 target 且 items>0）保持
 * 300/3600/86400；空/降级报告短命 homeCacheLife(true)=5/5/30。
 * 合法零命中由 proxy gateSimilar 的 60s 判定缓存拦截，不靠页面长缓存。
 */
describe('/similar/[domain] 空报告不进 3600s 长缓存', () => {
  const src = read('src/app/similar/[domain]/page.tsx')

  it('先取报告再按有效性选 cacheLife', () => {
    expect(src).toContain('const report = await lookupSimilarSitesServer(domain, { limit })')
    expect(src).toContain(
      'const valid = Boolean(report?.target) && (report?.items.length ?? 0) > 0',
    )
  })

  it('有效报告守 300/3600/86400，降级报告短命', () => {
    expect(src).toContain(
      'cacheLife(valid ? { stale: 300, revalidate: 3600, expire: 86400 } : homeCacheLife(true))',
    )
    expect(src).toContain("import { homeCacheLife } from '@/lib/server/home-cache-life'")
  })

  it('无无条件长缓存残留', () => {
    expect(src).not.toContain('cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })')
  })
})

describe('/hot 分类名表失败不进 3600s 长缓存（同族扫描命中）', () => {
  const src = read('src/app/hot/page.tsx')

  it('loadCategoryNames 按取数成败选 cacheLife', () => {
    expect(src).toContain('categoriesRes?.length')
    expect(src).toContain(': homeCacheLife(true),')
  })

  it('无无条件长缓存残留', () => {
    expect(src).not.toContain('cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })')
  })
})
