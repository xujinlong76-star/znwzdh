import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Wave C 第 14 项守卫。
 *
 * ① 数据页 events_profile 清理文案不得写死天数：后端 prune 删的是全部事件
 *    （apps/api/src/routes/me.ts：DELETE FROM events WHERE identity = ?，
 *    无时间过滤），且保留期可设 30/90/180/365——写死「近 180 天」既与行为
 *    不符，也与 365 设置矛盾。改成「清除全部…」，与同页 search_history
 *    「清除全部…」同口径。
 * ② 搜索结果页站外链接必须走上报组件：裸 <a href={safeHref(site.url)}>
 *    不调 reportClick，点按进不了画像（C14 真机复现：点 2 次 click 仍为 0）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('C14 数据页清理文案：不写死天数', () => {
  it('events_profile 文案写「全部」，不含假天数', () => {
    const src = read('src/app/me/data/page.tsx')
    expect(src).toContain('清除全部点击/浏览遥测与画像标签，搜索恢复默认排序')
    expect(src).not.toContain('清除近 180 天')
    expect(src).not.toContain('近 180 天点击')
  })
})

describe('C14 搜索结果页点击上报', () => {
  it('站外链接走 SearchResultLink（带 reportClick）', () => {
    const link = read('src/components/search/search-result-link.tsx')
    expect(link).toContain('reportClick')
    expect(link).toContain('getIdentity()')
    const results = read('src/app/search/search-results.tsx')
    expect(results).toContain('SearchResultLink')
    expect(results).not.toMatch(/<a\s+href=\{safeHref\(site\.url\)\}/)
  })
})
