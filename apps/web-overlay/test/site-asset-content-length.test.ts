/**
 * R97：U1 multipart 请求体在解析前做 Content-Length 预检。
 *
 *  - 声明超过 2MB 时直接 413，且不调用 `request.formData()`（解析期内存窗口关闭）；
 *  - 无 Content-Length（分块传输）时不误拦，仍走原有解析 + kind 上限兜底；
 *  - 边界值：恰好 2MB 通过、2MB+1 拒绝、非法声明值按超限处理。
 *
 * 说明：`request.formData()` 在当前 Next.js 版本下是纯内存缓冲还是落盘溢出，
 * 需运行时实测，本机无法确证——该子项标待验证（见安全修复笔记），本文件
 * 只锁“预检本身”的行为，不对 formData 的溢出方式做断言。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { isSiteAssetRequestTooLarge, MAX_SITE_ASSET_REQUEST_BYTES } from '../src/app/api/site/asset/route'

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(), commitFile: vi.fn(), invalidateContentCache: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ verifyAdminSession: mocks.verifyAdminSession }))
vi.mock('@/lib/github', () => ({ commitFile: mocks.commitFile, invalidateContentCache: mocks.invalidateContentCache }))

import { POST } from '../src/app/api/site/asset/route'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyAdminSession.mockResolvedValue({ ok: true, githubToken: 'test-token' })
  mocks.commitFile.mockResolvedValue(undefined)
})
afterAll(() => { vi.resetModules() })

function png(width: number, height = width) {
  return sharp({ create: { width, height, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()
}

function uploadRequest(input: Buffer, mime = 'image/png') {
  const form = new FormData()
  form.set('kind', 'logo')
  form.set('file', new File([new Uint8Array(input)], 'upload.png', { type: mime }))
  return new Request('http://localhost/api/site/asset', { method: 'POST', body: form })
}

describe('R97：Content-Length 预检判定', () => {
  it('超过 2MB 判超限，恰好 2MB 不超限', () => {
    expect(MAX_SITE_ASSET_REQUEST_BYTES).toBe(2 * 1024 * 1024)
    const over = new Request('http://localhost/api/site/asset', {
      method: 'POST', headers: { 'content-length': String(2 * 1024 * 1024 + 1) }, body: 'x',
    })
    expect(isSiteAssetRequestTooLarge(over)).toBe(true)
    const exact = new Request('http://localhost/api/site/asset', {
      method: 'POST', headers: { 'content-length': String(2 * 1024 * 1024) }, body: 'x',
    })
    expect(isSiteAssetRequestTooLarge(exact)).toBe(false)
  })

  it('无 Content-Length 时不误拦（分块传输走解析后 kind 上限兜底）', () => {
    const req = new Request('http://localhost/api/site/asset', { method: 'POST', body: 'x' })
    expect(isSiteAssetRequestTooLarge(req)).toBe(false)
  })

  it('非法声明值按超限处理（空串除外：undici 会把空 header 归一化为缺失，走“无头不误拦”分支）', () => {
    for (const value of ['abc', '-5', '1.5']) {
      const req = new Request('http://localhost/api/site/asset', {
        method: 'POST', headers: { 'content-length': value }, body: 'x',
      })
      expect(isSiteAssetRequestTooLarge(req)).toBe(true)
    }
  })
})

describe('R97：路由级预检（认证 mock，不连接数据库）', () => {
  it('Content-Length 超限时 413，且不调用 formData 解析、不写存储', async () => {
    const req = new Request('http://localhost/api/site/asset', {
      method: 'POST', headers: { 'content-length': '3000000' }, body: 'x',
    })
    const formDataSpy = vi.spyOn(req, 'formData')
    const response = await POST(req)
    expect(response.status).toBe(413)
    const body = await response.json()
    expect(body.error).toContain('2 MB')
    expect(formDataSpy).not.toHaveBeenCalled()
    expect(mocks.commitFile).not.toHaveBeenCalled()
  })

  it('无 Content-Length 的非 multipart 请求仍走原有路径（400，不误判 413）', async () => {
    const req = new Request('http://localhost/api/site/asset', { method: 'POST', body: 'not multipart' })
    const response = await POST(req)
    expect(response.status).toBe(400)
    expect(mocks.commitFile).not.toHaveBeenCalled()
  })

  it('Content-Length 在限内的小 PNG 正常上传（预检不破坏正常路径）', async () => {
    const response = await POST(uploadRequest(await png(32)))
    expect(response.status).toBe(200)
    expect(mocks.commitFile).toHaveBeenCalledTimes(1)
  })
})
