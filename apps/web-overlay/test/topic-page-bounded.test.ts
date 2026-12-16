/**
 * /topic 专题页取数有界守卫（2026-12-16 晚班 20s 超时事故）。
 *
 * 事故根因：b3c421dcf 把 hubGet 的 revalidate 改成 0 并删掉 timeoutMs，
 * 'use cache' 下每次请求实时翻页 10x1000 条、单块请求无超时，页面 20s+ 挂起。
 * 守卫钉三件事：缓存 revalidate>0、每块请求带超时>0、翻页上界显式声明。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 测试同时存在于 overlay/test 与 apps/web/test 镜像两侧 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

const SRC = overlayFile('src/app/topic/[filter]/page.tsx')

function topicCatalogCall(src: string): string {
  const start = src.indexOf('fetchPagedCatalog<HubSite>(')
  expect(start).toBeGreaterThan(-1)
  const end = src.indexOf('loadCategories(', start)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

describe('/topic 专题页取数有界', () => {
  it('hubGet 必须带正数 revalidate（走 Data Cache，不逐请求实时全量翻页）', () => {
    const call = topicCatalogCall(SRC)
    const m = call.match(/hubGet<HubSite\[\]>\([^,]+,\s*(\d+)/)
    expect(m).not.toBeNull()
    expect(Number(m![1])).toBeGreaterThan(0)
  })

  it('hubGet 必须显式传正数 timeoutMs（单块请求有超时，不许无界等待）', () => {
    const call = topicCatalogCall(SRC)
    expect(call).toMatch(/hubGet<HubSite\[\]>\([^,]+,\s*\d+\s*,\s*\d+\s*\)/)
  })

  it('fetchPagedCatalog 必须显式声明翻页上界 maxChunks', () => {
    const call = topicCatalogCall(SRC)
    expect(call).toMatch(/maxChunks\s*:\s*\d+/)
  })
})
