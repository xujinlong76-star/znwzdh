/**
 * 今日简报 E 单守卫包（199 派单包 E，2026-12-24）：
 *
 * G1 首页零快讯守卫：William 定版「快讯不在首页出现」——首页正文
 * （app/page.tsx + navigation-content 主体）不得挂载简报胶囊/热榜列表，
 * 完整版只在二级页 /brief，首页仅保留入口链接（顶栏更多/页脚）。
 * 唯一豁免口径（明示）：用户主动打开的今日中心小窗简报页签内，
 * 经 navigation-content-lazy 懒加载 BriefStripContent 作为
 * TodayCenterDialog 的 briefContent 传入，且仅在 todayOpen 时挂载——
 * 这不是首页正文快讯，不在 G1 禁止之列；豁免范围被本守卫锁死为
 * 「恰一处用法 + 必须位于 todayOpen 条件内」，多挂一处即红。
 * 变异证伪：临时在首页 page.tsx 挂载 HomeBriefStrip 必须红（见
 * verify-logs/cloud10-1224/204-briefing-guard-e/REPORT.md 红绿证据）。
 *
 * G2/G3 已知红登记：stale 四档折叠（B 单）与精选去重单键（A 单）
 * 现实现必红，属 A/B 单修复项，E 单不越界改 brief.ts 业务逻辑；
 * 以 it.todo 登记期望行为，A/B 落地时把 todo 改为真实断言，
 * 不得删断言、不得把 todo 冒充已绿。
 *
 * 390 验收脚手架：源码层可判的单列/min-w-0/触控目标/长辈 20px
 * 常量在此锁定；双视口截图与真机旅程须本地隔离栈/真机执行，
 * 本文件不冒充真机验收（清单见 204 REPORT.md）。
 * 源码断言模式照 brief-overflow-minw0-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1

describe('G1 首页零快讯守卫（E 单）', () => {
  const page = read('src/app/page.tsx')
  const nav = read('src/components/navigation-content.tsx')
  const lazy = read('src/components/navigation-content-lazy.tsx')

  it('首页 page.tsx 不挂载简报胶囊/热榜组件、不直取简报/热榜接口', () => {
    expect(page).not.toContain('HomeBriefStrip')
    expect(page).not.toContain('BriefStripContent')
    expect(page).not.toContain('home-brief-strip')
    expect(page).not.toContain('/api/brief/today')
    expect(page).not.toContain('/api/hotlist')
  })

  it('navigation-content 主体不直接挂载 HomeBriefStrip', () => {
    expect(nav).not.toContain('<HomeBriefStrip')
    expect(nav).not.toContain('home-brief-strip')
    expect(nav).not.toContain('/api/brief/today')
    expect(nav).not.toContain('/api/hotlist')
  })

  it('豁免锁死：BriefStripContent 恰两处（懒加载导入名单 + 小窗一处用法）', () => {
    expect(count(nav, 'BriefStripContent')).toBe(2)
    expect(nav).toContain('briefContent={<BriefStripContent />}')
  })

  it('豁免用法必须位于 todayOpen 条件内（用户主动打开小窗才挂载）', () => {
    const dialogStart = nav.indexOf('{todayOpen ? (')
    const usage = nav.indexOf('briefContent={<BriefStripContent />}')
    expect(dialogStart).toBeGreaterThan(-1)
    expect(usage).toBeGreaterThan(dialogStart)
    // 用法与 todayOpen 之间必须隔着 TodayCenterDialog 本体，不得挪到正文
    expect(nav.slice(dialogStart, usage)).toContain('<TodayCenterDialog')
  })

  it('懒加载层是胶囊唯一入口（dynamic import HomeBriefStrip）', () => {
    expect(lazy).toContain("import('@/components/home-brief-strip')")
    expect(count(lazy, 'home-brief-strip')).toBe(1)
  })

  it('首页仅保留 /brief 入口链接（顶栏更多 + 页脚），无快讯正文', () => {
    expect(read('src/components/navigation-toolbar.tsx')).toContain('href="/brief"')
    expect(read('src/components/footer.tsx')).toContain('href="/brief"')
  })
})

describe('G2/G3 已知红登记（A/B 单修复项，E 单不冒充绿）', () => {
  // G2（B 单）：fixture 四源 stale 1h/3h/7h/49h，期望副行档位、
  // ≥6h 默认折叠可展开、≥48h 隐藏条目+精选排除、全 stale>2h 横幅、
  // 分源列状态徽标。现实现无 6h 折叠、无分源徽标，7h 用例必红。
  it.todo('G2 stale 1h：副行「本站 X 更新」无徽标（B 单）')
  it.todo('G2 stale 3h：副行升级 + 状态徽标（B 单）')
  it.todo('G2 stale 7h：≥6h 默认折叠可展开（B 单，现必红）')
  it.todo('G2 stale 49h：≥48h 隐藏条目且精选排除（B 单）')
  it.todo('G2 全源 stale 且最旧 >2h：页级横幅（B 单）')
  // G3（A 单，与 126 守卫 1/2 合并）：两源同题异 URL（标点差异）
  // 期望规范化标题单键去重只留首现 +「N源上榜」sourceCount 标注，
  // 载荷字段 ⊆ {source,sourceName,rank,title,url,hotValue,hotLabel,
  // fetchedAt,sourceCount}。现实现 title|url 双键两条都留，必红。
  it.todo('G3 同题异 URL（标点差异）只留首现 + sourceCount 标注（A 单，现必红）')
  it.todo('G3 精选载荷字段集 ⊆ 白名单含 sourceCount（A 单）')
})

describe('390/长辈验收脚手架（源码层判据，真机截图另行验收）', () => {
  const brief = read('src/app/brief/page.tsx')

  it('390 单列：分源/精选 grid 基础档单列，多列只在 sm/md 以上', () => {
    expect(brief).toContain('className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"')
    expect(brief).toContain('className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"')
  })

  it('390 不溢出：grid item min-w-0 + HotRow 截断链完整', () => {
    expect(brief).toContain('<section aria-label={source.name} className="min-w-0 rounded-xl border bg-card p-4">')
    const hotRow = brief.slice(brief.indexOf('function HotRow'), brief.indexOf('function SourceColumn'))
    expect(hotRow).toContain('min-w-0 flex-1')
    expect(hotRow).toContain('truncate')
  })

  it('触控目标：HotRow 站内搜按钮 min-h-11 min-w-11（44px）', () => {
    expect(brief).toContain('min-h-11 min-w-11')
  })

  it('长辈模式 20px：font-size xlarge 档 = 20，长辈模式置特大字', () => {
    expect(read('src/lib/font-size.ts')).toContain('xlarge: 20')
    expect(read('src/lib/elder-mode.ts')).toContain('data-elder-mode')
  })
})
