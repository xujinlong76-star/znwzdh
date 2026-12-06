import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }))

vi.mock('node:dns/promises', () => ({ lookup: lookupMock }))

import { DEFAULT_GUARD, isAlwaysBlockedIp, isBlockedIp, resolveAndCheck } from '../src/lib/ssrf-guard'

const OPTS = { ...DEFAULT_GUARD, timeoutMs: 20 }

describe('ssrf-guard DNS 边界', () => {
  beforeEach(() => {
    lookupMock.mockReset()
  })

  it('DNS 查询超时按受保护处理，而不是无限挂起', async () => {
    lookupMock.mockReturnValue(new Promise(() => {}))
    await expect(resolveAndCheck(new URL('https://slow.example'), OPTS)).rejects.toThrow(/DNS 解析超时/)
  })

  it('任一解析结果落在受保护网段就拒绝', async () => {
    lookupMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ])
    // 2026-11-21 收口后走权威层实现，错误措辞为「解析到受保护网段」；
    // 断言锚定语义（受保护）而不是某一版的精确字面量。
    await expect(resolveAndCheck(new URL('https://mixed.example'), OPTS)).rejects.toThrow(/受保护/)
  })

  it('全部解析结果安全时放行（独立实现返回 void，钉扎用 resolveAndCheckAddresses）', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    /*
     * 2026-11-22 订正：overlay 不能依赖 @navhub/*（依赖边界），
     * 因此恢复独立实现。resolveAndCheck 返回 void，
     * 内部 resolveAndCheckAddresses 返回安全 IP 列表供钉扎使用。
     */
    await expect(resolveAndCheck(new URL('https://public.example'), OPTS)).resolves.toBeUndefined()
  })

  it.each([
    ['2002:7f00:1::1', true], // 6to4 隧道地址不可借 allowPrivateNetworks 放行
    ['2001:0:7f00:1::1', true], // Teredo 隧道地址不可借 allowPrivateNetworks 放行
    ['fd12:3456::1', false], // 普通 ULA 仍可用于显式内网部署
  ])('allowPrivateNetworks 永久阻断 IPv6 过渡地址 %s = %s', (ip, blocked) => {
    expect(isAlwaysBlockedIp(ip)).toBe(blocked)
  })

  it.each(['2002:7f00:1::1', '2001:0:7f00:1::1'])('字面 IPv6 过渡地址 %s 在内网模式仍被拒绝', async (ip) => {
    await expect(resolveAndCheck(new URL(`http://[${ip}]/`), { ...OPTS, allowPrivateNetworks: true })).rejects.toThrow(/受保护/)
  })

  it('阻断 100::/64 丢弃前缀', () => {
    expect(isBlockedIp('100::1')).toBe(true)
    expect(isBlockedIp('2606:4700::1111')).toBe(false)
  })
})

// mock 卫生（D2）：清除本文件的模块 mock 缓存，避免驻留同 worker 的后续文件
afterAll(() => {
  vi.resetModules();
});
