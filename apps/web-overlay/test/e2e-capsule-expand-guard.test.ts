/**
 * E2E 胶囊改版过期守卫（2026-12-29 分诊，self30-1229-0727/e2e-triage.md）。
 *
 * #1666 首页胶囊改版后传统分类默认折叠、未展开时分类网格/标准卡不进
 * DOM。responsive-matrix / mobile-layout / home-brand-icons 三处 E2E
 * 因此过期（量测抓到胶囊网格、操作栏与豆包卡不存在），diy-layout 1.4
 * 悬停隐藏 flaky（hover 前未滚入视口、编辑层 chunk/engaged 门无重试）。
 * 修复口径：先展开传统分类再断言原意图，禁止删断言/放宽恒真。
 *
 * 本文件守卫：
 * 1) 列数解析器识视口断点（旧解析器对胶囊网格 1366 推导 1≠实际 4，
 *    先红后绿）；容器断点与未知变体 loud fail 不回退；
 * 2) 三个 spec 含 expandLegacyCategories 接入（防回退到折叠假设）；
 * 3) diy 1.4 含 scrollIntoViewIfNeeded + 重试 hover（与 1.1 同型）；
 * 4) navigation.json 本地品牌图标路径在 public 下文件存在
 *    （home-brand-icons 原始根因即映射指向不存在文件）。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expectedColumnsForWidth } from '../../../e2e/grid-columns'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay（apps/web-overlay/test）与镜像（apps/web/test）两布局同深 */
const ROOT = resolve(HERE, '../../..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

describe('expectedColumnsForWidth 视口/容器断点解析', () => {
  const capsule = 'grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4'
  it('胶囊网格视口断点：390→1、800→2、1366→4', () => {
    expect(expectedColumnsForWidth(capsule, 390, 390)).toBe(1)
    expect(expectedColumnsForWidth(capsule, 800, 800)).toBe(2)
    // 旧解析器此处推导 1（不识 lg:），与实际 4 列不符即分诊实证的误报
    expect(expectedColumnsForWidth(capsule, 1026, 1366)).toBe(4)
  })
  it('容器任意值断点：1068→4、500→2、390→1', () => {
    const cls = 'grid-cols-1 @[420px]:grid-cols-2 @[680px]:grid-cols-3 @[960px]:grid-cols-4'
    expect(expectedColumnsForWidth(cls, 1068, 1366)).toBe(4)
    expect(expectedColumnsForWidth(cls, 500, 1366)).toBe(2)
    expect(expectedColumnsForWidth(cls, 390, 390)).toBe(1)
  })
  it('CARD_GRID 容器命名断点：@xl/@4xl/@6xl', () => {
    const cls = 'grid grid-cols-1 @xl:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4'
    expect(expectedColumnsForWidth(cls, 600)).toBe(2)
    expect(expectedColumnsForWidth(cls, 1000)).toBe(3)
    expect(expectedColumnsForWidth(cls, 1200)).toBe(4)
  })
  it('未知变体返回 null（loud fail，不静默放过）', () => {
    expect(expectedColumnsForWidth('grid-cols-1 min-[900px]:grid-cols-3', 1366)).toBeNull()
    expect(expectedColumnsForWidth('grid-cols-1 @nope:grid-cols-3', 1366)).toBeNull()
    expect(expectedColumnsForWidth('grid gap-2', 1366)).toBeNull()
  })
})

describe('E2E 先展开传统分类再断言（防折叠假设回退）', () => {
  it('responsive-matrix grid-metrics 展开后量测', () => {
    const src = read('e2e/responsive-matrix.spec.ts')
    expect(src).toContain('expandLegacyCategories')
    const gridMetrics = src.slice(src.indexOf("test.describe('grid-metrics'"))
    expect(gridMetrics).toContain('await expandLegacyCategories(page)')
  })
  it('mobile-layout 两触屏例均展开', () => {
    const src = read('e2e/mobile-layout.spec.ts')
    expect(src.match(/await expandLegacyCategories\(page\)/g)?.length).toBeGreaterThanOrEqual(2)
  })
  it('home-brand-icons 展开后走原 poll', () => {
    const src = read('e2e/home-brand-icons.spec.ts')
    expect(src).toContain('await expandLegacyCategories(page)')
  })
  it('diy-layout 1.4 滚入视口 + 重试 hover', () => {
    const src = read('e2e/diy-layout.spec.ts')
    const seg = src.slice(src.indexOf("test('1.4"), src.indexOf("test('1.5"))
    expect(seg).toContain('scrollIntoViewIfNeeded')
    expect(seg).toContain('card-action-hide')
    expect(seg).toMatch(/\.poll\(/)
    expect(seg).toContain('hover()')
  })
})

describe('navigation.json 本地品牌图标文件存在', () => {
  it('所有 /brand-icons/* 与 /assets/images/logos/* 路径在 public 下存在', () => {
    const raw = read('apps/web-overlay/src/navsphere/content/navigation.json')
    const paths = [
      ...new Set(
        [...raw.matchAll(/"(\/(?:brand-icons|assets\/images\/logos)\/[^"]+)"/g)].map((m) => m[1]),
      ),
    ]
    expect(paths.length).toBeGreaterThan(0)
    const missing = paths.filter(
      (p) => !existsSync(resolve(ROOT, 'apps/web-overlay/public', '.' + decodeURIComponent(p.split('?')[0]))),
    )
    expect(missing).toEqual([])
  })
})
