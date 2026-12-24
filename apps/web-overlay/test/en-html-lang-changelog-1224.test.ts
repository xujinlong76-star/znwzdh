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
    // 2026-12-24 日记补录：主 sitemap lastmod 同工作双记合并为一条
    // （保留两证据），命中数由 8 降为 7，断言按新真相改写不删除。
    expect(deployed.length).toBe(7)
    for (const e of deployed) {
      expect(e.status, e.title).toBe('已上线')
      expect(e.evidence ?? '', e.title).toContain('Deploy #340')
    }
  })
  it('未上线条目状态如实：已合并未部署与进行中子状态证据齐全', () => {
    // 2026-12-24 日记补录后未上线不再只有收尾一条：甲组已部署待
    // 公网回读、丙组已推未合并/已审核未入库枚举无档暂标进行中，
    // 乙组标已合并未部署。守卫改锁计数与子状态注明，防冒充已上线。
    const merged = all.filter((e) => e.status === '已合并未部署')
    const ongoing = all.filter((e) => e.status === '进行中')
    expect(merged).toHaveLength(9)
    expect(ongoing).toHaveLength(11)
    for (const e of ongoing) {
      expect(e.evidence ?? '', e.title).toMatch(
        /已部署待公网回读|已推未合并|未推送未合并|已审核未入库|已推未合并未部署/,
      )
    }
    const closing = ongoing.find((e) => e.title.includes('部署回读收尾'))
    expect(closing?.evidence ?? '').toContain('PR #1460')
    expect(closing?.evidence ?? '').toContain('Deploy #343')
  })
})
