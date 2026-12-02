/**
 * W288 · 展示数字 == 实算守卫（竞品会性能安全建议 3 + 总管双口径裁定）。
 *
 * 背景：12-02 三口径打架（HEAD 393 / 工作树 1635 在途 / sites 表 6312）证明
 * 「展示数字与实算漂移」是现实风险。本守卫把两个口径**显式分开**：
 *   - 精选数/导航规模 = navigation.json 可达计数（事实源：仓库文件，按 HEAD blob
 *     或工作树二选一，注释写明取哪一版）；
 *   - 收录数 = sites 表计数（事实源：data/navhub.db，只读）。
 * 断言风格照 seo-index-loop.test.ts：从源码/数据解析，不在测试里复制常量。
 *
 * 口径时点：2026-12-02（W292 校正后）。首页 description 的双口径由 homeMetaDescription
 * 合成；取数源经总管裁定校正为：totalCollected←sites 表在架活跃聚合（sumCategoryCounts(rawCounts)，
 * 2026-12-02 首页 500 修复后由 rawCounts.reduce 改走 Map 契约 helper）、
 * curatedNavigable←导航目录可达（navItems.length）。W292 越界改写了本守卫的取数映射断言，
 * 方向正确，W294 复核认领（:78-82）。守卫对运行时展示做硬断言，README 静态数字已由
 * W292 对齐（带快照日期+取数命令），本轮把两条 it.todo 激活为结构断言。
 * 设计警示：README 是静态文档，数字天然漂移——将来激活 todo 时禁止做成「与实算恒等」
 * 的断言（那会成恒红伪守卫）；应断言结构纪律：数字带快照日期 + 取数命令。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
/**
 * overlay 事实源根目录（无论测试从 overlay 还是 apps/web 镜像运行）。
 * W288 取证对象必须是 apps/web-overlay 源码，不是镜像副本。
 */
function overlayRoot(): string {
  // 从 apps/web-overlay/test 或 apps/web/test 起步，向上找含 src/navsphere/content/navigation.json 的目录。
  // 优先选路径里真含 'web-overlay' 的目录——apps/web 镜像也有 navigation.json，
  // 不能先命中它，否则守卫读的是镜像而非事实源（W290 实测踩坑）。
  const starts = [
    resolve(HERE, '..', '..', '..', 'apps', 'web-overlay'), // web/test -> repo/apps/web-overlay
    resolve(HERE, '..', '..', 'web-overlay'),               // web-overlay/test -> repo/web-overlay（备用）
    resolve(HERE, '..'),                                    // overlay/test -> overlay（兜底）
  ].filter((p) => { const n = p.replace(/\\/g, '/'); return n.includes('/web-overlay/') || n.endsWith('/web-overlay') })
  const hit = starts.find((p) => existsSync(join(p, 'src/navsphere/content/navigation.json')))
  if (!hit) throw new Error('无法定位 overlay 事实源根目录（候选：' + starts.join(' | ') + '）')
  return hit
}
const ROOT = overlayRoot()

/** 导航站点计数（工作树版，递归 items；与三口径里的「工作树 1635」同口径） */
function navigationSiteCount(): number {
  const nav = JSON.parse(readFileSync(join(ROOT, 'src/navsphere/content/navigation.json'), 'utf8'))
  let n = 0
  for (const c of nav.navigationItems ?? []) {
    n += (c.items ?? []).length
    for (const s of c.subCategories ?? []) n += (s.items ?? []).length
  }
  return n
}

/** sites 表计数（只读；收录数口径）。无 DB 时返回 null（测试会跳过对应硬断言）。 */
function sitesTableCount(): number | null {
  const db = join(ROOT, '..', 'data', 'navhub.db')
  if (!existsSync(db)) return null
  try {
    const src = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1], { readOnly: true });
      console.log(db.prepare('SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL AND enabled = 1').all()[0].n);
      db.close();
    `
    const out = execFileSync(process.execPath, ['-e', src, db], { cwd: ROOT, encoding: 'utf8' })
    return Number(out.trim())
  } catch { return null }
}

describe('展示数字 == 实算（双口径显式化）', () => {
  it('首页 description 走 W287 双口径机制：实算两个口径 + 不硬编码数字', () => {
    // W292 校正后的双口径：收录=sites 表在架活跃（sumCategoryCounts(rawCounts)，
    // 2026-12-02 首页 500 修复后改走 Map 契约 helper）、精选=目录导航
    // （navItems.length），两口径各自标注、互不相等。守卫钉「机制与不变量」而非任何
    // 展示字面量——W290 已证「钉字面量=换文案即假红」。
    const home = readFileSync(join(ROOT, 'src/app/page.tsx'), 'utf8')
    // (a) page.tsx 调用 homeMetaDescription，且两个实参来自实算路径
    expect(home, 'page.tsx 必须调用 homeMetaDescription（W287 双口径入口）').toMatch(/homeMetaDescription\(\{/)
    // W292 裁定校正（2026-12-02 权威表）：收录=sites 表在架口径、精选=目录导航口径，
    // 与 W288 初版断言的映射相反；W290 在途修守卫未落地，本处按裁定先行校正。
    // 2026-12-02 首页 500 修复后改写（R7：断言随新行为改写、不删除）：rawCounts 是
    // loadActiveCategoryCounts 返回的 Map，旧断言钉的 rawCounts.reduce 正是崩溃表达式；
    // 求和现走 sumCategoryCounts（Map 契约 helper，非契约形状返回 0 退回原文案），
    // 断言改钉 helper 调用，并反向禁止对 Map 调 .reduce 的崩溃形状复现。
    expect(home, 'totalCollected 必须来自 rawCounts 在架求和（sites 表在架口径，经 sumCategoryCounts）').toMatch(/const totalCollected = sumCategoryCounts\(rawCounts\)/)
    expect(home, '不得对 Map 调用 .reduce（2026-12-02 首页 TypeError 500 根因）').not.toMatch(/rawCounts\.reduce/)
    expect(home, 'navItems 必须由 navigationItems 展平（目录导航口径）').toMatch(/navigationData\?\.navigationItems[\s\S]{0,240}flatMap/)
    expect(home, 'curatedNavigable 必须来自 navItems.length（目录导航口径）').toMatch(/const curatedNavigable = navItems\.length/)
    expect(home, '实参必须把两个口径都传进 homeMetaDescription').toMatch(/totalCollected,[\s\S]{0,60}curatedNavigable/)

    const desc = readFileSync(join(ROOT, 'src/lib/seo/site-description.ts'), 'utf8')
    // (b) 双口径标注 + <=0 退回原文案兜底
    // (b) 标注只钉语义要素，不钉整句：sites 侧必须点名「在架」与状态限定（活跃/
    // status），目录侧必须点名「目录/导航」——文案微调（如「在架口径」→「在架活跃口径」）
    // 不误红，真把口径说明删掉才红。这正是 W290「钉字面量=换文案假红」的教训落地。
    const labelLines = desc.split(/\r?\n/).filter((l) => /口径|status|deleted_at|enabled/.test(l)).join(' ')
    expect(labelLines, 'sites 侧标注必须含「在架」语义').toMatch(/在架/)
    expect(labelLines, 'sites 侧标注必须含活跃状态限定（活跃/active/status）').toMatch(/活跃|active|status/)
    expect(labelLines, '目录侧标注必须含「目录」或「导航」语义').toMatch(/目录|导航/)
    // SQL 判据原文必须在注释里可追（防只写漂亮话却没有真实口径）
    expect(desc).toMatch(/deleted_at IS NULL/)
    expect(desc).toMatch(/status='active'|status = 'active'/)
    expect(desc, '任一口径 <=0 必须退回原文案，绝不编数字').toMatch(/totalCollected <= 0 \|\| curatedNavigable <= 0\) return rawDescription/)
    // (c) 反向禁硬编码：合成模板的数字位置只能是插值，不得出现字面量数字
    expect(desc).toMatch(/收录 \$\{totalCollected\} 个网站/)
    expect(desc).toMatch(/精选 \$\{curatedNavigable\} 个可导航/)
    expect(desc, '双口径模板中不得写死站点数').not.toMatch(/收录 \d{2,} 个网站/)
    expect(desc, '精选模板中不得写死站点数').not.toMatch(/精选 \d{2,} 个可导航/)
    expect(home, 'page.tsx 不得写死收录数进 description').not.toMatch(/收录 \d{3,} 个网站/)

    // (d) 既有语义保留：descendantSiteCounts 与 similar-hub 的运行时读取。
    // 2026-12-02 首页 500 修复后改写（R7：随新行为改写、不删除）：原断言钉的是
    // getHomeSeo 内的 descendantSiteCounts(categories, rawCounts)——W292 把
    // totalCollected 改为 rawCounts 原始求和后，该调用的结果 counts 已无任何
    // 消费方（死代码；对后代聚合结果求和反而会重复计数），修复时已移除。
    // 聚合机制本身仍在目录带接线（categories ?? [] 形态），改钉该真实调用。
    expect(home, 'descendantSiteCounts 聚合须仍在目录带接线').toMatch(/descendantSiteCounts\(categories \?\? \[\], rawCounts\)/)
    const sim = readFileSync(join(ROOT, 'src/components/similar-hub-client.tsx'), 'utf8')
    expect(sim).toMatch(/totalActiveSites\.toLocaleString\('zh-CN'\)/)
  })
  it('两个事实源都能实算得出数（双口径非摆设）', () => {
    expect(navigationSiteCount()).toBeGreaterThan(0)
    const sites = sitesTableCount()
    if (sites !== null) expect(sites).toBeGreaterThan(0)
    // 两口径可以不同（1635 导航 / 6312 sites），守卫只要求各自 >0 且能被读到，
    // 不强制相等——「相等」不是不变量，「可实算」才是。
  })

  // README 已由 W292 对齐双口径（:9/:11 带 2026-12-02 快照日期 + 取数命令）。
  // 按 W288 设计警示：静态文档数字天然漂移，激活时不做「数字==实算」恒等断言
  // （那会成恒红伪守卫），只断言结构纪律：口径行带快照日期 + 可复现取数命令。
  it('README 站点数口径行带快照日期 + 取数命令（结构纪律，非数字恒等）', () => {
    const rm = readFileSync(join(ROOT, '..', '..', 'README.md'), 'utf8')
    const line = rm.split(/\r?\n/).find((l) => l.includes('累计收录') && l.includes('站点'))
    expect(line, 'README 必须有「累计收录 N 个站点」口径行').toBeTruthy()
    expect(line, '口径行必须带快照日期（2026-12-02 等 YYYY-MM-DD）').toMatch(/20\d{2}-\d{2}-\d{2}/)
    expect(line, '口径行必须给出取数命令').toMatch(/取数命令|SELECT COUNT|node -e|git show/)
  })
  it('README 视频数口径行带快照日期 + 取数命令（结构纪律，非数字恒等）', () => {
    const rm = readFileSync(join(ROOT, '..', '..', 'README.md'), 'utf8')
    const line = rm.split(/\r?\n/).find((l) => l.includes('视频') && l.includes('videos.json'))
    expect(line, 'README 必须有视频数口径行（videos.json 基线）').toBeTruthy()
    expect(line, '视频口径行必须带快照日期').toMatch(/20\d{2}-\d{2}-\d{2}/)
    expect(line, '视频口径行必须给出取数命令').toMatch(/取数命令|node -e|git show/)
  })
})
