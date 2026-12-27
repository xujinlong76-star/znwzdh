/**
 * 百度自动推送门控守卫。
 *
 * 意图：push.js 外发完整 URL+查询串，根布局不得无门控全站加载；
 * noindex/私有前缀/带查询串或 hash 的页面一律不推送。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  BAIDU_AUTO_PUSH_SCRIPT,
  BAIDU_AUTO_PUSH_SRC,
  shouldLoadBaiduAutoPush,
} from '../src/lib/baidu-auto-push'

const base = { pathname: '/', search: '', hash: '', robotsContent: null }

describe('shouldLoadBaiduAutoPush', () => {
  it('公开无参页面照常推送', () => {
    expect(shouldLoadBaiduAutoPush(base)).toBe(true)
    expect(shouldLoadBaiduAutoPush({ ...base, pathname: '/site/abc' })).toBe(true)
    expect(shouldLoadBaiduAutoPush({ ...base, pathname: '/cn-direct', robotsContent: 'index,follow' })).toBe(true)
  })

  it('noindex 页面不推送', () => {
    expect(shouldLoadBaiduAutoPush({ ...base, robotsContent: 'noindex,follow' })).toBe(false)
    expect(shouldLoadBaiduAutoPush({ ...base, pathname: '/search', robotsContent: 'NOINDEX' })).toBe(false)
  })

  it('私有/功能前缀不推送，前缀近似路径不误伤', () => {
    for (const pathname of ['/admin', '/admin/sites', '/auth/signin', '/me', '/me/favorites', '/search', '/api/health']) {
      expect(shouldLoadBaiduAutoPush({ ...base, pathname })).toBe(false)
    }
    expect(shouldLoadBaiduAutoPush({ ...base, pathname: '/search-tools' })).toBe(true)
    expect(shouldLoadBaiduAutoPush({ ...base, pathname: '/media' })).toBe(true)
  })

  it('带查询串或 hash 不推送（防搜索词/callbackUrl/token 外发）', () => {
    expect(shouldLoadBaiduAutoPush({ ...base, pathname: '/search', search: '?q=ai' })).toBe(false)
    expect(shouldLoadBaiduAutoPush({ ...base, search: '?utm_source=x' })).toBe(false)
    expect(shouldLoadBaiduAutoPush({ ...base, hash: '#section' })).toBe(false)
  })
})

describe('BAIDU_AUTO_PUSH_SCRIPT 与根布局接线', () => {
  it('内联脚本含三道门且只在通过后加载 push.js', () => {
    expect(BAIDU_AUTO_PUSH_SCRIPT).toContain('noindex')
    expect(BAIDU_AUTO_PUSH_SCRIPT).toContain('window.location.search')
    expect(BAIDU_AUTO_PUSH_SCRIPT).toContain('/admin')
    expect(BAIDU_AUTO_PUSH_SCRIPT).toContain(BAIDU_AUTO_PUSH_SRC)
  })

  it('layout.tsx 不得再以 src 无门控直载 push.js', () => {
    const layout = readFileSync(new URL('../src/app/layout.tsx', import.meta.url), 'utf8')
    expect(layout).not.toContain(`src="${BAIDU_AUTO_PUSH_SRC}"`)
    expect(layout).toContain('BAIDU_AUTO_PUSH_SCRIPT')
  })
})
