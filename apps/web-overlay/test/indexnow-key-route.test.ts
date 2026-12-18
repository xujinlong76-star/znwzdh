import { afterEach, describe, expect, it, afterAll, vi } from 'vitest'
import { GET, readIndexNowKey } from '../src/app/indexnow-key.txt/route'

/**
 * IndexNow key 路由 env 口径守卫（#844）：推送端（video-seo.ts / seo-index
 * 路由 / scripts/indexnow.mjs）均兼容 INDEXNOW_KEY 别名，本路由必须同口径，
 * 否则只配别名部署时 keyLocation 404、引擎校验失败整批 403。
 */
const SAVED = { ...process.env }
afterEach(() => {
  process.env = { ...SAVED }
})

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('indexnow-key.txt 路由 env 口径', () => {
  it('NAVHUB_INDEXNOW_KEY 优先于别名', () => {
    process.env.NAVHUB_INDEXNOW_KEY = 'navhub-key-12345678'
    process.env.INDEXNOW_KEY = 'alias-key-12345678'
    expect(readIndexNowKey()).toBe('navhub-key-12345678')
  })

  it('只配别名 INDEXNOW_KEY 时回退返回别名', async () => {
    delete process.env.NAVHUB_INDEXNOW_KEY
    process.env.INDEXNOW_KEY = 'alias-key-12345678'
    expect(readIndexNowKey()).toBe('alias-key-12345678')
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('alias-key-12345678')
  })

  it('NAVHUB 格式非法时回退到合法别名', () => {
    process.env.NAVHUB_INDEXNOW_KEY = 'bad key!'
    process.env.INDEXNOW_KEY = 'alias-key-12345678'
    expect(readIndexNowKey()).toBe('alias-key-12345678')
  })

  it('两者都未配置或非法时 404 不输出假 key', async () => {
    delete process.env.NAVHUB_INDEXNOW_KEY
    process.env.INDEXNOW_KEY = 'x'
    expect(readIndexNowKey()).toBeNull()
    const res = await GET()
    expect(res.status).toBe(404)
  })
})
