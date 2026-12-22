/**
 * 零结果转多引擎 + 任务意图（P1 机会第一，FIX-QUEUE #6）。
 *
 * 旧错：/search 零结果「全网穿透」只有 Google/GitHub/Devv/Bilibili，
 * 中文用户最常用的百度/必应/搜狗/知乎缺席（浮层里却有，前后不一致）；
 * 且不分任务意图，搜「视频教程」和搜「开源代码」引擎顺序一模一样；
 * /sites?q= 直接忽略搜索词，用户带词进来看到全量目录以为搜过了。
 *
 * 本守卫锁：引擎表齐全且地址真实、查询词编码、任务意图排序、
 * 空词不给引擎、/sites?q= 跳 /search 带词、零结果区外跳 rel 安全。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildZeroResultEngines, classifyTaskIntent } from '../src/lib/zero-result-engines'

const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

describe('零结果多引擎表', () => {
  it('通用词：百度/必应在前，八引擎齐全，地址与编码正确', () => {
    const engines = buildZeroResultEngines('免费 AI 绘图')
    const ids = engines.map((e) => e.id)
    expect(ids).toEqual(['baidu', 'bing', 'google', 'sogou', 'zhihu', 'github', 'devv', 'bilibili'])
    const byId = Object.fromEntries(engines.map((e) => [e.id, e.url]))
    expect(byId.baidu).toBe(`https://www.baidu.com/s?wd=${encodeURIComponent('免费 AI 绘图')}`)
    expect(byId.bing).toBe(`https://www.bing.com/search?q=${encodeURIComponent('免费 AI 绘图')}`)
    expect(byId.google).toBe(`https://www.google.com/search?q=${encodeURIComponent('免费 AI 绘图')}`)
    expect(byId.sogou).toBe(`https://www.sogou.com/web?query=${encodeURIComponent('免费 AI 绘图')}`)
    expect(byId.zhihu).toBe(`https://www.zhihu.com/search?type=content&q=${encodeURIComponent('免费 AI 绘图')}`)
    expect(byId.github).toContain('github.com/search?q=')
    expect(byId.bilibili).toContain('search.bilibili.com/all?keyword=')
    for (const e of engines) expect(e.url.startsWith('https://')).toBe(true)
  })

  it('空词/纯空白不给引擎（不硬凑出口）', () => {
    expect(buildZeroResultEngines('')).toEqual([])
    expect(buildZeroResultEngines('   ')).toEqual([])
  })

  it('任务意图：视频/教程词把 Bilibili 提前，代码/开源词把 GitHub/Devv 提前', () => {
    expect(classifyTaskIntent('剪映视频教程')).toBe('video')
    expect(buildZeroResultEngines('剪映视频教程')[0].id).toBe('bilibili')
    expect(classifyTaskIntent('开源 OCR 代码库')).toBe('code')
    expect(buildZeroResultEngines('开源 OCR 代码库').slice(0, 2).map((e) => e.id)).toEqual(['github', 'devv'])
    expect(classifyTaskIntent('免费中文免注册绘图')).toBe('general')
  })
})

describe('/sites?q= 不再忽略搜索词', () => {
  it('sites 页读 searchParams.q 并跳 /search 带词', () => {
    const src = read('src/app/sites/page.tsx')
    expect(src).toContain('searchParams')
    expect(src).toContain('normalizeSearchQuery')
    expect(src).toContain("redirect(`/search?q=${encodeURIComponent(q)}`)")
  })
})

describe('零结果区渲染接线', () => {
  it('search-results 用统一引擎表，外跳 noopener 且无 prefetch', () => {
    const src = read('src/app/search/search-results.tsx')
    expect(src).toContain('buildZeroResultEngines')
    expect(src).toContain('rel="noopener noreferrer nofollow"')
    expect(src).not.toContain('Google 开发者搜索')
  })
})
