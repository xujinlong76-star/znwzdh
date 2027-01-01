import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * marketplace preview JSON-LD 漏出守卫（fixall 2026-12-24 22:17，#844）。
 *
 * `/marketplace/[slug]/preview` 是 noindex,nofollow 的作者/管理员通道，
 * 但父 layout 同时包裹详情与 preview 且拿不到子路由信息，原实现无条件
 * 输出 BreadcrumbList + SoftwareApplication JSON-LD：未上架插件信息进
 * SSR 结构化数据，与 preview「未上架信息不外露」及 breadcrumbs.tsx
 * 「noindex 页 jsonLd={false}」口径冲突；详情 'failed' 降级 noindex
 * 壳的 BreadcrumbList 同样漏出。chrome 已下移详情页并按可收录态门控，
 * 这里锁三件事防回潮。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('marketplace [slug] layout 不再输出 JSON-LD', () => {
  const layout = overlayFile('src/app/marketplace/[slug]/layout.tsx')

  it('layout 只透传 children，无 Breadcrumbs/JsonLd/softwareApplicationLd', () => {
    // 只挡真实用法（import/JSX/调用），注释里提这些词是背景说明
    expect(layout).not.toMatch(/from '@\/components\/breadcrumbs'/)
    expect(layout).not.toMatch(/from '@\/components\/json-ld'/)
    expect(layout).not.toMatch(/softwareApplicationLd\(/)
    expect(layout).not.toMatch(/loadPluginDetail\(/)
    expect(layout).not.toContain('<Breadcrumbs')
  })
})

describe('详情页 chrome 按可收录态门控', () => {
  const page = overlayFile('src/app/marketplace/[slug]/page.tsx')

  it('面包屑 jsonLd 与 probe.status === ok 同源', () => {
    expect(page).toContain("const indexable = probe.status === 'ok'")
    expect(page).toContain('jsonLd={indexable}')
  })

  it('SoftwareApplication 只在 origin 且插件取数成功时输出', () => {
    expect(page).toMatch(/\{origin && plugin \? \(/)
    expect(page).toContain('softwareApplicationLd(origin,')
  })
})

describe('preview 通道零 JSON-LD', () => {
  const preview = overlayFile('src/app/marketplace/[slug]/preview/page.tsx')

  it('preview 页不引用 Breadcrumbs/JsonLd 且保持 noindex,nofollow', () => {
    expect(preview).not.toMatch(/from '@\/components\/breadcrumbs'/)
    expect(preview).not.toMatch(/from '@\/components\/json-ld'/)
    expect(preview).not.toContain('<Breadcrumbs')
    expect(preview).not.toContain('<JsonLd')
    expect(preview).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/)
  })
})
