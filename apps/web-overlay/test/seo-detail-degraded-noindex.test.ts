import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 详情页降级壳收录口径守卫（#844，每小时维护 2026-12-22 15:28）。
 *
 * collections/[slug]（failed）与 marketplace/[slug]（非 ok）的降级分支
 * 返回通用标题薄壳且两族均进 sitemap；中枢抖动时薄壳会被 ISR 当正常
 * 快照落盘，无 robots 章则爬虫在缓存窗口内拿到可索引空页。口径与
 * site/[id] 降级分支一致：noindex, follow，正常快照覆盖后自愈。
 * 这是「读源码才能发现」的静默回归：robots 少一行，运行时不报错。
 */
function page(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
}

describe('详情页降级壳 noindex 口径', () => {
  it('collections/[slug] failed 分支带 noindex, follow，且只此一处', () => {
    const src = page('../src/app/collections/[slug]/page.tsx')
    const branch = src.slice(src.indexOf("if (probe.status === 'failed')"))
    expect(branch).toContain("title: '合集详情'")
    expect(branch).toContain("robots: 'noindex, follow'")
    expect(src.match(/robots: 'noindex, follow'/g)).toHaveLength(1)
  })

  it('marketplace/[slug] 非 ok 分支带 noindex, follow，且只此一处', () => {
    const src = page('../src/app/marketplace/[slug]/page.tsx')
    const branch = src.slice(src.indexOf("if (probe.status !== 'ok')"))
    expect(branch).toContain("title: '插件详情与安装'")
    expect(branch).toContain("robots: 'noindex, follow'")
    expect(src.match(/robots: 'noindex, follow'/g)).toHaveLength(1)
  })
})
