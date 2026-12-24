/**
 * 部署 #340 回读收尾守卫（2026-12-24）：
 * ① /en html lang：根布局恒 zh-CN，靠水合前预绘脚本按 pathname 改 en；
 *    此前脚本写在 /en 页内联、未登记 CSP 哈希白名单，enforce 档下被
 *    script-src 拦截，DOM lang 实际仍 zh-CN。守卫：脚本须为 lib 常量、
 *    根布局 beforeInteractive 注入、哈希在 PREPAINT_SCRIPT_HASHES 内，
 *    且 /en 页不得再有未登记哈希的内联 lang 脚本。
 * ② changelog 状态改实：部署 #340（head 7ded3c97）已上线项不得再标
 *    「进行中/已合并未部署」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HTML_LANG_PREPAINT_SCRIPT } from '../src/lib/html-lang-prepaint'
import { PREPAINT_SCRIPT_HASHES } from '../src/lib/csp-script-hashes'
import { CHANGELOG_DAYS } from '../src/app/changelog/changelog-data'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '..', 'src')
const read = (p: string) => fs.readFileSync(path.join(SRC, p), 'utf8')

describe('/en html lang 预绘脚本', () => {
  it('脚本按 pathname 判定英文路由并改 documentElement.lang', () => {
    expect(HTML_LANG_PREPAINT_SCRIPT).toContain("'/en'")
    expect(HTML_LANG_PREPAINT_SCRIPT).toContain("document.documentElement.lang='en'")
  })
  it('脚本哈希已登记 CSP 白名单（enforce 档不被拦）', () => {
    const hash = 'sha256-' + createHash('sha256').update(HTML_LANG_PREPAINT_SCRIPT).digest('base64')
    expect(PREPAINT_SCRIPT_HASHES).toContain(hash)
  })
  it('根布局 beforeInteractive 注入，/en 页无未登记内联脚本', () => {
    const layout = read('app/layout.tsx')
    expect(layout).toContain('HTML_LANG_PREPAINT_SCRIPT')
    expect(layout).toContain('id="html-lang-prepaint"')
    const en = read('app/en/page.tsx')
    expect(en).not.toContain("document.documentElement.lang='en'")
    expect(en).toContain('lang="en"')
  })
})

describe('changelog 状态改实（部署 #340 head 7ded3c97 已上线）', () => {
  const all = CHANGELOG_DAYS.flatMap((d) => d.entries)
  it('本批已上线项全部标已上线且证据含 Deploy #340', () => {
    const deployed = all.filter((e) =>
      /hreflang 去重|全站逐页测试修复|图标二阶段|主 sitemap 冷生成|详情页场景错标|站点接口分页参数|主 sitemap 补真实 lastmod|主 sitemap lastmod 补真实来源/.test(e.title),
    )
    expect(deployed.length).toBeGreaterThanOrEqual(8)
    for (const e of deployed) {
      expect(e.status, e.title).toBe('已上线')
      expect(e.evidence ?? '', e.title).toContain('Deploy #340')
    }
  })
  it('部署回读收尾已上线；12-24 补录 30 条未上线项如实标注', () => {
    // 2026-12-24 补录：收尾条目随 PR #1460 合入并已上线改实；
    // 同日补录 30 条（已合并未部署 8 + 进行中 22）不得写成已上线。
    const closing = all.find((e) => e.title.includes('部署回读收尾'))
    expect(closing?.status).toBe('已上线')
    expect(closing?.evidence ?? '').toContain('PR #1460')
    const pending = all.filter((e) => e.status !== '已上线')
    expect(pending).toHaveLength(30)
    expect(pending.filter((e) => e.status === '已合并未部署')).toHaveLength(8)
    expect(pending.filter((e) => e.status === '进行中')).toHaveLength(22)
  })
})
