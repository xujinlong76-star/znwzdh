/**
 * 悬停/SEO 文案消费守卫（2026-12-24 方案A + description 扩写 rebase 融合）：
 * seoDescription 非空为最高优先级、原样用不进槽位扩写；缺失/空白才以
 * description 为种子走扩写兜底（门槛 120，真实字段槽位，宁短勿假）。
 * 旧行为（忽略 seoDescription / 20–119 字种子原样输出）下必红。
 */
import { describe, expect, it } from 'vitest'
import { siteMetaDescription } from '../src/lib/seo/site-description'

const seo = '百度官网导航页介绍，提供百度搜索的入口与核心功能说明：中文网页搜索、资讯聚合、百科问答、学术检索与网盘存储等常用服务一览。'

describe('siteMetaDescription seoDescription 优先', () => {
  it('有 seoDescription 时用它，不用短 description，不拼扩写槽位', () => {
    expect(
      siteMetaDescription(
        { title: '百度', description: '搜索引擎', seoDescription: seo, tags: ['搜索'] },
        '搜索',
      ),
    ).toBe(seo)
  })

  it('seoDescription 缺失或空白时以 description 为种子扩写兜底', () => {
    const raw = 'Google Fonts 提供开源字体，可按语言与字重筛选，支持在线预览并直接下载字体文件使用。'
    // 扩写口径（rebase 融合后）：48 字种子 <120，原句保留开头并拼真实
    // 字段槽位；无分类/标签/子站时只剩全站共用导航句，不再原样输出。
    const expanded = `${raw}本页提供官网入口、简介与同类站点导航。`
    expect(
      siteMetaDescription({ title: 'GF', description: raw, seoDescription: null, tags: [] }, null),
    ).toBe(expanded)
    expect(
      siteMetaDescription({ title: 'GF', description: raw, seoDescription: '  ', tags: [] }, null),
    ).toBe(expanded)
  })

  it('seoDescription 与 broken 明示共存：失效前缀居首完整保留', () => {
    const broken = '该站点当前无法访问，以下为收录时的简介。'
    expect(
      siteMetaDescription(
        { title: '百度', description: '搜索引擎', seoDescription: seo, tags: ['搜索'] },
        '搜索',
        null,
        { brokenSummary: broken },
      ),
    ).toBe(`${broken}${seo}`)
  })
})
