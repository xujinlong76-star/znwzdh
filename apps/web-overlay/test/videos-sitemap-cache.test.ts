import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * /videos/sitemap.xml、子片与 /videos/feed.xml 生成缓存守卫（2026-12-18 立，
 * 2026-12-23 分片改造同步：sitemap 生成层从路由文件移入
 * lib/video-sitemap-server.ts，index 与子片共用同一取数+缓存纪律，
 * 断言随生成层位置迁移、意图不变）。
 *
 * 实测：sitemap 6063 条 / 7.92MB，未压缩公网总耗时 23.5s（gzip 6.2s）。
 * 此前只有响应头 s-maxage，没有生成层缓存：nginx 缓存过期/未命中时
 * 每次都要全量读目录 + enrich 6000+ 条 + 拼整份 XML，2 核小机上直接超时。
 * 守卫钉住：生成函数进 'use cache'、cacheLife 与 s-maxage=3600 同档、
 * cacheTag 挂视频索引存储标签（写侧 revalidateTag 能失效）、
 * origin 在缓存外解析以参数传入（请求头不进缓存作用域）。
 */
const SRC = join(import.meta.dirname, '..', 'src')

function read(rel: string): string {
  return readFileSync(join(SRC, rel), 'utf8')
}

function stripComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

describe('lib/video-sitemap-server.ts 生成层缓存（index+子片）', () => {
  const code = stripComments(read('lib/video-sitemap-server.ts'))

  it("index 与子片生成函数都带 'use cache' 且 cacheLife 与 s-maxage=3600 同档", () => {
    expect([...code.matchAll(/'use cache'/g)]).toHaveLength(2)
    expect(
      [...code.matchAll(/cacheLife\(\{\s*stale:\s*300,\s*revalidate:\s*3600,\s*expire:\s*86400\s*\}\)/g)]
    ).toHaveLength(2)
    for (const route of ['app/videos/sitemap.xml/route.ts', 'app/videos/sitemap/[shard]/route.ts']) {
      expect(read(route)).toContain('s-maxage=3600')
    }
  })

  it('cacheTag 挂视频索引存储标签，写侧失效能命中', () => {
    expect([...code.matchAll(/cacheTag\(storageTag\(VIDEOS_INDEX_PATH\)\)/g)]).toHaveLength(2)
  })

  it('子片越界抛错不进长缓存，路由据哨兵回 404 与取数失败 503 区分', () => {
    // 越界 return null 会被 'use cache' 按 300/3600/86400 缓存，
    // 目录长出新子片后 index 已列出、子片却被缓存的 null 挡成 404。
    expect(code).toContain('throw new Error(VIDEO_SITEMAP_SHARD_OUT_OF_RANGE)')
    expect(code).not.toMatch(/videoSitemapShardCount\(items\)\)\s*return null/)
    const route = stripComments(read('app/videos/sitemap/[shard]/route.ts'))
    expect(route).toContain('err.message === VIDEO_SITEMAP_SHARD_OUT_OF_RANGE')
    expect(route).toContain('status: 404')
    expect(route).toContain('status: 503')
  })

  it('生成器与取数只在缓存作用域内出现，路由不直接全量生成', () => {
    const cacheAt = code.indexOf("'use cache'")
    expect(cacheAt).toBeGreaterThanOrEqual(0)
    for (const generator of ['generateVideoSitemapIndexXml', 'generateVideoSitemapXml']) {
      const genCalls = [...code.matchAll(new RegExp(generator + '\\(', 'g'))]
      expect(genCalls).toHaveLength(1)
      expect(genCalls[0].index).toBeGreaterThan(cacheAt)
    }
    // loadVideoCatalog 只在共用取数函数里出现一次
    const loadCalls = [...code.matchAll(/loadVideoCatalog\(\)/g)]
    expect(loadCalls).toHaveLength(1)
    for (const route of ['app/videos/sitemap.xml/route.ts', 'app/videos/sitemap/[shard]/route.ts']) {
      const routeCode = stripComments(read(route))
      expect(routeCode).not.toContain('loadVideoCatalog')
      expect(routeCode).not.toContain('generateVideoSitemap')
    }
  })
})

describe('app/videos/feed.xml/route.ts 生成层缓存', () => {
  const code = stripComments(read('app/videos/feed.xml/route.ts'))

  it("生成函数带 'use cache' 且 cacheLife 与 s-maxage=3600 同档", () => {
    expect(code).toMatch(/'use cache'/)
    expect(code).toMatch(/cacheLife\(\{\s*stale:\s*300,\s*revalidate:\s*3600,\s*expire:\s*86400\s*\}\)/)
    expect(code).toContain('s-maxage=3600')
  })

  it('cacheTag 挂视频索引存储标签，写侧失效能命中', () => {
    expect(code).toMatch(/cacheTag\(storageTag\(VIDEOS_INDEX_PATH\)\)/)
  })

  it('origin 在缓存外解析、生成在缓存内，GET 不再直接全量生成', () => {
    const getAt = code.indexOf('export async function GET')
    const cacheAt = code.indexOf("'use cache'")
    expect(getAt).toBeGreaterThanOrEqual(0)
    expect(cacheAt).toBeGreaterThan(getAt)
    // 生成器只应出现在缓存函数里（import 行除外）
    const genCalls = [...code.matchAll(/generateVideoRssFeed\(/g)]
    expect(genCalls).toHaveLength(1)
    expect(genCalls[0].index).toBeGreaterThan(cacheAt)
    // loadVideoCatalog 同理只在缓存内
    const loadCalls = [...code.matchAll(/loadVideoCatalog\(\)/g)]
    expect(loadCalls).toHaveLength(1)
    expect(loadCalls[0].index).toBeGreaterThan(cacheAt)
  })
})
