import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 详情页出站点击上报（/hot 冷启动 P17 · A 半边）。
 *
 * 根因（2026-11-28 21:22 进化轮钉死）：首页卡片、搜索结果、/hot 卡片的点击
 * 都已上报，唯一未上报的出站路径是详情页 /site/{id} 的两个出站锚点——
 * 卡片点击只证明「进了详情」，出站点击才是真热度。传感器恰好在最有价值
 * 的那一次点击上是瞎的。
 *
 * 漏斗两阶段计数（有意为之，不是重复计数）：/hot 卡片点击（进详情）与
 * 详情页出站点击（离站）是同一旅程的两个阶段，两者都计入 visits7d，
 * 与现有 trendScore 口径一致；日后若要拆分入口/出站权重，另起一轮。
 *
 * 诚实边界（与 hot-report-click.test.ts 同口径）：本仓库 vitest 是 node
 * 环境，无 jsdom / @testing-library/react，直接 import .tsx 渲染点按
 * 做不到；本文件钉住「两处接线都在、口径一致、只报该报的」，真实的点按
 * 送达由 E2E（:3200，合成点击 → visit_count +1）覆盖。
 */

const SRC = join(import.meta.dirname, '..', 'src', 'components', 'site-detail-view.tsx')
const code = readFileSync(SRC, 'utf8')

/** 取某次出现位置前后的窗口文本 */
function windowAround(haystack: string, needle: string, before: number, after: number): string {
  const idx = haystack.indexOf(needle)
  expect(idx).toBeGreaterThan(-1)
  return haystack.slice(Math.max(0, idx - before), idx + needle.length + after)
}

describe('详情页出站点击上报接线', () => {
  it('引入 reportClick 与 getIdentity，口径与榜单卡片一致', () => {
    expect(code).toContain('reportClick,')
    expect(code).toContain("import { getIdentity } from '@/lib/identity'")
  })

  it('两处出站锚点共用一个 handleOutboundClick，不带 position（详情页无榜单名次）', () => {
    expect(code).toContain('const handleOutboundClick = () => {')
    expect(code).toContain('reportClick(site.id, getIdentity())')
    // 定义 1 处 + 两处 onClick，共 3 次出现；多一处就是漏网的上报点
    expect(code.match(/handleOutboundClick/g)?.length).toBe(3)
    // 全文件只有 handler 里的一次上报调用
    expect(code.match(/reportClick\(/g)?.length).toBe(1)
  })

  it('URL 文本链点击上报：href/target/rel/文案不动，只加 onClick', () => {
    const idx = code.indexOf('onClick={handleOutboundClick}')
    expect(idx).toBeGreaterThan(-1)
    const before = code.slice(Math.max(0, idx - 300), idx)
    expect(before).toContain('href={safeHref(site.url)}')
    expect(before).toContain('target="_blank"')
    expect(before).toContain('rel={externalRel}')
    const after = code.slice(idx, idx + 200)
    expect(after).toContain('className="text-xs sm:text-sm text-primary hover:underline break-all font-mono"')
    expect(after).toContain('{site.url}')
  })

  it('「立即直达官方主站」CTA 点击上报：文案与跳转不动，只加 onClick', () => {
    const first = code.indexOf('onClick={handleOutboundClick}')
    const idx = code.indexOf('onClick={handleOutboundClick}', first + 1)
    expect(idx).toBeGreaterThan(-1)
    const before = code.slice(Math.max(0, idx - 120), idx)
    expect(before).toContain('href={safeHref(site.url)}')
    expect(before).toContain('target="_blank"')
    const after = code.slice(idx, idx + 120)
    expect(after).toContain('立即直达官方主站')
  })

  it('复制、收藏、纠错不上报：三者仍走各自 handler，无出站上报', () => {
    // 窗口取 120 字：URL 文本链的出站 onClick 就在复制按钮上方约 210 字处，
    // 窗口放大会把它误算进来；120 字只覆盖按钮自身的开标签。
    expect(windowAround(code, 'onClick={handleCopyUrl}', 120, 0)).not.toContain('handleOutboundClick')
    expect(windowAround(code, 'onClick={handleCopyMarkdown}', 120, 0)).not.toContain('handleOutboundClick')
    expect(windowAround(code, 'onClick={openReportDialog}', 120, 0)).not.toContain('handleOutboundClick')
    const favIdx = code.indexOf('<FavoriteButton')
    expect(favIdx).toBeGreaterThan(-1)
    expect(code.slice(Math.max(0, favIdx - 200), favIdx + 400)).not.toContain('handleOutboundClick')
  })

  it('wayback 链与相关站链不上报：出站上报只属于本站点的两个出站锚点', () => {
    expect(windowAround(code, 'href={waybackUrl}', 300, 0)).not.toContain('handleOutboundClick')
    expect(windowAround(code, 'href={safeHref(alt.targetUrl)}', 300, 0)).not.toContain('handleOutboundClick')
    expect(windowAround(code, 'href={safeHref(alt.url)}', 300, 0)).not.toContain('handleOutboundClick')
  })

  it('上报不阻塞跳转：handler 内无 preventDefault / stopPropagation / await', () => {
    const start = code.indexOf('const handleOutboundClick')
    expect(start).toBeGreaterThan(-1)
    const body = code.slice(start, code.indexOf('}', code.indexOf('reportClick(site.id')) + 1)
    expect(body).not.toContain('preventDefault')
    expect(body).not.toContain('stopPropagation')
    expect(body).not.toContain('await')
  })

  it('漏斗两阶段计数写进注释，防日后被误读为 double-count', () => {
    expect(code).toContain('漏斗两阶段计数')
  })
})
