import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * sitemap 插件分页完整性守卫（2026-12-27 fixall）。
 *
 * 旧口径：loadPublishedPlugins 任一页取数失败/畸形静默 break 返回前缀，
 * total 缺失时用 fetched 冒充 total 首个满页即结束——残缺清单进
 * 'use cache' 并覆盖 last-good，插件/作者条目成片消失。
 * 新口径与 loadActiveSites 同纪律：已取到部分后中途失败抛错保旧快照，
 * total 未知翻到真实短页；第一页失败维持附属族空容错。
 */
const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(resolve(here, '../src/lib/seo/sitemap-server.ts'), 'utf8')
const fn = src.slice(src.indexOf('async function loadPublishedPlugins'), src.indexOf('const SITE_BATCH'))

describe('sitemap 插件分页不得把中途失败当列表结束', () => {
  it('已取到部分后取数失败/畸形抛错，不返回前缀', () => {
    expect(fn).toContain('if (!body || !Array.isArray(body.items))')
    expect(fn).toContain('if (fetched > 0)')
    expect(fn).toContain("throw new Error('sitemap: 插件分页中途取数失败，不提交残缺快照')")
  })

  it('total 缺失不冒充 fetched，短页与 total 矛盾抛错', () => {
    expect(fn).not.toContain(': fetched')
    expect(fn).toContain('let knownTotal: number | null = null')
    expect(fn).toContain('knownTotal !== null && fetched < knownTotal')
    expect(fn).toContain("throw new Error('sitemap: 插件分页短页与 total 矛盾，不提交残缺快照')")
  })

  it('第一页失败仍空容错（fetched=0 时 break 不抛）', () => {
    const guard = fn.slice(fn.indexOf('if (!body'), fn.indexOf('const items'))
    expect(guard).toContain('break')
    expect(guard.indexOf('fetched > 0')).toBeLessThan(guard.indexOf('break'))
  })
})
