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
    // 2026-12-24 摘缺（158 线按 151 对账）：主 sitemap lastmod 同工作
    // 双记合并为一条（保留两证据），命中数由 8 降为 7，断言按新真相
    // 改写不删除（101 子状态/双记口径保留）。
    expect(deployed.length).toBe(7)
    for (const e of deployed) {
      expect(e.status, e.title).toBe('已上线')
      expect(e.evidence ?? '', e.title).toContain('Deploy #340')
    }
  })
  it('部署回读收尾已部署待公网回读；摘缺后未上线 44 条如实标注', () => {
    // 2026-12-24 摘缺（158 线按 151 对账裁定）：#1538 补录 30 条未上线
    // （已合并未部署 8 + 进行中 22）基础上，摘入 101 独有甲组 5 条
    // （已部署待公网回读暂标进行中）+ 乙组缺口 7 条（已合并未部署）
    // + 更新日志守卫分支 1 条（进行中）；收尾条无公网回读证据，按
    // 101 口径退回「进行中 + 已部署待公网回读」不冒充已上线，证据
    // 补全 Deploy #343 · aa2e2587。计数按新真相改写不删除：
    // 未上线 30 → 44（已合并未部署 8 → 15，进行中 22 → 29，
    // 含收尾由已上线退回进行中 1 条）。
    const closing = all.find((e) => e.title.includes('部署回读收尾'))
    expect(closing?.status).toBe('进行中')
    expect(closing?.evidence ?? '').toContain('PR #1460')
    expect(closing?.evidence ?? '').toContain('Deploy #343')
    expect(closing?.evidence ?? '').toContain('aa2e2587')
    expect(closing?.evidence ?? '').toContain('已部署待公网回读')
    const pending = all.filter((e) => e.status !== '已上线')
    expect(pending).toHaveLength(44)
    expect(pending.filter((e) => e.status === '已合并未部署')).toHaveLength(15)
    expect(pending.filter((e) => e.status === '进行中')).toHaveLength(29)
  })
  it('摘缺 13 条齐全且进行中子状态注明（101 正则保留）', () => {
    // 151 清单：甲 5（#1417/#1419/SEO 投影批/指纹 CI 批/#1455+#1461）
    // + 乙缺口 7（#1476/#1479+#1483/治慢批/#1503/#1535/#1536/#1500）
    // + 守卫 1（fix/changelog-guard-1224@e1506bcd，未合并已复核）。
    // 101 子状态正则保留，锁摘入的进行中条（甲组 5 + 收尾 + 守卫
    // 共 7 条）：evidence 必须注明子状态，防冒充已上线。#1538 原
    // 进行中条 evidence 为分支/路径引用、无此注明，不全量套用。
    const gapfillKeys = [
      'PR #1417', 'PR #1419', 'PR #1431', 'PR #1434', 'PR #1455',
      'PR #1476', 'PR #1479', 'PR #1485', 'PR #1503', 'PR #1535',
      'PR #1536', 'PR #1500', 'fix/changelog-guard-1224@e1506bcd',
    ]
    for (const key of gapfillKeys) {
      expect(
        all.some((e) => (e.evidence ?? '').includes(key)),
        key,
      ).toBe(true)
    }
    const substatus = all.filter(
      (e) =>
        e.status === '进行中' &&
        (/已部署待公网回读/.test(e.evidence ?? '') ||
          e.title.includes('更新日志富排版守卫')),
    )
    expect(substatus).toHaveLength(7)
    for (const e of substatus) {
      expect(e.evidence ?? '', e.title).toMatch(
        /已部署待公网回读|已推未合并|未推送未合并|已审核未入库|已推未合并未部署/,
      )
    }
  })
})
