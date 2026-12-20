import { describe, expect, it } from 'vitest'
import {
  categoryAliasRedirect,
  categoryHref,
  categoryUrlKey,
  isCategoryUuidRef,
  isHiddenCategory,
} from '../src/lib/seo/category-url'

/**
 * 类目 URL 的口径（2026-10-22，类目树升级 P1-5）。
 *
 * 这个模块是「站内所有类目链接的唯一出口」：链接产出点、sitemap、首页目录带
 * 都从这里取，所以它的兜底行为直接决定站内会不会出现半死链。
 */

describe('categoryUrlKey', () => {
  it('slug 优先，前后空白归一', () => {
    expect(categoryUrlKey({ id: 'x', slug: ' ai-tools ' })).toBe('ai-tools')
  })

  it('历史行没有 slug 时退回 id（宁可短链一段，不制造 404）', () => {
    expect(categoryUrlKey({ id: 'cat-ai' })).toBe('cat-ai')
    expect(categoryUrlKey({ id: 'cat-ai', slug: null })).toBe('cat-ai')
    expect(categoryUrlKey({ id: 'cat-ai', slug: '   ' })).toBe('cat-ai')
  })
})

describe('categoryHref', () => {
  it('第 1 页是裸路径：?page=1 与裸 URL 是同一个页面，不能两个形态都发出去', () => {
    expect(categoryHref({ id: 'x', slug: 'ai-tools' })).toBe('/category/ai-tools')
    expect(categoryHref('ai-tools', 1)).toBe('/category/ai-tools')
  })

  it('第 2 页起是路径段 /p/{n}：带 query 会让这条 ISR 路由按需生成时 500', () => {
    expect(categoryHref({ id: 'x', slug: 'ai-tools' }, 3)).toBe('/category/ai-tools/p/3')
    expect(categoryHref('ai-tools', 2)).toBe('/category/ai-tools/p/2')
  })

  it('中文 slug 要百分号编码（slugify 允许保留中文）', () => {
    expect(categoryHref({ id: 'x', slug: 'ai-编程' })).toBe('/category/ai-%E7%BC%96%E7%A8%8B')
  })

  it('传字符串时不再取 slug：调用方已经解析过就不能被覆盖', () => {
    expect(categoryHref({ id: 'x', slug: 'real' }, 1)).toBe('/category/real')
    expect(categoryHref('0f1f2c3d-0000-4000-8000-000000000000')).toBe(
      '/category/0f1f2c3d-0000-4000-8000-000000000000',
    )
  })
})

describe('isCategoryUuidRef', () => {
  it('认标准 uuid（大小写都可以）', () => {
    expect(isCategoryUuidRef('0f1f2c3d-0000-4000-8000-000000000000')).toBe(true)
    expect(isCategoryUuidRef('0F1F2C3D-ABCD-4000-8000-000000000000')).toBe(true)
  })

  it('slug 与种子 id 不是 uuid 形态', () => {
    expect(isCategoryUuidRef('ai-tools')).toBe(false)
    expect(isCategoryUuidRef('cat-ai')).toBe(false)
    expect(isCategoryUuidRef('')).toBe(false)
    // 段数/长度不对的伪 uuid 不能被当成老链接（否则会 301 到不存在的 slug）
    expect(isCategoryUuidRef('0f1f2c3d-0000-4000-8000-00000000000')).toBe(false)
  })
})

describe('categoryAliasRedirect', () => {
  // 2026-12-12 58q8 深测：/category/reg-ai-tools（id 形）与
  // /category/ai-tools（slug 形）双双 200，canonical 指向 slug 形，
  // id 形却不跳转——同一内容两个可索引 URL。uuid 形此前已跳，
  // id 形（reg-* 种子 id，首页内链还在用）漏了。
  it('id 形入参跳 slug 形规范 URL', () => {
    expect(
      categoryAliasRedirect('reg-ai-tools', { id: 'reg-ai-tools', slug: 'ai-tools' }),
    ).toBe('/category/ai-tools')
  })

  it('uuid 形入参同样跳 slug 形（深分页保留页码）', () => {
    expect(
      categoryAliasRedirect(
        '0f1f2c3d-0000-4000-8000-000000000000',
        { id: '0f1f2c3d-0000-4000-8000-000000000000', slug: 'ai-tools' },
        3,
      ),
    ).toBe('/category/ai-tools/p/3')
  })

  it('已是规范 slug 时不跳（避免自环）', () => {
    expect(
      categoryAliasRedirect('ai-tools', { id: 'reg-ai-tools', slug: 'ai-tools' }),
    ).toBeNull()
  })

  it('无 slug 的历史行 id 即规范形，不跳', () => {
    expect(categoryAliasRedirect('cat-ai', { id: 'cat-ai' })).toBeNull()
  })

  it('分类未解析出来（中枢降级）时不跳，宁可降级渲染不误跳', () => {
    expect(categoryAliasRedirect('reg-ai-tools', null)).toBeNull()
    expect(categoryAliasRedirect('reg-ai-tools', undefined)).toBeNull()
  })
})

describe('isHiddenCategory', () => {
  it('「未分类」按固定 id 或 slug 命中，不依赖标题', () => {
    expect(isHiddenCategory({ id: 'cat-uncategorized', slug: 'uncategorized' })).toBe(true)
    expect(isHiddenCategory({ id: 'cat-uncategorized' })).toBe(true)
    expect(isHiddenCategory({ id: 'x', slug: 'uncategorized' })).toBe(true)
  })

  it('真实类目不受影响', () => {
    expect(isHiddenCategory({ id: 'x', slug: 'ai-tools' })).toBe(false)
  })
})

describe('A2 历史 slug 别名归一（2026-12-12 全站实测：9 个一级分类旧 slug 404）', () => {
  it('categoryUrlKey 把历史 slug 归一到现行 slug，生成的链接不再指向 404', () => {
    expect(categoryUrlKey({ id: 'reg-design-creative', slug: 'design-creative' })).toBe('design-and-creative')
    expect(categoryUrlKey({ id: 'x', slug: 'finance-investing' })).toBe('finance-and-investing')
    expect(categoryHref({ id: 'x', slug: 'jobs-and-careers' })).toBe('/category/jobs-and-career')
  })

  it('现行 slug 与未知 slug 原样保留（别名表不误伤）', () => {
    expect(categoryUrlKey({ id: 'x', slug: 'ai-tools' })).toBe('ai-tools')
    expect(categoryUrlKey({ id: 'x', slug: 'some-new-slug' })).toBe('some-new-slug')
  })
})

describe('reg- 注册表 id 内链归一（2026-12-20 豆包深扫 P0）', () => {
  // 整包 navigation.json 分类只有 id=reg-{slug}、没有 slug 字段，
  // 此前 categoryUrlKey 退回 id，首页 64 条分类内链全走
  // /category/reg-* 非规范形态，靠分类页 308 跳转兜底。
  it('无 slug 的 reg- id 剥前缀得规范 slug', () => {
    expect(categoryUrlKey({ id: 'reg-ai-tools' })).toBe('ai-tools')
    expect(categoryHref({ id: 'reg-banking' })).toBe('/category/banking')
  })

  it('字符串入参传 reg- id 形也归一，不靠 308 兜底', () => {
    expect(categoryHref('reg-ai-tools')).toBe('/category/ai-tools')
    expect(categoryHref('reg-ai-tools', 2)).toBe('/category/ai-tools/p/2')
  })

  it('reg- 前缀与历史 slug 别名叠加归一到现行 slug', () => {
    expect(categoryUrlKey({ id: 'reg-design-creative' })).toBe('design-and-creative')
    expect(categoryHref('reg-duanju')).toBe('/category/short-drama')
  })

  it('非 reg- 的历史 id 不受影响，reg- 入参仍跳规范形', () => {
    expect(categoryUrlKey({ id: 'cat-ai' })).toBe('cat-ai')
    expect(categoryAliasRedirect('reg-ai-tools', { id: 'reg-ai-tools' })).toBe('/category/ai-tools')
    expect(categoryAliasRedirect('ai-tools', { id: 'reg-ai-tools' })).toBeNull()
  })
})
