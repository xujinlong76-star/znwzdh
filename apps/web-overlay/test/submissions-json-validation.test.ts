/**
 * 投稿 BFF 请求体校验守卫：坏 JSON / null / 数组必须回 400，不许落外层 catch 回 500。
 *
 * 此前 POST /api/submissions 与 PATCH /api/submissions/[number] 裸 await
 * request.json()，公开投稿端点收到坏 JSON 直接 500「服务器错误」，与中枢
 * 已回 400 的口径不一致。照 api/site/route.ts 先例：catch 后统一判对象。
 *
 * 20:47 搭车扩展：admin 门后 resource 家族（POST/DELETE /api/resource、
 * POST /api/resource/check-references）同型 3 处裸 json 一并守卫，
 * 该族错误形状为 {error}，与投稿族 {success,message} 各守本族口径。
 *
 * 22:17 搭车扩展：admin 门后 navigation 家族 5 文件 8 处同型裸 json
 * （navigation、reorder、[id]、[id]/items、[id]/categories）一并守卫，
 * 错误形状同为 {error}。
 *
 * 23:17 搭车扩展：admin 门后 videos 家族 5 文件 8 处 + website-metadata
 * 1 处同型裸 json 一并守卫（数组体此前可把下标键污染写进 videos.json）；
 * B 组默认触发四处与 items PUT item:null 已于 00:17 搭车收口（见文末）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe.each([
  'src/app/api/submissions/route.ts',
  'src/app/api/submissions/[number]/route.ts',
])('投稿请求体校验：%s', (rel) => {
  const src = overlaySource(rel)

  it('request.json() 必须带 catch 兜底，不裸抛进 500', () => {
    expect(src).toContain('await request.json().catch(() => null)')
    expect(src).not.toMatch(/await request\.json\(\)(?!\.catch)/)
  })

  it('非 JSON 对象（null/数组/标量）回 400 明确错误', () => {
    expect(src).toContain("typeof parsed !== 'object'")
    expect(src).toContain('Array.isArray(parsed)')
    expect(src).toContain("message: '请求体必须是 JSON 对象'")
    expect(src).toContain('{ status: 400 }')
  })
})

describe.each([
  'src/app/api/resource/route.ts',
  'src/app/api/resource/check-references/route.ts',
])('资源请求体校验：%s', (rel) => {
  const src = overlaySource(rel)

  it('request.json() 必须带 catch 兜底，不裸抛进 500', () => {
    expect(src).toContain('await request.json().catch(() => null)')
    expect(src).not.toMatch(/await request\.json\(\)(?!\.catch)/)
  })

  it('非 JSON 对象（null/数组/标量）回 400 明确错误', () => {
    expect(src).toContain("typeof parsed !== 'object'")
    expect(src).toContain('Array.isArray(parsed)')
    expect(src).toContain("error: '请求体必须是 JSON 对象'")
    expect(src).toContain('{ status: 400 }')
  })
})

describe.each([
  'src/app/api/navigation/route.ts',
  'src/app/api/navigation/reorder/route.ts',
  'src/app/api/navigation/[id]/route.ts',
  'src/app/api/navigation/[id]/items/route.ts',
  'src/app/api/navigation/[id]/categories/route.ts',
])('导航请求体校验：%s', (rel) => {
  const src = overlaySource(rel)

  it('request.json() 必须带 catch 兜底，不裸抛进 500', () => {
    expect(src).toContain('await request.json().catch(() => null)')
    expect(src).not.toMatch(/await request\.json\(\)(?!\.catch)/)
  })

  it('非 JSON 对象（null/数组/标量）回 400 明确错误', () => {
    expect(src).toContain("typeof parsed !== 'object'")
    expect(src).toContain('Array.isArray(parsed)')
    expect(src).toContain("error: '请求体必须是 JSON 对象'")
    expect(src).toContain('{ status: 400 }')
  })
})

describe.each([
  'src/app/api/videos/route.ts',
  'src/app/api/videos/[id]/route.ts',
  'src/app/api/videos/[id]/items/route.ts',
  'src/app/api/videos/history/route.ts',
  'src/app/api/videos/resolve/route.ts',
  'src/app/api/website-metadata/route.ts',
])('视频/元数据请求体校验：%s', (rel) => {
  const src = overlaySource(rel)

  it('request.json() 必须带 catch 兜底，不裸抛进 500', () => {
    expect(src).toContain('await request.json().catch(() => null)')
    expect(src).not.toMatch(/await request\.json\(\)(?!\.catch)/)
  })

  it('非 JSON 对象（null/数组/标量）回 400 明确错误', () => {
    expect(src).toContain("typeof parsed !== 'object'")
    expect(src).toContain('Array.isArray(parsed)')
    expect(src).toContain("error: '请求体必须是 JSON 对象'")
    expect(src).toContain('{ status: 400 }')
  })
})

/**
 * 00:17 搭车扩展（B 组默认触发 + items PUT 污染）：
 * - videos 四处默认触发端点此前 catch 成 {} 后按最重默认真跑
 *   （全量巡检/全库 enrich+IndexNow/真采集写库），空 body/坏 JSON/null
 *   与合法 {} 不可区分；改为解析失败或非对象回 400，合法 {} 保持默认。
 * - navigation/videos items PUT 此前 item:null 不 500 直接污染落盘，
 *   视频侧下游 GET signIcon 读 item.icon 还会 500；PUT/POST 均须校验
 *   item 为非空对象且 id/title 非空字符串，否则 400 不落盘。
 */
describe.each([
  'src/app/api/videos/ai-autonomous-harvest/route.ts',
  'src/app/api/videos/seo-index/route.ts',
  'src/app/api/videos/harvest/route.ts',
])('默认触发端点请求体校验：%s', (rel) => {
  const src = overlaySource(rel)

  it('不得 catch 成 {} 默认真跑，解析失败回 400', () => {
    expect(src).toContain('await request.json().catch(() => null)')
    expect(src).not.toContain('request.json().catch(() => ({}))')
    expect(src).toContain("typeof parsed !== 'object'")
    expect(src).toContain('Array.isArray(parsed)')
    expect(src).toContain('{ status: 400 }')
  })
})

describe('默认触发端点请求体校验：health-sweep', () => {
  const src = overlaySource('src/app/api/videos/health-sweep/route.ts')

  it('空 body 不得触发全量巡检，解析失败回 400', () => {
    expect(src).toContain('await request.json().catch(() => null)')
    expect(src).not.toContain('request.json().catch(() => ({}))')
    expect(src).not.toContain('body ?? {}')
    expect(src).toContain("typeof body !== 'object'")
    expect(src).toContain('Array.isArray(body)')
  })
})

describe.each([
  'src/app/api/navigation/[id]/items/route.ts',
  'src/app/api/videos/[id]/items/route.ts',
])('items item 校验（防 null 污染落盘）：%s', (rel) => {
  const src = overlaySource(rel)

  it('PUT/POST 校验 item 非空对象且 id/title 非空', () => {
    expect(src).toContain("typeof item.id !== 'string'")
    expect(src).toContain("typeof item.title !== 'string'")
    expect(src).toContain('item 必须是非空对象且包含非空 id 与 title')
  })
})
