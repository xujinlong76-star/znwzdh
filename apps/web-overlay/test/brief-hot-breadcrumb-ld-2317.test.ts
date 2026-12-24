import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /brief 与 /hot BreadcrumbList 降级漏出守卫（fixall 2026-12-24 23:17，#844）。
 *
 * 两页均为条件收录：有真实条目可索引、降级/空壳 noindex,follow。
 * 原实现静态壳无条件挂 <Breadcrumbs>，noindex 态仍输出 BreadcrumbList
 * JSON-LD，与 breadcrumbs.tsx「noindex 页传 jsonLd={false}」口径冲突。
 * 修复后可见面包屑保留在静态壳（jsonLd={false}），BreadcrumbList 改按
 * 与 generateMetadata 同一可索引判定门控；这里锁判定同源防回潮。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('/brief 面包屑 LD 按可索引态门控', () => {
  const page = overlayFile('src/app/brief/page.tsx')

  it('静态壳可见面包屑关闭 LD，LD 走 BriefBreadcrumbLd 流式段', () => {
    expect(page).toContain('jsonLd={false}')
    expect(page).toContain('<BriefBreadcrumbLd />')
  })

  it('metadata 与 LD 共用 loadBriefSeoState 同一判定', () => {
    expect(page).toContain('const { brief, freshBriefIndexable, hotlistItems } = await loadBriefSeoState()')
    expect(page).toContain('const { indexable } = await loadBriefSeoState()')
    expect(page).toContain('if (!indexable || !origin) return null')
    expect(page).toContain('data={breadcrumbLd(origin, [')
  })
})

describe('/hot 面包屑 LD 按可索引态门控', () => {
  const page = overlayFile('src/app/hot/page.tsx')

  it('静态壳可见面包屑关闭 LD', () => {
    expect(page).toContain('jsonLd={false}')
  })

  it('HotBody 用与 metadata 同源的 getHotCounts 判定门控 BreadcrumbList', () => {
    expect(page).toContain('const counts = await getHotCounts()')
    expect(page).toContain('const indexable = counts !== null && counts.siteEntries + counts.pluginEntries > 0')
    expect(page).toContain('{origin && indexable ? (')
    expect(page).toContain('data={breadcrumbLd(origin, [')
  })
})
