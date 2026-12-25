import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 首页卡片图 alt（SEO 审计 2026-12-24 第 7 项）：公网首页 40 张 img 中
 * 32 张 alt=""，全是品牌图标缩略图（/brand-icons/*.svg），图片搜索与
 * 无障碍双损；分类页/详情页 alt 齐全，唯独首页卡片缩略图为空。
 *
 * 修法：alt 用真实站点名（与 SiteFavicon 同口径「{站名} 图标」），不堆词。
 * 外层仍 aria-hidden，读屏不重复播报（标题已是链接文本），alt 只服务
 * 图片搜索与非读屏场景。侧栏分类 URL 图标同理用分类名。
 */

const SRC = join(import.meta.dirname, '..', 'src')
const card =
  readFileSync(join(SRC, 'components', 'navigation-card.tsx'), 'utf8') +
  '\n' +
  readFileSync(join(SRC, 'components', 'navigation-card-thumbnail.tsx'), 'utf8')
const variants = readFileSync(
  join(SRC, 'components', 'navigation-card-variants.tsx'),
  'utf8',
)
const sidebar = readFileSync(join(SRC, 'components', 'sidebar.tsx'), 'utf8')

describe('首页卡片缩略图 alt', () => {
  it('navigation-card 缩略图 alt 用站点名，不为空', () => {
    expect(card).not.toContain('src={thumbnail.src}\n          alt=""')
    expect(card).toContain("alt={title ? `${title} 图标` : '站点图标'}")
  })

  it('icon-wall 变体缩略图 alt 用站点名，不为空', () => {
    expect(variants).not.toContain('src={thumbnail.src}\n          alt=""')
    expect(variants).toContain(
      "alt={item.title ? `${item.title} 图标` : '站点图标'}",
    )
  })

  it('侧栏分类 URL 图标 alt 用分类名，不为空', () => {
    expect(sidebar).not.toContain('src={iconName}\n          alt=""')
    expect(sidebar).toContain("alt={title ? `${title} 图标` : ''}")
    expect(sidebar).toContain('renderIcon(category.icon, category.title)')
  })
})
