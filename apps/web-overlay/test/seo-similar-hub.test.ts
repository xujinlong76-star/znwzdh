import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /similar 平替枢纽页收录口径守卫（#844，fixall 2026-12-18 00:47 周期）。
 *
 * 背景：该页可索引、标题面向「平替/相似网站」，但此前
 * - ?q= 变体无 canonical 归一、无 robots 限制，og:url 带查询串，
 *   无限查询组合的薄页（结果全在客户端岛）可进索引；
 * - pageShareMetadata 是 async 工厂，本页漏 await，展开 Promise
 *   导致 og/twitter 整组丢失；
 * - SSR 正文只有面包屑 + 客户端岛骨架，无 H1、无站内内链。
 *
 * 口径：无 q 枢纽页可索引、canonical 自指；?q= 变体 noindex,follow
 * 且 canonical 归一 /similar（同 /search），长尾由 /similar/[domain]
 * 服务端页承接。进 sitemap STATIC_PATHS 待 sitemap-entries.ts
 * 在途 PR 合入后跟进，本守卫不锁 sitemap 清单。
 */
describe('/similar 平替枢纽页收录口径', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
  const page = read('../src/app/similar/page.tsx')

  it('canonical 恒归一 /similar，og:url 不带查询串', () => {
    expect(page).toContain("alternates: { canonical: '/similar' }")
    expect(page).toContain("url: '/similar'")
    expect(page).not.toContain('similar?q=')
  })

  it('?q= 变体 noindex,follow，无 q 枢纽页不设 robots 限制', () => {
    expect(page).toMatch(
      /\.\.\.\(q \? \{ robots: \{ index: false, follow: true \} \} : \{\}\)/,
    )
  })

  it('pageShareMetadata 必须 await（async 工厂，漏 await 丢 og/twitter）', () => {
    expect(page).toContain('...(await pageShareMetadata({')
    expect(page).not.toMatch(/\.\.\.pageShareMetadata\(/)
  })

  it('SSR 正文含 H1 与任务锚文本内链，目标均为真实路由', () => {
    expect(page).toContain('<h1')
    expect(page).toContain('相似网站发现与竞品平替分析')
    const hrefs = [...page.matchAll(/href: '(\/[^']+)'/g)].map((m) => m[1])
    expect(hrefs.length).toBeGreaterThanOrEqual(4)
    for (const href of hrefs) {
      const route = `../src/app${href}/page.tsx`
      expect(
        existsSync(fileURLToPath(new URL(route, import.meta.url))),
        `${href} 应有真实路由 ${route}`,
      ).toBe(true)
    }
    // 锚文本用任务词，不用泛词
    expect(page).not.toMatch(/label: '(点击|更多|查看|详情)'/)
  })

  it('?q= noindex 态关闭 BreadcrumbList，判定与 metadata 同源', () => {
    // 此前正文 Breadcrumbs 无条件输出 BreadcrumbList，?q= 薄页
    // noindex 仍带结构化数据，与 brief/hot、tags 等已修面口径不一致。
    // q 归一化抽为 parseSimilarQuery，metadata 与面包屑共用同一判定。
    expect(page).toContain('async function parseSimilarQuery')
    expect(page).toContain('const q = await parseSimilarQuery(searchParams)')
    expect(page).toContain('<Breadcrumbs jsonLd={!q} items={SIMILAR_CRUMBS} />')
    // searchParams 读取隔离在 Suspense 内，静态壳不被拖成动态渲染；
    // fallback 只渲染可见面包屑，不输出 JSON-LD。
    expect(page).toContain(
      '<Suspense fallback={<Breadcrumbs jsonLd={false} items={SIMILAR_CRUMBS} />}>',
    )
    expect(page).toContain('<SimilarBreadcrumbs searchParams={searchParams} />')
    // 可见面包屑保留
    expect(page).toContain("{ label: '相似网站发现', path: '/similar' }")
  })
})
