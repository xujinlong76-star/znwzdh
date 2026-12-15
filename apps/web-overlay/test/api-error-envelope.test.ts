/**
 * D-08：Web BFF 错误响应收敛到中枢统一包络，内部异常消息不出站。
 *
 * 此前 BFF 旧方言 { error, details: err.message } 把内部异常消息
 * 直出客户端；中枢 auth-better 兜底同样把 err.message 回未认证
 * 调用方。修复后：BFF 统一走 lib/api-error（{ ok:false, error:CODE,
 * code, message, requestId }，与中枢包络同形；error 字段保留人话
 * 兼容既有前端分支——见 api-error 注释），异常只进服务端日志；
 * auth-better 兜底回固定文案 + requestId。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { apiErrorResponse } from '../src/lib/api-error'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = resolve(HERE, '..', 'src')
const API_SRC = resolve(HERE, '..', '..', 'api', 'src')

function read(base: string, rel: string): string {
  return readFileSync(resolve(base, rel), 'utf8')
}

function listRoutes(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listRoutes(full))
    else if (entry.name === 'route.ts') out.push(full)
  }
  return out
}

describe('apiErrorResponse 包络形状', () => {
  it('含 ok/code/message/requestId 且不含内部细节', async () => {
    const res = apiErrorResponse(500, 'INTERNAL', '操作失败，请稍后重试')
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.code).toBe('INTERNAL')
    expect(body.message).toBe('操作失败，请稍后重试')
    expect(typeof body.requestId).toBe('string')
    expect(body.details).toBeUndefined()
  })
})

describe('BFF 路由不再直出异常消息', () => {
  it('navigation 与 videos 路由无 details: err.message', () => {
    const files = [
      ...listRoutes(resolve(SRC, 'app/api/navigation')),
      ...listRoutes(resolve(SRC, 'app/api/videos')),
    ]
    expect(files.length).toBeGreaterThan(5)
    for (const file of files) {
      const src = readFileSync(file, 'utf8')
      expect(src, file).not.toMatch(/details:\s*\(error as Error\)\.message/)
      expect(src, file).not.toMatch(/details:\s*error\.message/)
    }
  })
})

describe('中枢 auth-better 兜底固定文案', () => {
  it('不把 err.message 回未认证调用方', () => {
    const src = read(API_SRC, 'routes/auth-better.ts')
    expect(src).not.toContain('err instanceof Error ? err.message')
    expect(src).toContain('requestId')
  })
})
