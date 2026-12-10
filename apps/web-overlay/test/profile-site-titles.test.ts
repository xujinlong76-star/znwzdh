import { describe, expect, it, vi } from 'vitest'
import {
  loadProfileSiteTitles,
  PROFILE_SITE_TITLE_LIMIT,
} from '../src/lib/profile-site-titles'

describe('偏好页站点标题补全：只走公开的 /api/sites/:id', () => {
  it('预取命中不再请求，缺失项按 id 逐个补', async () => {
    const fetchSite = vi.fn(async (id: string) => ({ id, title: '标题-' + id }))
    const out = await loadProfileSiteTitles(['a', 'b', 'c'], { a: '已有 A' }, fetchSite)

    expect(fetchSite.mock.calls.map(([id]) => id)).toEqual(['b', 'c'])
    expect(out).toEqual({ a: '已有 A', b: '标题-b', c: '标题-c' })
  })

  it('单个站点 404/失败不拖垮其它标题', async () => {
    const fetchSite = vi.fn(async (id: string) => {
      if (id === 'gone') throw new Error('404 NOT_FOUND')
      return { id, title: '标题-' + id }
    })
    const out = await loadProfileSiteTitles(['gone', 'ok'], undefined, fetchSite)

    expect(out).toEqual({ ok: '标题-ok' })
    expect(fetchSite).toHaveBeenCalledTimes(2)
  })

  it('空标题/空结果不写入，展示层不会拿 UUID 冒充标题', async () => {
    const fetchSite = vi.fn(async (id: string) => ({ id, title: '' }))
    const out = await loadProfileSiteTitles(['a'], undefined, fetchSite)
    expect(out).toEqual({})
  })

  it('最多补 20 个：与页面展示的最近访问上限一致', async () => {
    const ids = Array.from({ length: PROFILE_SITE_TITLE_LIMIT + 5 }, (_, i) => 'id-' + i)
    const fetchSite = vi.fn(async (id: string) => ({ id, title: 't' }))
    const out = await loadProfileSiteTitles(ids, undefined, fetchSite)

    expect(fetchSite).toHaveBeenCalledTimes(PROFILE_SITE_TITLE_LIMIT)
    expect(Object.keys(out)).toHaveLength(PROFILE_SITE_TITLE_LIMIT)
  })
})
