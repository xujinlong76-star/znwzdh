/**
 * 复扫新发现守卫（2026-12-12）Web 侧行为测试：
 * 2. 直觉别名 /register、/signup、/forgot-password 308 到真实 auth 路由。
 * 4. auth 失败文案优先 data.message，裸错误码（RATE_LIMITED）不直出。
 * 5. identity/favorites-folders 降级不用 Math.random，降级 id 带会话熵不跨用户碰撞。
 * 7. admin 链接巡检批量处置分片逻辑真跑（行为断言，非源码字符串）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { authErrorMessage } from '../src/lib/auth-error-message'
import {
  VISIBILITY_BATCH_SIZE,
  chunkSiteIds,
  runVisibilityBatches,
} from '../src/lib/admin-visibility-batch'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

describe('直觉别名重定向（next.config）', () => {
  it('/register、/signup → /auth/signup，/forgot-password → /auth/forgot-password，均为 permanent(308)', async () => {
    // next.config.js 是 CommonJS 配置对象，直接 require 读 redirects()
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    const config = req(resolve(ROOT, 'next.config.js')) as {
      redirects: () => Promise<Array<{ source: string; destination: string; permanent: boolean }>>
    }
    const redirects = await config.redirects()
    const bySource = new Map(redirects.map((r) => [r.source, r]))
    expect(bySource.get('/register')).toMatchObject({ destination: '/auth/signup', permanent: true })
    expect(bySource.get('/signup')).toMatchObject({ destination: '/auth/signup', permanent: true })
    expect(bySource.get('/forgot-password')).toMatchObject({ destination: '/auth/forgot-password', permanent: true })
  })
})

describe('authErrorMessage', () => {
  it('优先读 data.message（人话），不直出裸错误码', () => {
    expect(authErrorMessage({ error: 'RATE_LIMITED', message: '请求太频繁，请稍后再试' }, '兜底')).toBe('请求太频繁，请稍后再试')
  })
  it('只有裸错误码时用兜底文案', () => {
    expect(authErrorMessage({ error: 'RATE_LIMITED' }, '请求失败，请稍后重试')).toBe('请求失败，请稍后重试')
    expect(authErrorMessage({ error: 'UNAUTHORIZED' }, '兜底')).toBe('兜底')
  })
  it('error 是人话时照常展示（旧接口形态）', () => {
    expect(authErrorMessage({ error: '验证链接无效或已失效' }, '兜底')).toBe('验证链接无效或已失效')
  })
  it('空/异常形状用兜底', () => {
    expect(authErrorMessage({}, '兜底')).toBe('兜底')
    expect(authErrorMessage(null, '兜底')).toBe('兜底')
    expect(authErrorMessage({ message: '  ' }, '兜底')).toBe('兜底')
    expect(authErrorMessage({ message: 42, error: 'RATE_LIMITED' }, '兜底')).toBe('兜底')
  })
})

describe('identity / favorites-folders 安全随机', () => {
  it('两文件均无 Math.random 调用', () => {
    for (const rel of ['src/lib/identity.ts', 'src/lib/favorites-folders.ts' /* growth-analytics 随 #619 删除，移出清单 */]) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(src, rel).not.toMatch(/Math\.random\s*\(/)
    }
  })

  it('crypto 整体缺失时降级 id 带会话熵：同毫秒两次生成不碰撞、形态合法', async () => {
    vi.resetModules()
    const savedCrypto = globalThis.crypto
    // @ts-expect-error 测试故意移除 Web Crypto，模拟极老/特殊环境降级
    delete globalThis.crypto
    try {
      const identity = await import('../src/lib/identity')
      const folders = await import('../src/lib/favorites-folders')
      const ids = new Set(Array.from({ length: 50 }, () => identity.generateAnonId()))
      expect(ids.size).toBe(50)
      for (const id of ids) expect(id).toMatch(/^anon-[A-Za-z0-9_-]{8,80}$/)
      const folderIds = new Set(Array.from({ length: 50 }, () => folders.newLocalFolderId()))
      expect(folderIds.size).toBe(50)
    } finally {
      globalThis.crypto = savedCrypto
      vi.resetModules()
    }
  })
})

describe('admin 批量处置分片（行为）', () => {
  it('chunkSiteIds 按 200 分片、保序、不丢不重', () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `site-${i}`)
    const chunks = chunkSiteIds(ids)
    expect(VISIBILITY_BATCH_SIZE).toBe(200)
    expect(chunks.map((c) => c.length)).toEqual([200, 200, 200, 200, 200])
    expect(chunks.flat()).toEqual(ids)
    expect(chunkSiteIds([])).toEqual([])
    expect(chunkSiteIds(['a'])).toEqual([['a']])
    expect(chunkSiteIds(ids.slice(0, 201)).map((c) => c.length)).toEqual([200, 1])
  })

  it('runVisibilityBatches 逐片顺序提交并汇总 updated', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `s${i}`)
    const calls: Array<{ siteIds: string[]; visible: boolean }> = []
    const result = await runVisibilityBatches(ids, false, async (siteIds, visible) => {
      calls.push({ siteIds: [...siteIds], visible })
      return { updated: siteIds.length }
    })
    expect(result).toEqual({ ok: true, updated: 450 })
    expect(calls.map((c) => c.siteIds.length)).toEqual([200, 200, 50])
    expect(calls.every((c) => c.visible === false)).toBe(true)
    expect(calls.flatMap((c) => c.siteIds)).toEqual(ids)
  })

  it('中途失败：停在失败片、如实报已处理数，不继续发后面的片', async () => {
    const ids = Array.from({ length: 600 }, (_, i) => `s${i}`)
    let call = 0
    const result = await runVisibilityBatches(ids, true, async (siteIds) => {
      call += 1
      if (call === 2) throw new Error('接口 500')
      return { updated: siteIds.length }
    })
    expect(result.ok).toBe(false)
    expect(result.updated).toBe(200)
    if (result.ok) throw new Error('应为失败结果')
    expect(result.error).toContain('接口 500')
    expect(call).toBe(2)
  })

  it('空清单不发请求', async () => {
    const send = vi.fn(async () => ({ updated: 0 }))
    await expect(runVisibilityBatches([], true, send)).resolves.toEqual({ ok: true, updated: 0 })
    expect(send).not.toHaveBeenCalled()
  })
})
