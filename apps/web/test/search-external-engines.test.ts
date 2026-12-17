/**
 * W466 守卫测试：零结果转多引擎出口的链接构造覆盖。
 *
 * 覆盖：
 * ① /search 四引擎 href 命中四域名（google/github/devv/bilibili）+ 查询词 encodeURIComponent 保留。
 * ② /search 浏览导航五出口：/category /tags /sites 恒在；/videos?q= /marketplace?q= 仅 q 非空渲染。
 * ③ ⌘K 四引擎（google/github/baidu/bing）+ 编码查询词 + rel 含 noopener noreferrer + 点击 setOpen(false)。
 * ④ 两套引擎集互不混入：/search 侧不得出现 baidu/bing，⌘K 侧不得出现 devv/bilibili。
 * ⑤ SpotlightZeroResults 三态文案存在（零结果态）。
 *
 * 断言锚点先存在性断言（防 -1 静默空段）；占语义结构不钉整段字面量。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

const isOverlayPath = (p: string): boolean => p.split(/[\\/]/).includes('web-overlay')

function overlaySource(rel: string): string {
  const direct = resolve(HERE, '..', rel)
  if (isOverlayPath(direct) && existsSync(direct)) return readFileSync(direct, 'utf8')
  const mirrored = resolve(HERE, '..', '..', 'web-overlay', rel)
  if (isOverlayPath(mirrored) && existsSync(mirrored)) return readFileSync(mirrored, 'utf8')
  throw new Error(`overlay source not found: ${rel}`)
}

/** 截取函数体：先断言锚点存在，再截到首个列 0 闭合 `\n}\n`（函数体列 0 缩进，首个列 0 `}` 即函数闭合）。 */
function sliceFunction(src: string, startMarker: string): string {
  const start = src.indexOf(startMarker)
  if (start < 0) throw new Error(`anchor not found: ${startMarker}`)
  const rest = src.slice(start)
  const close = rest.search(/\n}\n/)
  if (close < 0) throw new Error(`function body not closed after: ${startMarker}`)
  return rest.slice(0, close)
}

const SEARCH_RESULTS = overlaySource('src/app/search/search-results.tsx')
const SPOTLIGHT = overlaySource('src/components/search/spotlight-presentation.tsx')

describe('W466 /search 外部引擎出口（search-results.tsx）', () => {
  it('① 四引擎 href 命中四域名且顺序固定（google→github→devv→bilibili）', () => {
    const engines = [
      { name: 'Google', href: 'https://www.google.com/search?q=${encodeURIComponent(q)}' },
      { name: 'GitHub', href: 'https://github.com/search?q=${encodeURIComponent(q)}&type=repositories' },
      { name: 'Devv', href: 'https://devv.ai/search?q=${encodeURIComponent(q)}' },
      { name: 'Bilibili', href: 'https://search.bilibili.com/all?keyword=${encodeURIComponent(q)}' },
    ]
    const positions = engines.map((e) => {
      // 双锚：引擎 url 定义锚点（数组对象字面量）+ 渲染锚点 safeHref(engine.url)
      const defIdx = SEARCH_RESULTS.indexOf(`url: \`${e.href}\``)
      expect(defIdx, `engine url present: ${e.name}`).toBeGreaterThanOrEqual(0)
      expect(SEARCH_RESULTS, `render anchor present: ${e.name}`).toContain('safeHref(engine.url)')
      return { name: e.name, idx: defIdx }
    })
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i].idx, `${positions[i].name} renders after ${positions[i - 1].name}`).toBeGreaterThan(positions[i - 1].idx)
    }
    // GitHub 出口带仓库类型参数
    expect(SEARCH_RESULTS).toContain('https://github.com/search?q=${encodeURIComponent(q)}&type=repositories')
  })

  it('① 查询词经 encodeURIComponent 编码后拼进 href（不裸拼用户输入）', () => {
    const gateIdx = SEARCH_RESULTS.indexOf('{q ? (')
    expect(gateIdx, 'engine block gated by q').toBeGreaterThanOrEqual(0)
    const block = SEARCH_RESULTS.slice(gateIdx)
    expect(block).toContain('encodeURIComponent(q)')
    expect(block).toContain('safeHref(')
    expect(block).toContain('target="_blank"')
    expect(block).toContain('rel="noopener noreferrer nofollow"')
  })

  it('② 浏览导航五出口：/category /tags /sites 恒在', () => {
    for (const path of ['/category', '/tags', '/sites']) {
      // 浏览导航出口为普通字符串 href（非 safeHref 模板）
      expect(SEARCH_RESULTS, `nav exit present: ${path}`).toContain(`href="${path}"`)
    }
  })

  it('② /videos?q= 与 /marketplace?q= 仅 q 非空时渲染（门控串在 href 之前）', () => {
    const gateIdx = SEARCH_RESULTS.indexOf('{q ? (')
    expect(gateIdx).toBeGreaterThanOrEqual(0)
    const videosIdx = SEARCH_RESULTS.indexOf(`\`/videos?q=\${encodeURIComponent(q)}\``)
    const marketplaceIdx = SEARCH_RESULTS.indexOf(`\`/marketplace?q=\${encodeURIComponent(q)}\``)
    expect(videosIdx, 'videos gated by q').toBeGreaterThanOrEqual(0)
    expect(marketplaceIdx, 'marketplace gated by q').toBeGreaterThanOrEqual(0)
    expect(videosIdx).toBeGreaterThan(gateIdx)
    expect(marketplaceIdx).toBeGreaterThan(gateIdx)
  })

  it('④ /search 侧不得混入 baidu/bing（固定四引擎与 ⌘K 聚合是两条链路）', () => {
    expect(SEARCH_RESULTS).not.toContain('baidu')
    expect(SEARCH_RESULTS).not.toContain('bing')
  })
})

describe('W466 ⌘K 聚合搜索出口（spotlight-presentation.tsx）', () => {
  it('③ ⌘K 门控 {query.trim() && ( 为唯一锚点且块内含四引擎', () => {
    const gate = '{query.trim() && ('
    const first = SPOTLIGHT.indexOf(gate)
    expect(first, 'cmd-K aggregation gate present').toBeGreaterThanOrEqual(0)
    // 全文件唯一锚点
    expect(SPOTLIGHT.split(gate).length - 1).toBe(1)
    const block = SPOTLIGHT.slice(first)
    for (const href of [
      'https://www.google.com/search?q=${encodeURIComponent(query.trim())}',
      'https://github.com/search?q=${encodeURIComponent(query.trim())}',
      'https://www.baidu.com/s?wd=${encodeURIComponent(query.trim())}',
      'https://www.bing.com/search?q=${encodeURIComponent(query.trim())}',
    ]) {
      expect(block, `cmd-K engine present: ${href}`).toContain(`safeHref(\`${href}\`)`)
    }
  })

  it('③ 四引擎均 target=_blank + rel 含 noopener noreferrer + 点击 setOpen(false)', () => {
    const gate = '{query.trim() && ('
    const first = SPOTLIGHT.indexOf(gate)
    expect(first).toBeGreaterThanOrEqual(0)
    const block = SPOTLIGHT.slice(first, SPOTLIGHT.indexOf('\n                  )}\n', first))
    expect(block).toContain('target="_blank"')
    expect(block).toContain('rel="noopener noreferrer"')
    expect(block).toContain('onClick={() => setOpen(false)}')
  })

  it('④ ⌘K 侧不得混入 devv/bilibili', () => {
    expect(SPOTLIGHT).not.toContain('devv')
    expect(SPOTLIGHT).not.toContain('bilibili')
  })
})

describe('W466 SpotlightZeroResults 三态文案（spotlight-presentation.tsx）', () => {
  it('⑤ 三态文案存在：站点失败 / 插件通道不可用 / 真空态', () => {
    const body = sliceFunction(SPOTLIGHT, 'export function SpotlightZeroResults')
    expect(body).toContain('站点检索请求失败，暂时无法确认有没有匹配结果')
    expect(body).toContain('站点没有匹配；插件检索通道本次不可用，无法确认插件市场有没有相关结果')
    expect(body).toContain('没有找到相关站点')
    expect(body).toContain('0 条结果。没有与 “')
    // 三态门控：loading 假 + query 非空 + displayHits 空
    const gateIdx = body.indexOf('{!loading && query.trim() && displayHits.length === 0 && (')
    expect(gateIdx, 'zero-results three-state gate present').toBeGreaterThanOrEqual(0)
    // 两个失败态出口带重试
    expect(body).toContain('onClick={() => omni.retry()}')
    // 真空态两个出口：换关键词 / 去 AI 找站
    expect(body).toContain('setQuery(\'\')')
    expect(body).toContain("openCopilot({ query: q, source: 'spotlight' })")
  })

  it('⑤ 插件命中分流文案：0 条站点结果时明示下方是插件市场结果', () => {
    const body = sliceFunction(SPOTLIGHT, 'export function SpotlightZeroResults')
    expect(body).toContain('pluginHits && pluginHits.items.length > 0')
    expect(body).toContain('0 条站点结果。下方是插件市场的相关结果。')
  })
})
