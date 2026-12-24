/**
 * 悬停/SEO 文案消费守卫（2026-12-24 方案A + description 扩写 rebase 融合；
 * 2026-12-25 线253 B期三档改写）：seoDescription ≥120 原样用、60–119
 * 作种子追加 hostname+分类/标签槽、<60 与 description 取长者进全槽
 * 扩写；缺失/空白以 description 为种子（真实字段槽位，宁短勿假）。
 * 本文件 seo 样本 61 字属 60–119 档，旧逐字相等断言按新行为改写
 * （不整删，R7/R13；改写前红输出已留档）。
 */
import { describe, expect, it } from 'vitest'
import { siteMetaDescription } from '../src/lib/seo/site-description'

const seo = '百度官网导航页介绍，提供百度搜索的入口与核心功能说明：中文网页搜索、资讯聚合、百科问答、学术检索与网盘存储等常用服务一览。'

describe('siteMetaDescription seoDescription 优先', () => {
  it('seo 60–119 档：编辑文案居首，只追加分类/标签槽不改写', () => {
    // 61 字样本：旧断言逐字等于 seo 原文；三档落地后追加真实字段槽
    // （无 url 故无 hostname 槽；标签「搜索」与分类名同名去重），
    // 不用短 description、不拼子站/导航句。
    expect(seo.length).toBe(61)
    expect(
      siteMetaDescription(
        { title: '百度', description: '搜索引擎', seoDescription: seo, tags: ['搜索'] },
        '搜索',
      ),
    ).toBe(`${seo}收录于搜索分类。`)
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
    // 60–119 档 broken 三档完整：前缀居首、seo 原文、分类槽在后。
    ).toBe(`${broken}${seo}收录于搜索分类。`)
  })
})
