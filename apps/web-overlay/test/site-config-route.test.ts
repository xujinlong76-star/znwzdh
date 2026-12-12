import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

// /api/site-config 曾长期返回硬编码 defaultConfig（TODO 未接真实配置），
// 上游底座的客户端拿到的永远是 NavSphere 占位品牌，与后台保存的站点设置脱节。
// 本守卫钉住：路由必须读 readSiteSettings 的真实设置并投影为 SiteConfig 形状；
// 设置为空字段时回退占位默认（保持上游契约的非空预期）；读取抛错时回退默认而非 500。
const { readSiteSettings } = vi.hoisted(() => ({ readSiteSettings: vi.fn() }))
vi.mock('@/lib/site-config-source', () => ({ readSiteSettings }))
import { GET } from '../src/app/api/site-config/route'

beforeEach(() => { readSiteSettings.mockReset() })
afterAll(() => { vi.resetModules() })

describe('/api/site-config 返回真实站点设置', () => {
  it('把 readSiteSettings 的品牌字段投影为 SiteConfig', async () => {
    readSiteSettings.mockResolvedValue({
      basic: { title: '山羊胡导航', description: '真实描述', keywords: '导航,工具' },
      appearance: { logo: '/api/site/asset/logo-0123456789.png', favicon: '/favicon-real.ico', theme: 'dark' },
      navigation: { linkTarget: '_self' },
    })
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      basic: { title: '山羊胡导航', description: '真实描述', keywords: '导航,工具' },
      appearance: { logo: '/api/site/asset/logo-0123456789.png', favicon: '/favicon-real.ico', theme: 'dark' },
      navigation: { linkTarget: '_self' },
    })
  })

  it('设置字段为空时逐字段回退占位默认，不返回空串品牌', async () => {
    readSiteSettings.mockResolvedValue({
      basic: { title: '', description: '', keywords: '' },
      appearance: { logo: '', favicon: '', theme: 'system' },
      navigation: { linkTarget: '_blank' },
    })
    const body = await (await GET()).json()
    expect(body.basic.title).toBe('NavSphere')
    expect(body.appearance.logo).toBe('/logo.png')
    expect(body.appearance.favicon).toBe('/favicon.ico')
  })

  it('读取设置抛错时回退默认配置而非 500', async () => {
    readSiteSettings.mockRejectedValue(new Error('hub offline'))
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).basic.title).toBe('NavSphere')
  })
})
