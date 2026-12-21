import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { decideSimilarGate, planDetailGate } from '../src/lib/detail-gate'

/**
 * /similar/[domain] 软 404 守卫（2026-12-22 深扫 P1）。
 *
 * 旧口径：零命中仅 robots noindex，页面无 notFound()，generateMetadata
 * 为任意域名生成「最相似/平替推荐」标题——任意拼出的域名都是 200 薄壳，
 * 无限软 404 空间。新口径与 A-03 v2 详情闸同构：
 * - proxy 存在性闸渲染前判定：hub lookup 成功且 items=0 → 真 404；
 *   有命中放行（200 可索引）；lookup 失败/形状异常 fail-open 放行，
 *   绝不把上游抖动误杀成 404；
 * - 页面与 generateMetadata 同口径 notFound() 兜底（闸放行后的
 *   noindex 兜底，零命中不再生成假实体标题）；
 * - 构建哨兵 __cc-prerender__ 闸放行、页面预渲染 404 壳，不 500。
 */
describe('/similar/[domain] 软404：proxy 存在性闸分诊', () => {
  it('域名段进 similar 判定，列表页与多段路径放行', () => {
    expect(planDetailGate('/similar/cursor.com')).toEqual({
      kind: 'similar',
      domain: 'cursor.com',
    })
    expect(planDetailGate('/similar')).toEqual({ kind: 'pass' })
    expect(planDetailGate('/similar/a/b')).toEqual({ kind: 'pass' })
  })

  it('构建哨兵放行（预渲染 404 壳供构建校验，不进 hub 判定）', () => {
    expect(planDetailGate('/similar/__cc-prerender__')).toEqual({ kind: 'pass' })
  })

  it('坏编码直接 404（与其它详情段同口径，不变 500）', () => {
    expect(planDetailGate('/similar/%E0%A4%A')).toEqual({ kind: 'notfound' })
  })
})

describe('/similar/[domain] 软404：lookup 判定', () => {
  it('lookup 成功且零命中 → 真 404', () => {
    expect(decideSimilarGate({ lookupOk: true, itemCount: 0 })).toBe('notfound')
  })

  it('有命中 → 放行 200 可索引', () => {
    expect(decideSimilarGate({ lookupOk: true, itemCount: 1 })).toBe('pass')
    expect(decideSimilarGate({ lookupOk: true, itemCount: 24 })).toBe('pass')
  })

  it('lookup 失败/形状异常 → fail-open 放行给页面降级', () => {
    expect(decideSimilarGate({ lookupOk: false, itemCount: 0 })).toBe('pass')
  })
})

describe('/similar/[domain] 软404：页面与 metadata 兜底', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

  it('页面零命中 notFound()，不再只靠 noindex 薄壳', () => {
    const page = read('../src/app/similar/[domain]/page.tsx')
    expect(page).toContain("import { notFound } from 'next/navigation'")
    // generateMetadata 与页面体两处同口径（与 category/collections 一致）
    expect(page.match(/notFound\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(page).toMatch(/items\.length === 0/)
  })

  it('哨兵仍由 generateStaticParams 预渲染（构建不 500）', () => {
    const page = read('../src/app/similar/[domain]/page.tsx')
    expect(page).toContain("'__cc-prerender__'")
    expect(page).toContain('generateStaticParams')
  })
})
