/**
 * /compare 候选清单导出与分享守卫（2026-12-27 同行研究落地）。
 * 覆盖：分享编码往返、损坏/超限参数诚实报错、重复清洗不静默吞、
 * Markdown 转义、真实字段与核验/巡检日期、无数据留空不编。
 */
import { describe, expect, it } from 'vitest'

import {
  buildCompareShareHref,
  buildCompareShortlistMarkdown,
  decodeCompareShareParam,
  encodeCompareShareParam,
  escapeMarkdownText,
} from '../src/lib/compare-shortlist'
import {
  buildCompareHref,
  normalizeComparisonItem,
  parseCompareSiteIdParams,
  validateCompareSiteIds,
  type ComparisonItem,
} from '../src/lib/compare'

function item(overrides: Record<string, unknown> = {}): ComparisonItem {
  const base = normalizeComparisonItem({
    siteId: '3f8a1c2e-0000-4000-8000-000000000001',
    slug: 'chatgpt',
    title: 'ChatGPT',
    url: 'https://chatgpt.com/',
    pricing: { value: '免费增值', source: '站点分面', verified: true, verifiedAt: 1766534400000 },
    price: { value: null, source: '', verified: false, verifiedAt: null },
    freeQuota: { value: '免费版可用', source: '工具事实', verified: true, verifiedAt: 1766534400000 },
    chineseSupport: { value: '支持中文', source: '工具事实', verified: true, verifiedAt: 1766534400000 },
    cnAvailability: { value: null, source: '', verified: false, verifiedAt: null },
    tags: { value: ['AI 对话', '免费'], source: '站点标签', verified: true, verifiedAt: null },
    platform: { value: ['Web'], source: '站点分面', verified: true, verifiedAt: null },
    form: { value: ['网页'], source: '站点分面', verified: true, verifiedAt: null },
    maintenance: {
      value: '可达',
      source: '健康巡检',
      verified: true,
      verifiedAt: 1766620800000,
      lastCheckedAt: 1766620800000,
    },
  })
  if (!base) throw new Error('fixture failed')
  return { ...base, ...overrides } as ComparisonItem
}

describe('分享链接编码往返', () => {
  it('2–4 站编码后可还原，顺序保留，含特殊字符标识不串位', () => {
    const ids = ['chatgpt', 'a,b', '中文站', 'x/y?z']
    const encoded = encodeCompareShareParam(ids)
    expect(encoded.startsWith('v1.')).toBe(true)
    expect(encoded).not.toContain(',')
    const decoded = decodeCompareShareParam(encoded)
    expect(decoded).toEqual({ ok: true, siteIds: ids, warnings: [] })
    expect(buildCompareShareHref(ids, 'https://www.58q8.com')).toBe(
      `https://www.58q8.com/compare?list=${encoded}`,
    )
  })

  it('含逗号标识端到端不串位：解码→页面校验→跳转链接→参数解析全程保真', () => {
    const decoded = decodeCompareShareParam(encodeCompareShareParam(['a,b', 'c']))
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) return
    // 页面层校验不得 join(',') 再 split 把 'a,b' 拆成两站
    expect(validateCompareSiteIds(decoded.siteIds)).toEqual({ ok: true, siteIds: ['a,b', 'c'] })
    const href = buildCompareHref(decoded.siteIds)
    expect(href).toBe('/compare?siteIds=a%2Cb&siteIds=c')
    const params = new URLSearchParams(href.split('?')[1])
    expect(parseCompareSiteIdParams(params.getAll('siteIds'))).toEqual(['a,b', 'c'])
    // 旧单参数逗号切分兼容不变
    expect(parseCompareSiteIdParams(['a,b,c'])).toEqual(['a', 'b', 'c'])
  })

  it('编码端拒绝少于 2 站与多于 4 站', () => {
    expect(() => encodeCompareShareParam(['only'])).toThrow(/2–4/)
    expect(() => encodeCompareShareParam(['a', 'b', 'c', 'd', 'e'])).toThrow(/最多对比 4/)
  })
})

describe('损坏/超限参数诚实报错，不静默吞', () => {
  it('非 v1 前缀、非法 base64url、非 JSON、非字符串数组一律报错', () => {
    for (const raw of ['garbage', 'v1.!!!', 'v1.aGVsbG8', 'v1.WzFd', 'v2.WyJhIiwiYiJd', '']) {
      const decoded = decodeCompareShareParam(raw)
      expect(decoded.ok, raw).toBe(false)
      if (!decoded.ok) expect(decoded.error).toMatch(/分享链接/)
    }
  })

  it('超限 5 站报错而非截断；不足 2 站报错', () => {
    const five = 'v1.' + Buffer.from(JSON.stringify(['a', 'b', 'c', 'd', 'e'])).toString('base64url')
    const decodedFive = decodeCompareShareParam(five)
    expect(decodedFive.ok).toBe(false)
    if (!decodedFive.ok) expect(decodedFive.error).toMatch(/最多对比 4/)
    const one = 'v1.' + Buffer.from(JSON.stringify(['a'])).toString('base64url')
    expect(decodeCompareShareParam(one).ok).toBe(false)
  })

  it('重复与空白标识被清洗且带 warnings 明示，不静默', () => {
    const raw = 'v1.' + Buffer.from(JSON.stringify(['a', ' a ', '', 'b'])).toString('base64url')
    const decoded = decodeCompareShareParam(raw)
    expect(decoded.ok).toBe(true)
    if (decoded.ok) {
      expect(decoded.siteIds).toEqual(['a', 'b'])
      expect(decoded.warnings.length).toBeGreaterThan(0)
      expect(decoded.warnings.join('')).toMatch(/重复|空白/)
    }
  })

  it('过长参数直接报错', () => {
    const decoded = decodeCompareShareParam('v1.' + 'A'.repeat(2000))
    expect(decoded.ok).toBe(false)
  })
})

describe('Markdown 候选清单', () => {
  it('含站名、58q8 详情链接、真实标签字段、核验与巡检日期、分享链接', () => {
    const md = buildCompareShortlistMarkdown([item(), item({ siteId: 'deepseek', title: 'DeepSeek' })], {
      origin: 'https://www.58q8.com',
      exportedAt: 1766707200000,
    })
    expect(md).toContain('# 58q8 候选清单')
    expect(md).toContain('[ChatGPT](https://www.58q8.com/site/chatgpt)')
    expect(md).toContain('免费增值')
    expect(md).toContain('免费版可用')
    expect(md).toContain('支持中文')
    expect(md).toContain('AI 对话')
    expect(md).toContain('核验日期')
    expect(md).toContain('2025/12/24')
    expect(md).toContain('巡检日期')
    expect(md).toContain('2025/12/25')
    expect(md).toContain('https://www.58q8.com/compare?list=v1.')
    // 无真实数据的格子留空标注，不编造
    expect(md).toContain('暂无（未核验）')
  })

  it('Markdown 转义：标题/值里的管道符、括号、星号、换行不破表', () => {
    expect(escapeMarkdownText('a|b[c](d)*e\nf')).toBe('a\\|b\\[c\\]\\(d\\)\\*e f')
    const evil = item({ title: 'Evil|](https://evil.example) *x*' })
    const md = buildCompareShortlistMarkdown([evil, item({ siteId: 'b', title: 'B' })], {
      origin: 'https://www.58q8.com',
      exportedAt: 1766707200000,
    })
    expect(md).not.toContain('](https://evil.example)')
    expect(md).toContain('Evil\\|\\]')
  })

  it('官网 URL 含括号时链接目标百分号编码，不被 ](url) 截断', () => {
    const md = buildCompareShortlistMarkdown(
      [item({ url: 'https://zh.wikipedia.org/wiki/X_(disambiguation)' }), item({ siteId: 'b', title: 'B' })],
      { origin: 'https://www.58q8.com', exportedAt: 1766707200000 },
    )
    expect(md).toContain('](https://zh.wikipedia.org/wiki/X_%28disambiguation%29)')
    expect(md).not.toContain('](https://zh.wikipedia.org/wiki/X_(disambiguation))')
  })

  it('非 http(s) 官网不做成链接；站数不在 2–4 拒绝生成', () => {
    const md = buildCompareShortlistMarkdown(
      [item({ url: 'javascript:alert(1)' }), item({ siteId: 'b', title: 'B' })],
      { origin: 'https://www.58q8.com', exportedAt: 1766707200000 },
    )
    expect(md).not.toContain('](javascript:')
    expect(() =>
      buildCompareShortlistMarkdown([item()], { origin: 'https://www.58q8.com' }),
    ).toThrow(/2–4/)
  })
})
