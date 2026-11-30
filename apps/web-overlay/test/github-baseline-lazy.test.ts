/**
 * W8-09：github.ts 基线改 await import() 懒加载 + 修正过期“12.4MB”注释。
 *
 * 锁：
 * 1. 源码守卫：github.ts 顶层不再静态 import 4 个 content JSON（构建期即解析
 *    并常驻内存，videos.json 实测 2,930,685 B）；降级路径改走 baselineFor 里
 *    的 await import()；
 * 2. 注释数字：不再声称 videos.json“达 12.4MB”，改为仓库实测约 2.9MB；
 * 3. 运行时：中枢不可达时，降级读 videos.json 仍能拿到基线（懒加载真的把
 *    2.9MB 文件读回来了），且 navigationItems 为 12 个分类。
 *
 * 运行时部分套路同 github-fallback.test.ts：STORAGE_ADAPTER=http + fetch
 * 模拟连接级故障，强制走降级路径。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('@/lib/auth', () => ({
  auth: () => Promise.resolve(null),
}))

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

process.env.STORAGE_ADAPTER = 'http'
process.env.NAVHUB_STORAGE_BASE_URL = 'http://127.0.0.1:8787'
process.env.NAVHUB_STORAGE_COOLDOWN_MS = '0'

async function freshGithub() {
  vi.resetModules()
  return import('@/lib/github')
}

type GithubModule = typeof import('@/lib/github')
let github: GithubModule

beforeEach(async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'))
  github = await freshGithub()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('W8-09 基线懒加载（源码守卫）', () => {
  it('顶层无静态 JSON import，基线只在 baselineFor 里 await import()', () => {
    const src = overlaySource('src/lib/github.ts')
    expect(src).not.toMatch(/^import\s+\w+\s+from\s+["']@\/navsphere\/content\/.*\.json["']/m)
    expect(src).toContain('async function baselineFor')
    for (const file of ['navigation.json', 'site.json', 'videos.json', 'resource-metadata.json']) {
      expect(src, `baselineFor 未懒加载 ${file}`).toContain(`await import("@/navsphere/content/${file}")`)
    }
  })

  it('过期“12.4MB”数字已修正为仓库实测约 2.9MB', () => {
    const src = overlaySource('src/lib/github.ts')
    expect(src).not.toContain('达 12.4MB')
    expect(src).not.toContain('12MB 的 videos.json')
    expect(src).toContain('2,930,685')
    expect(src).toContain('约 2.9MB')
  })
})

describe('W8-09 降级读仍能拿到基线（懒加载真的生效）', () => {
  it('中枢不可达时 videos.json 降级读回 12 个分类的基线', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const doc = await github.getFileContent<{ navigationItems?: Array<{ id?: string }> }>(
      'src/navsphere/content/videos.json',
    )
    expect(Array.isArray(doc.navigationItems)).toBe(true)
    expect(doc.navigationItems).toHaveLength(12)
    expect(doc.navigationItems?.[0]?.id).toBe('cat_ai_engineering')
  })
})

afterAll(() => {
  delete process.env.STORAGE_ADAPTER
  delete process.env.NAVHUB_STORAGE_BASE_URL
  delete process.env.NAVHUB_STORAGE_COOLDOWN_MS
})
