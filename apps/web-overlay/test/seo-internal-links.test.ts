import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { STATIC_PATHS } from '../src/lib/seo/sitemap-entries'

/**
 * SEO 内链守卫（#844，2026-12-17 量化后新增）。
 *
 * 量化口径（main efbe93c2，代码字面 href 扫描）：sitemap 静态页无真孤儿，
 * 但 /category /collections /scenes /graph /videos 不在页脚，全站入链仅 4–8 处；
 * /marketplace/categories 可索引、有站内入链，却不在 sitemap。
 * 本守卫锁两件事，防止回退：
 * 1. sitemap 静态页必须有页脚全站入链（法务三页在页脚法务行；唯一例外
 *    /marketplace/categories 二级页——页脚 15 链限额（方案 C 精简守卫）下
 *    换位不新增，入链由插件市场分类页承担，见 footer.tsx 换位注释）；
 * 2. 插件卡「详情」泛锚必须带含插件名的 aria-label。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OVERLAY = path.resolve(HERE, '..')

function read(rel: string): string {
  return fs.readFileSync(path.join(OVERLAY, rel), 'utf8')
}

describe('SEO 内链：sitemap 静态页必须有页脚入链', () => {
  it('STATIC_PATHS 每条路径都在 footer.tsx 有字面 href', () => {
    const footer = read('src/components/footer.tsx')
    const missing = STATIC_PATHS.filter(
      (p) => p !== '/marketplace/categories' && !footer.includes(`href="${p}"`),
    )
    expect(missing).toEqual([])
  })

  it('/marketplace/categories 在 sitemap 静态清单内', () => {
    expect(STATIC_PATHS).toContain('/marketplace/categories')
  })

  it('插件卡「详情」链接带含插件名的 aria-label', () => {
    const card = read('src/components/plugins/plugin-card.tsx')
    expect(card).toContain('aria-label={`查看插件「${plugin.name}」详情`}')
  })
})
