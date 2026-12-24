/**
 * 悬停/SEO 文案消费守卫（2026-12-24 方案A）：详情 meta 优先 seoDescription，
 * 缺失/空白退回 description 旧口径；旧行为（忽略 seoDescription）下必红。
 */
import { describe, expect, it } from 'vitest'
import { siteMetaDescription } from '../src/lib/seo/site-description'

const seo = '百度官网导航页介绍，提供百度搜索的入口与核心功能说明：中文网页搜索、资讯聚合、百科问答、学术检索与网盘存储等常用服务一览。'

describe('siteMetaDescription seoDescription 优先', () => {
  it('有 seoDescription 时用它，不用短 description', () => {
    expect(
      siteMetaDescription(
        { title: '百度', description: '搜索引擎', seoDescription: seo, tags: ['搜索'] },
        '搜索',
      ),
    ).toBe(seo)
  })

  it('seoDescription 缺失或空白时退回 description 旧口径', () => {
    const raw = 'Google Fonts 提供开源字体，可按语言与字重筛选，支持在线预览并直接下载字体文件使用。'
    expect(
      siteMetaDescription({ title: 'GF', description: raw, seoDescription: null, tags: [] }, null),
    ).toBe(raw)
    expect(
      siteMetaDescription({ title: 'GF', description: raw, seoDescription: '  ', tags: [] }, null),
    ).toBe(raw)
  })
})
