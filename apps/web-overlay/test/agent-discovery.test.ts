import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  API_CATALOG_CONTENT_TYPE,
  API_CATALOG_ENTRIES,
  API_CATALOG_PATH,
  buildApiCatalog,
} from '../src/lib/seo/api-catalog'
import { buildLlmsTxt } from '../src/lib/seo/llms-txt'

/**
 * 智能体发现包一期守卫（2027-01-01 同行研究落地）：
 * /.well-known/api-catalog（RFC 9727 linkset）只登记真实存在的公开出口，
 * 绝不登记不存在的 MCP 端点等假出口；与 /llms.txt 互链防漂移。
 * 每条 href 必须能在本仓找到对应真实路由（app route/page、public 文件、
 * robots/manifest 约定文件，或 hub 网关策略里 scope=public 的 GET 路由）。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OVERLAY = path.resolve(HERE, '..')
const APP_DIR = path.join(OVERLAY, 'src', 'app')

function routeExists(routePath: string): boolean {
  if (routePath === '/robots.txt') return fs.existsSync(path.join(APP_DIR, 'robots.ts'))
  if (routePath === '/manifest.webmanifest')
    return fs.existsSync(path.join(APP_DIR, 'manifest.ts'))
  const parts = routePath.split('/').filter(Boolean)
  if (
    fs.existsSync(path.join(APP_DIR, ...parts, 'route.ts')) ||
    fs.existsSync(path.join(APP_DIR, ...parts, 'page.tsx'))
  )
    return true
  if (fs.existsSync(path.join(OVERLAY, 'public', ...parts))) return true
  if (routePath.startsWith('/api/')) {
    const policy = fs.readFileSync(
      path.join(OVERLAY, 'src', 'lib', 'hub-route-policy.generated.ts'),
      'utf8',
    )
    return policy.includes(
      `{ method: "GET", path: "${routePath}", scope: "public" }`,
    )
  }
  return false
}

describe('api-catalog（RFC 9727）', () => {
  it('结构为合法 linkset：anchor 为本站根，item 非空且字段齐全', () => {
    const catalog = buildApiCatalog('https://www.example.test/')
    expect(Array.isArray(catalog.linkset)).toBe(true)
    expect(catalog.linkset).toHaveLength(1)
    const [context] = catalog.linkset
    expect(context.anchor).toBe('https://www.example.test/')
    expect(context.item.length).toBe(API_CATALOG_ENTRIES.length)
    for (const link of context.item) {
      expect(link.href.startsWith('https://www.example.test/')).toBe(true)
      expect(link.type).toMatch(/^[a-z]+\/[a-z0-9.+-]+$/)
      expect(link.title.length).toBeGreaterThan(0)
    }
    // 不硬编码生产域名（origin 由调用方传入，与 llms.txt 同纪律）
    expect(JSON.stringify(catalog)).not.toContain('58q8.com')
  })

  it('每条登记出口都是本站真实路由（无假出口）', () => {
    for (const entry of API_CATALOG_ENTRIES) {
      expect(routeExists(entry.path), `${entry.path} 无对应真实路由`).toBe(true)
    }
    const paths = API_CATALOG_ENTRIES.map((e) => e.path)
    expect(new Set(paths).size).toBe(paths.length)
    // 一期不登记不存在的 MCP / auth 出口（假功能红线）
    for (const p of paths) {
      expect(p).not.toMatch(/mcp|auth\.md|server-card/)
    }
  })

  it('service-doc 指向 llms.txt、status 指向公开健康检查', () => {
    const [context] = buildApiCatalog('https://www.example.test').linkset
    expect(context['service-doc']?.map((l) => l.href)).toContain(
      'https://www.example.test/llms.txt',
    )
    expect(context.status?.map((l) => l.href)).toContain(
      'https://www.example.test/api/health',
    )
  })

  it('Content-Type 为 linkset+json 带 RFC 9727 profile', () => {
    expect(API_CATALOG_CONTENT_TYPE).toBe(
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    )
    expect(API_CATALOG_PATH).toBe('/.well-known/api-catalog')
  })

  it('路由文件存在且使用同一 Content-Type 常量', () => {
    const routeFile = path.join(APP_DIR, '.well-known', 'api-catalog', 'route.ts')
    expect(fs.existsSync(routeFile)).toBe(true)
    const src = fs.readFileSync(routeFile, 'utf8')
    expect(src).toContain('API_CATALOG_CONTENT_TYPE')
    expect(src).toContain('buildApiCatalog')
  })

  it('llms.txt 与 api-catalog 互链一致', () => {
    const txt = buildLlmsTxt('https://www.example.test')
    expect(txt).toContain(`https://www.example.test${API_CATALOG_PATH}`)
    const [context] = buildApiCatalog('https://www.example.test').linkset
    expect(context.item.map((l) => l.href)).toContain(
      'https://www.example.test/llms.txt',
    )
  })
})
