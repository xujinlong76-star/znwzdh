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
      /hreflang 去重|全站逐页测试修复|图标二阶段|主 sitemap 冷生成|详情页场景错标|站点接口分页参数|主 sitemap 补真实 lastmod/.test(e.title),
    )
    // 2026-12-24 诚实化去重：删「主 sitemap lastmod 补真实来源」重复条目
    // （与「主 sitemap 补真实 lastmod」同一工作两记），正则去该分支、
    // 计数下限 >=8 改 >=7，断言按新行为改写不删除（R7）。
    expect(deployed.length).toBeGreaterThanOrEqual(7)
    for (const e of deployed) {
      expect(e.status, e.title).toBe('已上线')
      expect(e.evidence ?? '', e.title).toContain('Deploy #340')
    }
  })
  it('部署回读收尾已上线；摘缺后未上线 44 条如实标注', () => {
    // 2026-12-26 摘缺重做（线5273，自现 main 重摘）：现 main 未上线
    // 31 条（已合并未部署 8 + 进行中 23，含 bumpVisit）基础上摘入
    // 13 条（甲组 5 已部署待公网回读暂标进行中 + 乙组 7 已合并未部署
    // + 更新日志守卫分支 1 进行中），计数按实数改写不删除：
    // 未上线 31 → 44（已合并未部署 8 → 15，进行中 23 → 29）。
    // 收尾条与主 sitemap 双记与现 main 版对齐：收尾保持已上线
    // （诚实化批定版，不退回），双记 main 已去重为 1 条、本批只
    // 补全标题与双证据；changelog.json 不改（6910 条，禁 regen，
    // 止血合并后统一重生成）。
    const closing = all.find((e) => e.title.includes('部署回读收尾'))
    expect(closing?.status).toBe('已上线')
    expect(closing?.evidence ?? '').toContain('PR #1460')
    const pending = all.filter((e) => e.status !== '已上线')
    expect(pending).toHaveLength(44)
    expect(pending.filter((e) => e.status === '已合并未部署')).toHaveLength(15)
    expect(pending.filter((e) => e.status === '进行中')).toHaveLength(29)
  })
  it('摘缺 13 条齐全且进行中子状态注明', () => {
    const gapfillKeys = [
      'PR #1417', 'PR #1419', 'PR #1431', 'PR #1434', 'PR #1455',
      'PR #1476', 'PR #1479', 'PR #1485', 'PR #1503', 'PR #1535',
      'PR #1536', 'PR #1500', 'fix/changelog-guard-nojson-1226@44cdd808',
    ]
    for (const key of gapfillKeys) {
      expect(
        all.some((e) => (e.evidence ?? '').includes(key)),
        key,
      ).toBe(true)
    }
    // 甲组 5（已部署待公网回读）+ 守卫 1（已推未合并）共 6 条：
    // evidence 必须注明子状态，防冒充已上线。
    const substatus = all.filter(
      (e) =>
        e.status === '进行中' &&
        (/已部署待公网回读/.test(e.evidence ?? '') ||
          e.title.includes('更新日志富排版守卫')),
    )
    expect(substatus).toHaveLength(6)
    for (const e of substatus) {
      expect(e.evidence ?? '', e.title).toMatch(
        /已部署待公网回读|已推未合并/,
      )
    }
  })
})

describe('changelog 诚实化守卫（2026-12-24 F1-F6）', () => {
  const all = CHANGELOG_DAYS.flatMap((d) => d.entries)
  it('欠录已合并项六条存在且标已合并未部署', () => {
    for (const pr of ['#1516', '#1517', '#1518', '#1520', '#1522', '#1477']) {
      const hit = all.filter((e) => (e.evidence ?? '').includes(`PR ${pr}`))
      expect(hit.length, pr).toBeGreaterThanOrEqual(1)
      expect(hit[0].status, pr).toBe('已合并未部署')
    }
  })
  it('每条已上线证据含至少 7 位十六进制 SHA（含纯数字 SHA 形态）', () => {
    for (const e of all.filter((x) => x.status === '已上线')) {
      expect(e.evidence ?? '', e.title).toMatch(/[0-9a-f]{7,}/)
    }
  })
  it('主 sitemap lastmod 条目恰 1 条（去重）', () => {
    const hits = all.filter((e) => e.title.includes('主 sitemap') && e.title.includes('lastmod'))
    expect(hits).toHaveLength(1)
  })
  it('深研/内部条目标 scope 内部，用户功能条目无 scope', () => {
    const internalTitles = [
      '战略轮170', '文件行数棘轮', '战略轮169', '战略轮167', '战略轮166',
      '战略轮165', '战略轮164', '战略轮163', '战略轮162', '战略轮161',
      '清仓收敛核验', '迁移 manifest 守卫', '战略轮168', 'CI 门禁登记',
      '搜索页详情链测试断言', '云端 10 线程排满',
    ]
    for (const t of internalTitles) {
      const hit = all.find((e) => e.title.includes(t))
      expect(hit, t).toBeTruthy()
      expect(hit?.scope, t).toBe('内部')
    }
    const en = all.find((e) => e.title.includes('英文入口 /en 落地'))
    expect(en?.scope).toBeUndefined()
  })
  it('未上线条目证据非空', () => {
    for (const e of all.filter((x) => x.status !== '已上线')) {
      expect((e.evidence ?? '').length, e.title).toBeGreaterThan(0)
    }
  })
})
