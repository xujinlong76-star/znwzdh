import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /pub/[slug] 收录口径（#844）：failed 降级壳已有 noindex,follow，
 * 但 ok 态此前不看条目数。发布时 API 要求 items>0，详情 GET 却实时
 * resolvePublicPageItems——站点事后下架/删除/取消收藏后可 ok 返回
 * 空清单，只剩标题与「收录了 0 个站点」的薄页仍可索引并被 ISR
 * 缓存。空清单必须与降级壳同口径 noindex,follow；有条目保持
 * 可索引、canonical 不变。静默回归运行时不报错，故读源码锁住
 * （仿 seo-scene-detail-degraded-noindex）。
 */
describe('/pub/[slug] ok 态空清单 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/pub/[slug]/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default async function PublicPage'),
  )

  it('ok 态以 count===0 下 noindex,follow', () => {
    expect(metadata).toContain('const count = probe.data.items.length')
    expect(metadata).toContain(
      '...(count === 0 ? { robots: { index: false, follow: true } } : {}),',
    )
  })

  it('failed 降级壳 noindex 口径不回退', () => {
    expect(metadata).toContain("if (probe.status === 'failed')")
    expect(metadata).toContain('robots: { index: false, follow: true }')
  })

  it('canonical 不变，有条目仍走真实标题', () => {
    expect(metadata).toContain('alternates: { canonical }')
    expect(metadata).toContain('title: clampMetaTitle(page.title)')
  })
})
