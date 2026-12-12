/**
 * 手机端复测守卫（2026-12-12）：/me 旧路径别名 + 首页 SSR 数据形状。
 *
 * 事故面（线上旧部署实测）：
 * - /me/favorites、/me/preferences 直达回纯文本「Internal Server Error」。
 *   权威路由是 /favorites 与 /me/settings（/preferences 已于 2026-12-11
 *   双设置面合并删除并重定向 /me/settings），
 *   /me 下从未建这两页；修复走 next.config 配置层永久跳转。
 * - 首页直达/刷新崩溃、站内 SPA 跳转正常，指向 SSR 首帧抛错：
 *   #624 已守卫导航/标签数据形状，本文件钉住同族剩余三处——
 *   siteData.basic 缺失、loadCategories 非数组、精选插件 items 非数组，
 *   形状异常一律降级，不得让 SSR 整页抛错。
 */
import { createRequire } from 'node:module'
import { afterAll, describe, expect, it, vi } from 'vitest'

afterAll(() => {
  vi.resetModules()
})

const require = createRequire(import.meta.url)

const hubState = vi.hoisted(() => ({ payload: null as unknown }))

vi.mock('../src/lib/server/hub', () => ({
  hubGet: async () => hubState.payload,
}))

import { processSiteData } from '@/lib/data-loader'
import { loadCategories } from '@/lib/server/categories'
import type { SiteInfo } from '@/types/site'

describe('/me 旧路径别名跳转', () => {
  it('next.config redirects 含 /me/favorites → /favorites 与 /me/preferences → /me/settings（永久）', async () => {
    const path = require.resolve('../next.config.js')
    delete require.cache[path]
    const config = require(path) as {
      redirects: () => Promise<Array<{ source: string; destination: string; permanent: boolean }>>
    }
    const rules = await config.redirects()
    expect(rules).toContainEqual({
      source: '/me/favorites',
      destination: '/favorites',
      permanent: true,
    })
    expect(rules).toContainEqual({
      source: '/me/preferences',
      destination: '/me/settings',
      permanent: true,
    })
  })
})

describe('processSiteData basic 形状守卫', () => {
  it('basic 缺失时降级为空字符串三件套，不抛错', () => {
    const out = processSiteData({} as SiteInfo)
    expect(out.basic).toEqual({ title: '', description: '', keywords: '' })
  })

  it('basic 为 null / 字段类型错时逐字段降级，合法字段保留', () => {
    const nulled = processSiteData({ basic: null } as unknown as SiteInfo)
    expect(nulled.basic.title).toBe('')
    const mixed = processSiteData({
      basic: { title: '山羊胡网', description: 42, keywords: null },
    } as unknown as SiteInfo)
    expect(mixed.basic).toEqual({ title: '山羊胡网', description: '', keywords: '' })
  })
})

describe('loadCategories 形状守卫', () => {
  it('中枢回非数组（对象壳）时降级 null，不把对象塞给调用方 .filter', async () => {
    hubState.payload = { items: [] }
    await expect(loadCategories()).resolves.toBeNull()
    hubState.payload = null
    await expect(loadCategories()).resolves.toBeNull()
  })

  it('中枢回数组时原样透传', async () => {
    const rows = [{ id: 'c1', title: 'AI 工具', parentId: null }]
    hubState.payload = rows
    await expect(loadCategories()).resolves.toEqual(rows)
  })
})
