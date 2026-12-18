/**
 * 裸公开读代理：GET /api/categories/counts 与 GET /api/tags（2026-12-18 深测登记）。
 *
 * 此前 web 层只有 /api/categories 静态代理，/api/categories/counts 与 /api/tags
 * 没有更具体的路由命中，落进 api/[[...path]] 的 JSON 404（生产实测 404）。
 * 两条在枢纽策略表里都是 public 只读，走同款 proxyHubRead：
 * 路由文件层断言段参数正确；代理行为层验证查询串透传与 Authorization 不转发。
 */
import { describe, expect, it, afterAll, beforeAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer, type Server } from 'node:http'
import { proxyHubRead } from '@/lib/hub-read-proxy'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const countsRoute = readFileSync(ROOT + 'src/app/api/categories/counts/route.ts', 'utf8')
const tagsRoute = readFileSync(ROOT + 'src/app/api/tags/route.ts', 'utf8')

let lastRequest: { url: string; headers: Record<string, string | string[] | undefined> } | null = null

const server: Server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  lastRequest = { url: req.url ?? '', headers: { ...req.headers } }
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (url.pathname === '/api/categories/counts') {
    json(200, { counts: [{ categoryId: 'reg-ai-tools', sites: 1277 }] })
    return
  }
  if (url.pathname === '/api/tags') {
    json(200, [{ name: '开源', slug: '开源', count: 573 }])
    return
  }
  res.writeHead(404).end()
})

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  process.env.NAVHUB_STORAGE_BASE_URL = 'http://127.0.0.1:' + port
})

afterAll(async () => {
  (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  lastRequest = null
})

describe('公开读裸代理 /api/categories/counts 与 /api/tags', () => {
  it('路由文件走 proxyHubRead，段参数分别为 [categories,counts] 与 [tags]', () => {
    expect(countsRoute).toContain("proxyHubRead(request, ['categories', 'counts'])")
    expect(tagsRoute).toContain("proxyHubRead(request, ['tags'])")
    expect(countsRoute).toContain('export async function GET')
    expect(tagsRoute).toContain('export async function GET')
  })

  it('counts 段：转发到中枢同路径，200 原样回传，查询串透传', async () => {
    const res = await proxyHubRead(new Request('http://localhost:3000/api/categories/counts?ts=1'), ['categories', 'counts'])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ counts: [{ categoryId: 'reg-ai-tools', sites: 1277 }] })
    expect(lastRequest?.url).toBe('/api/categories/counts?ts=1')
  })

  it('tags 段：转发到中枢同路径，200 原样回传，查询串透传', async () => {
    const res = await proxyHubRead(new Request('http://localhost:3000/api/tags?minCount=1&view=cloud'), ['tags'])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([{ name: '开源', slug: '开源', count: 573 }])
    expect(lastRequest?.url).toBe('/api/tags?minCount=1&view=cloud')
  })

  it('不转发 Authorization', async () => {
    const res = await proxyHubRead(
      new Request('http://localhost:3000/api/tags', { headers: { authorization: 'Bearer secret-should-not-forward' } }),
      ['tags'],
    )
    expect(res.status).toBe(200)
    expect(lastRequest?.headers['authorization']).toBeUndefined()
  })
})
