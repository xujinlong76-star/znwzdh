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

import { normalizeSearchQuery, sitesQueryRedirectTarget } from '../src/lib/search-page'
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

  it('英文提示词须词边界：capital/rapid/report/decode 不误判 code', () => {
    // 旧错（独立复核 ISSUE 2）：includes 子串把 capital/rapid 里的 api、
    // annual report 里的 repo、decode 里的 code 误判为代码意图。
    expect(classifyTaskIntent('capital city travel')).toBe('general')
    expect(classifyTaskIntent('rapid transit map')).toBe('general')
    expect(classifyTaskIntent('annual report template')).toBe('general')
    expect(classifyTaskIntent('decode unicode online')).toBe('general')
    expect(classifyTaskIntent('videography basics')).toBe('general')
    // 真词边界仍命中：独立词、连字符、复数 s、中文混排。
    expect(classifyTaskIntent('api 文档')).toBe('code')
    expect(classifyTaskIntent('rest apis list')).toBe('code')
    expect(classifyTaskIntent('github repo search')).toBe('code')
    expect(classifyTaskIntent('sdk-download')).toBe('code')
    expect(classifyTaskIntent('learn to code')).toBe('code')
    expect(classifyTaskIntent('video tutorial')).toBe('video')
  })

  it('特殊字符经 encodeURIComponent 编码，不裸拼进 URL', () => {
    const q = 'a&b#c"d e'
    const enc = encodeURIComponent(q)
    expect(enc).toBe('a%26b%23c%22d%20e')
    for (const e of buildZeroResultEngines(q)) {
      expect(e.url).toContain(enc)
      expect(e.url).not.toContain('#')
      expect(e.url).not.toContain('"')
      expect(e.url).not.toContain(' ')
    }
    const byId = Object.fromEntries(buildZeroResultEngines(q).map((e) => [e.id, e.url]))
    expect(byId.baidu).toBe(`https://www.baidu.com/s?wd=${enc}`)
    // github 自带参数保留，查询词里的 & 已编码不会截断参数。
    expect(byId.github).toBe(`https://github.com/search?q=${enc}&type=repositories`)
  })
})

describe('/sites?q= 不再忽略搜索词', () => {
  it('proxy 层读 q 并跳 /search 带词（页面签名读 searchParams 会破 ISR 门禁）', () => {
    expect(sitesQueryRedirectTarget('/sites', '免费 绘图')).toBe(
      `/search?q=${encodeURIComponent('免费 绘图')}`,
    )
    expect(sitesQueryRedirectTarget('/other', '免费 绘图')).toBeNull()
    const proxy = read('src/proxy.ts')
    expect(proxy).toContain('sitesQueryRedirectTarget(')
    expect(proxy).toContain("req.nextUrl.searchParams.get('q')")
  })

  it('空白 q 归一为空串且跳转有守卫（不跳转）', () => {
    // 行为测归一函数；页面组件为服务端组件、直渲染需 Next 运行时，
    // 跳转守卫用源断言：redirect 只在 if (q) 分支内。
    expect(normalizeSearchQuery('   ')).toBe('')
    expect(normalizeSearchQuery('')).toBe('')
    expect(normalizeSearchQuery(undefined)).toBe('')
    expect(sitesQueryRedirectTarget('/sites', '   ')).toBeNull()
    expect(sitesQueryRedirectTarget('/sites', undefined)).toBeNull()
  })
})

describe('零结果区渲染接线', () => {
  // 组件为服务端组件且依赖取数层，直渲染需 Next 运行时；本组为源断言，
  // 断言范围收窄到引擎锚点/调用守卫本身，不冒充行为测。
  it('search-results 用统一引擎表，外跳 noopener 且无 prefetch', () => {
    const src = read('src/app/search/search-results.tsx') + '\n' + read('src/app/search/search-results-extras.tsx')
    expect(src).toContain('buildZeroResultEngines')
    expect(src).not.toContain('Google 开发者搜索')
    const start = src.indexOf('buildZeroResultEngines(q).map')
    expect(start).toBeGreaterThan(-1)
    const anchor = src.slice(start, src.indexOf('</a>', start))
    expect(anchor).toContain('<a')
    expect(anchor).not.toContain('<Link')
    expect(anchor).toContain('target="_blank"')
    expect(anchor).toContain('rel="noopener noreferrer nofollow"')
    expect(anchor).not.toContain('prefetch')
  })

  it('有站点结果时不渲染零结果区（调用守卫）', () => {
    const src = read('src/app/search/search-results.tsx')
    expect(src).toContain('!failed && hits.length === 0 && unavailable.length === 0')
  })

  it('Spotlight 零结果用同一八引擎表（旧错：浮层硬编码四引擎，搜狗/知乎/Devv/Bilibili 缺席且不分意图）', () => {
    const src = read('src/components/search/spotlight-presentation.tsx')
    expect(src).toContain("from '@/lib/zero-result-engines'")
    const start = src.indexOf('buildZeroResultEngines(query.trim()).map')
    expect(start).toBeGreaterThan(-1)
    const anchor = src.slice(start, src.indexOf('</a>', start))
    expect(anchor).toContain('target="_blank"')
    expect(anchor).toContain('rel="noopener noreferrer nofollow"')
    // 硬编码引擎地址只许留在 lib/zero-result-engines 一处
    expect(src).not.toContain('google.com/search?q=')
    expect(src).not.toContain('baidu.com/s?wd=')
    expect(src).not.toContain('bing.com/search?q=')
  })

  it('search-palette 空态与底栏两处同走八引擎表（旧错：手写四引擎两处，搜狗/知乎/Devv/Bilibili 缺席、rel 缺 nofollow）', () => {
    const src = read('src/components/search/search-palette-presentation.tsx')
    expect(src).toContain("from '@/lib/zero-result-engines'")
    const marker = 'buildZeroResultEngines(query.trim()).map'
    // 空态一处 + 有结果底栏一处，恰 2 次（防只改一处漏第二处）
    expect(src.split(marker).length - 1).toBe(2)
    let from = 0
    for (let i = 0; i < 2; i++) {
      const start = src.indexOf(marker, from)
      expect(start).toBeGreaterThan(-1)
      const anchor = src.slice(start, src.indexOf('</a>', start))
      expect(anchor).toContain('target="_blank"')
      expect(anchor).toContain('rel="noopener noreferrer nofollow"')
      expect(anchor).not.toContain('prefetch')
      expect(anchor).not.toContain('<Link')
      from = start + marker.length
    }
    // 硬编码引擎地址只许留在 lib/zero-result-engines 一处
    expect(src).not.toContain('google.com/search?q=')
    expect(src).not.toContain('baidu.com/s?wd=')
    expect(src).not.toContain('bing.com/search?q=')
    expect(src).not.toContain('github.com/search?q=')
  })

  it('全网穿透文案不作「站内没有」过度断言，插件命中时限定为站点', () => {
    // 旧错（独立复核 ISSUE 1）：插件有命中/筛选零命中时同样渲染，
    // 「站内没有」与上方插件分区及标题限定口径自相矛盾。
    const src = read('src/app/search/search-results.tsx')
    expect(src).not.toContain('站内没有，直接去外部引擎')
    expect(src).toContain('当前条件下没有找到站点')
    expect(src).toContain('站点暂无匹配，也可以直接去外部引擎')
  })
})
