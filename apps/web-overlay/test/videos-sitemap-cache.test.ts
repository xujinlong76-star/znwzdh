import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * /videos/sitemap.xml 与 /videos/feed.xml 生成缓存守卫（2026-12-18）。
 *
 * 实测：sitemap 6063 条 / 7.92MB，未压缩公网总耗时 23.5s（gzip 6.2s）。
 * 两条路由此前只有响应头 s-maxage，没有生成层缓存：nginx 缓存过期/未命中时
 * 每次都要全量读目录 + enrich 6000+ 条 + 拼整份 XML，2 核小机上直接超时。
 * 顶层 /feed.xml 与主 sitemap 早已用 'use cache' 包住生成，这两条漏了。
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

describe.each([
  ['app/videos/sitemap.xml/route.ts', 'generateVideoSitemapXml'],
  ['app/videos/feed.xml/route.ts', 'generateVideoRssFeed'],
])('%s 生成层缓存', (rel, generator) => {
  const code = stripComments(read(rel))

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
    const genCalls = [...code.matchAll(new RegExp(generator + '\\(', 'g'))]
    expect(genCalls).toHaveLength(1)
    expect(genCalls[0].index).toBeGreaterThan(cacheAt)
    // loadVideoCatalog 同理只在缓存内
    const loadCalls = [...code.matchAll(/loadVideoCatalog\(\)/g)]
    expect(loadCalls).toHaveLength(1)
    expect(loadCalls[0].index).toBeGreaterThan(cacheAt)
  })
})
