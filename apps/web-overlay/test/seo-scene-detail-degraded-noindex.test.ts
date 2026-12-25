import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /scenes/[id] 收录口径（#844）：ok 态同样会降级——probe.data.degraded
 * 为部分检索失败（正文渲染降级提示），normalizeSceneDetail 把非数组
 * steps 归一为 [] 仍判 ok，siteCount 可为 0。此前 metadata 只对
 * scene.generated 下 noindex，真实标题的半成品/空壳快照会被 ISR
 * 缓存并收录。降级/空场景必须与 failed 降级壳（#869）同口径
 * noindex,follow；完整场景保持可索引、canonical 不变。静默回归
 * 运行时不报错，故读源码锁住（仿 seo-scenes-degraded-noindex）。
 */
describe('/scenes/[id] ok 态降级/空场景 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/scenes/[id]/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default async function SceneDetailPage'),
  )

  it('metadata 以 degraded/空 steps/零站点判定降级', () => {
    expect(metadata).toContain('const degradedOrEmpty =')
    expect(metadata).toContain(
      'Boolean(probe.data.degraded) || scene.steps.length === 0 || scene.siteCount === 0',
    )
  })

  it('generated 与降级/空场景同下 noindex,follow', () => {
    expect(metadata).toContain(
      '...(scene.generated || degradedOrEmpty ? { robots: { index: false, follow: true } } : {}),',
    )
  })

  it('canonical 不变，完整场景仍走真实标题描述', () => {
    expect(metadata).toContain('alternates: { canonical }')
    expect(metadata).toContain('sceneMetaTitle(scene.title)')
  })

  it('正文确有 degraded 降级提示（metadata 口径的前提）', () => {
    expect(page).toContain('const degraded = ok ? probe.data.degraded : null')
  })

  it('结构化数据与 metadata 同口径：noindex 态关闭面包屑与 ItemList LD', () => {
    // 此前 Breadcrumbs 只看 ok、ItemList 只看 scene 存在，generated/
    // degraded/空场景 noindex 页仍输出 BreadcrumbList + ItemList。
    expect(page).toContain('const indexable =')
    expect(page).toContain('!scene.generated &&')
    expect(page).toContain('!degraded &&')
    expect(page).toContain('scene.steps.length > 0 &&')
    expect(page).toContain('scene.siteCount > 0')
    expect(page).toContain('jsonLd={indexable}')
    expect(page).not.toContain('jsonLd={ok}')
    expect(page).toContain('{origin && scene && indexable ? (')
  })
})
