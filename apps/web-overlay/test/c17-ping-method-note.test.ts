/**
 * Wave C 第 17 项守卫：测速结果必须在界面上写明测什么、怎么判。
 *
 * 根因：site-ping.ts 单次 fetch 计收到响应头为止的耗时（DNS 解析 + 建连 + 首字节响应），
 * <180ms 极速、180–600ms 正常、>600ms 较慢；但详情页与速览弹窗只显示
 * 「本机实测: 1799ms 较慢」，页面可见文字里没有任何口径说明（见 data/c17/c17-probe.json，
 * 修前 3/3 详情页关键词命中全为 false），唯一的解释藏在按钮 hover 的 title 里。
 * 修法：site-ping.ts 导出阈值常量与共用的 PING_METHOD_NOTE（阈值数值不变）；
 * 详情页与速览弹窗在测出结果后把该说明显示出来，按钮 hover 说明同步换成完整口径。
 */
import { describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PING_FAST_MS, PING_METHOD_NOTE, PING_SLOW_MS, PING_TIMEOUT_MS, probeSiteLatency } from '../src/lib/site-ping'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('C17 测速口径说明：结果旁必须写明测什么、阈值多少', () => {
  it('阈值常量与口径说明的值和文案一致（<180 极速、180–600 正常、>600 较慢、4.5 秒超时）', () => {
    expect(PING_FAST_MS).toBe(180)
    expect(PING_SLOW_MS).toBe(600)
    expect(PING_TIMEOUT_MS).toBe(4500)
    expect(PING_METHOD_NOTE).toContain('单次探测')
    expect(PING_METHOD_NOTE).toContain('首字节')
    expect(PING_METHOD_NOTE).toContain('<180ms 极速')
    expect(PING_METHOD_NOTE).toContain('180–600ms 正常')
    expect(PING_METHOD_NOTE).toContain('>600ms 较慢')
    expect(PING_METHOD_NOTE).toContain('4.5 秒无响应判超时')
    expect(PING_METHOD_NOTE).toContain('不是页面完整加载时间')
  })

  it('分档逻辑走阈值常量（数值不变，只是不再裸写字面量）', () => {
    const src = overlayFile('src/lib/site-ping.ts')
    expect(src).toContain('latencyMs < PING_FAST_MS')
    expect(src).toContain('latencyMs > PING_SLOW_MS')
    expect(src).toContain('timeoutMs = PING_TIMEOUT_MS')
  })

  it('详情页测出结果后显示可见口径说明，按钮 hover 说明也是完整口径', () => {
    const src = overlayFile('src/components/site-detail-view.tsx')
    expect(src).toContain('PING_METHOD_NOTE')
    expect(src).toContain('title={PING_METHOD_NOTE}')
    expect(src).toContain('{livePing ? (')
    expect(src).toContain('{PING_METHOD_NOTE}</p>')
    expect(src).not.toContain('点击由浏览器向该站点发起实时轻量握手，测试您当前网络直连延迟')
  })

  it('速览弹窗测出结果后显示可见口径说明，按钮与结果 chip 的 hover 说明也是完整口径', () => {
    const src = overlayFile('src/components/site-peek-dialog.tsx')
    expect(src).toContain('PING_METHOD_NOTE')
    expect(src).toContain('title={PING_METHOD_NOTE}')
    expect(src).toContain('{livePing ? (')
    expect(src).toContain('{PING_METHOD_NOTE}</p>')
    expect(src).toContain('PING_METHOD_NOTE}`}')
    expect(src).not.toContain('在本地浏览器测试当前对该站点的实际访问延迟')
  })

  it('快响应仍判极速（mock fetch 立即成功，分档行为不变）', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response('ok')))
    try {
      const res = await probeSiteLatency('https://example.com')
      expect(res.reachable).toBe(true)
      expect(res.quality).toBe('fast')
      expect(res.label).toContain('极速')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
