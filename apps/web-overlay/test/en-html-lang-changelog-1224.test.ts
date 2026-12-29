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
  it('部署回读收尾已上线；12-24 补录未上线项如实标注', () => {
    // 2026-12-24 补录：收尾条目随 PR #1460 合入并已上线改实；
    // 同日补录 30 条（已合并未部署 8 + 进行中 22）不得写成已上线；
    // 诚实化修正再补 bumpVisit 进行中 1 条，计数改 31/8/23（R7 改写注释）。
    const closing = all.find((e) => e.title.includes('部署回读收尾'))
    expect(closing?.status).toBe('已上线')
    expect(closing?.evidence ?? '').toContain('PR #1460')
    const pending = all.filter((e) => e.status !== '已上线')
    // 2026-12-26 changelog 自动同步核补：补录 12-25/12-26 共 22 条
    // （已合并未部署 +7：#1663/#1664/#1665/#1666/#1693/#1656/#1662 等，
    // 生产仍旧版未部署；进行中 +12），计数改 50/15/35（R7 改写不删）。
    // 2026-12-26 同日自动同步第二批：#1702-#1708 七条 + #1694 补录
    // 已合并未部署 +8，#1696 由进行中改实已合并未部署（进行中 -1），
    // 生产仍旧版未部署，计数改 58/24/34（R7 改写不删）。
    // 2026-12-27 整批部署上线（run 51972384524 · fc9b51f4ee，公网回读
    // health sha fc9b51f4）：24 条已合并未部署全部改实已上线，Product Hunt
    // 条目由进行中改实已上线，新增部署条目 1 条已上线，
    // 计数改 33/0/33（R7 改写不删）。
    // 2026-12-27 同日补录进行中 7 条（icon 86e7cb03 / search ddf4402a /
    // double-h1 18e0f594 / home-slug 0144edd0 / signin 3d7fe730 已验证
    // 未合并，videos 4bfc7bcb 未过复核待修，凌晨内存尖峰内部），
    // 均未合并未部署不得写已上线，计数改 40/0/40（R7 改写不删）。
    // 2026-12-27 同日再更新：videos 改 VERIFIED 9847e51e（原地改实，
    // 不新增），double-h1/home-slug/signin 证据改 VERIFIED 口径，
    // 新增 auth-alias 6e606f9a VERIFIED、#1691 代码 VERIFIED fb2d749c、
    // compare e36cbf01 NOT VERIFIED 修复中，共 +3 条进行中，
    // 均未合并未部署不得写已上线，计数改 43/0/43（R7 改写不删）。
    // 2026-12-27 21:57 第二批部署上线（run 52115931118 · main 1ef2bcec，
    // 公网回读 health sha 1ef2bcec、首页 981,336B 单 h1、/signin 308、
    // /sites 333,901B）：上午合并 14 项改实已上线（#1717/#1699/#1691/
    // #1720/#1718/#1700/#1735/#1736/#1738/#1740/#1741/#1751/#1754/#1737），
    // 其中 9 条原进行中条目原地改实、新增 5 条已上线，auth-alias 等
    // 未合并项仍进行中，计数改 34/0/34（R7 改写不删）。
    // 2026-12-29 feat/search-merge-1228（阶段 1+2，待审未合并未部署）：
    // 新增「进行中」1 条，计数改 35/0/35（R7 改写不删）。
    // 2026-12-30 feat/search-merge-p3-1228（PR #1834 阶段 3 预审准备，
    // 未改 base 未合并未部署）：新增「进行中」1 条，计数改 36/0/36（R7 改写不删）。
    expect(pending).toHaveLength(36)
    expect(pending.filter((e) => e.status === '已合并未部署')).toHaveLength(0)
    expect(pending.filter((e) => e.status === '进行中')).toHaveLength(36)
    // 2026-12-28 合流 main：A5 PR #1711 已合并 main 486dbf6e、未部署，条目改实已合并未部署，计数改 35/1/34（R7 改写不删）。
    // 2026-12-28 正式部署上线（run 52241640295 · main 013d99f7，公网
    // 回读 health sha 013d99f7）：A5 改实已上线，新增 embedding 熔断
    // #1784 与语法修复 #1785 两条已上线，计数改 34/0/34（R7 改写不删）。
  })
  it('2026-12-28 部署批 A5/embedding 熔断/语法修复均标已上线且证据含部署 run', () => {
    const a5 = all.find((e) => e.title.includes('今日简报岛 A5'))
    expect(a5?.status).toBe('已上线')
    expect(a5?.evidence ?? '').toContain('52241640295')
    expect(a5?.evidence ?? '').toContain('013d99f7')
    const day1228 = CHANGELOG_DAYS.find((d) => d.date === '2026-12-28')
    expect(day1228).toBeTruthy()
    for (const pr of ['#1784', '#1785']) {
      const hit = day1228?.entries.find((e) => (e.evidence ?? '').includes(`PR ${pr}`))
      expect(hit, pr).toBeTruthy()
      expect(hit?.status, pr).toBe('已上线')
      expect(hit?.evidence ?? '', pr).toContain('52241640295')
    }
  })
})

describe('changelog 诚实化守卫（2026-12-24 F1-F6）', () => {
  const all = CHANGELOG_DAYS.flatMap((d) => d.entries)
  it('欠录已合并项六条存在且随整批部署标已上线', () => {
    for (const pr of ['#1516', '#1517', '#1518', '#1520', '#1522', '#1477']) {
      const hit = all.filter((e) => (e.evidence ?? '').includes(`PR ${pr}`))
      expect(hit.length, pr).toBeGreaterThanOrEqual(1)
      // 2026-12-27 整批部署上线后改实已上线（R7 改写不删）。
      expect(hit[0].status, pr).toBe('已上线')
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
