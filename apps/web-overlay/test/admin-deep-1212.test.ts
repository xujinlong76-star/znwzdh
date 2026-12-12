/**
 * 管理台深测守卫（2026-12-12）：
 * 1. 投稿审核：中枢 PATCH 回 { ok:true }，BFF 必须归一 success，
 *    否则管理页把成功当失败（不刷新、不关弹窗、误导重试）。
 * 2. 链接巡检批量处置：清单默认 1000 条、接口单批上限 200，
 *    全选批量必须分片提交，否则整批 400。
 * 3. 投稿列表加载失败必须显式报错，不能静默渲染成「暂无投稿」。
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

describe('投稿审核 BFF 形状归一', () => {
  const route = overlaySource('src/app/api/submissions/[number]/route.ts')
  it('中枢回执归一 success:true，不裸透传 { ok }', () => {
    expect(route).not.toContain('return NextResponse.json(body)')
    expect(route).toContain('success: true')
  })
  it('中枢 ok:false（HTTP 200）也按失败处理', () => {
    expect(route).toContain("body.ok === false")
  })
})

describe('投稿列表加载失败显式报错', () => {
  const page = overlaySource('src/app/admin/submissions/page.tsx')
  it('fetchSubmissions 失败时 toast/报错而非静默空列表', () => {
    const start = page.indexOf('const fetchSubmissions')
    const end = page.indexOf('useEffect', start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const fn = page.slice(start, end)
    expect(fn).toContain('toast')
    expect(fn).toContain('data.message')
  })
})

describe('链接巡检批量处置分片', () => {
  const page = overlaySource('src/app/admin/data/link-health/page.tsx')
  it('按接口上限 200 分片提交并汇总 updated', () => {
    expect(page).toContain('VISIBILITY_BATCH_SIZE = 200')
    expect(page).toContain('slice(i, i + VISIBILITY_BATCH_SIZE)')
  })
  it('清单截断时如实提示总数（total）', () => {
    expect(page).toContain('total')
    expect(page).toContain('data.total')
  })
})
