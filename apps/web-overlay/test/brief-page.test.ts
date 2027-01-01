/**
 * 每日简报页（/brief）与首页简报条的红线测试：
 *  - 热度格式化只做数量级换算，不改数值含义；无热度（null）不显示；
 *  - 页面外链一律过 safeHref（坏地址降级），未覆盖源必须带原因出场，
 *    中枢无数据时 metadata 走 noindex（不给搜索引擎空壳页）；
 *  - 首页简报条取不到简报时整条消失（返回 null），不许放占位假数据；
 *  - 在追提醒只走客户端岛带身份取数，SSR 壳里不出现任何用户数据。
 *  - 热榜每行都有站内搜入口（/search?q= 全标题编码、同页跳转），标题外链仍是主链路。
 * 真 SSR 直出由端到端实测（临时实例 + 真实缓存）覆盖。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { formatClock } from '../src/lib/server/brief'
import { formatHotValue } from '../src/lib/format-hot-value'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('formatHotValue', () => {
  it('万级取整、亿级留一位小数', () => {
    expect(formatHotValue(11790321)).toContain('1179')
    expect(formatHotValue(11790321)).toContain('万')
    expect(formatHotValue(144732460)).toContain('亿')
  })
  it('小数值原样、无热度返回 null（调用方据此不渲染）', () => {
    expect(formatHotValue(999)).toBe('999')
    expect(formatHotValue(null)).toBeNull()
    expect(formatHotValue(undefined)).toBeNull()
    expect(formatHotValue(0)).toBeNull()
  })
})

describe('formatClock', () => {
  it('输出上海时间 HH:mm，与服务器时区无关', () => {
    // 01:05 UTC = 09:05 上海；旧实现用运行时本地时区，UTC 服务器上显示 01:05
    expect(formatClock(Date.UTC(2026, 10, 11, 1, 5))).toBe('09:05')
    // 简报凌晨生成：21:09 UTC 前一晚 = 上海次日 05:09，不能显示成未来
    expect(formatClock(Date.UTC(2026, 11, 11, 21, 9))).toBe('05:09')
    expect(formatClock(null)).toBeNull()
  })
})

describe('简报页源码守卫', () => {
  const page = read('src/app/brief/page.tsx')

  it('所有外链都过 safeHref，且带 noopener', () => {
    expect(page).toContain("import { safeHref } from '@/lib/safe-url'")
    expect(page).toMatch(/rel="(nofollow )?noopener noreferrer"/)
    // 不许出现未经 safeHref 的裸 href={...} 直绑外部地址变量
    expect(page).not.toMatch(/href=\{item\.url\}/)
    expect(page).not.toMatch(/href=\{pick\.url\}/)
  })

  it('未覆盖源带原因渲染，不静默缺席', () => {
    expect(page).toContain('uncovered')
    expect(page).toContain('u.reason')
  })

  it('无数据时 metadata noindex，页面给降级说明而不是报错', () => {
    expect(page).toContain('index: false')
    expect(page).toContain('简报暂时不可用')
  })

  it('在追提醒走客户端岛，SSR 不带用户数据', () => {
    expect(page).toContain('<BriefWatch />')
    const island = read('src/app/brief/brief-watch.tsx')
    expect(island).toContain("hubGet<HubBrief>('/api/brief/today')")
    expect(island).toContain('/me/watchlist')
  })

  it('新收录区分「今日新增」与「最近收录」，不许把旧站冒充今日', () => {
    expect(page).toContain("newSitesScope === 'today'")
    expect(page).toContain('最近收录')
  })

  it('BriefBody 并行取 brief 与 hotlist，降级分支不二次串行取 hotlist（full-audit-1228 D）', () => {
    const body = page.slice(page.indexOf('async function BriefBody()'))
    // 两 loader 出现在同一 Promise.all 中（互不依赖，串行最坏叠加两轮重试）
    expect(body).toMatch(
      /const \[brief, hotlist\] = await Promise\.all\(\[\s*loadBriefTodayCached\(\),\s*loadHotlistCached\(\),\s*\]\)/,
    )
    // if (!brief) 降级分支复用并行取到的 hotlist，不再有第二次调用；
    // BriefBody 段内 loadHotlistCached() 只许出现这一次（HotlistSection 的
    // provided ?? 兜底取数在段外，不在此限）。
    const briefBodyOnly = body.slice(0, body.indexOf('async function HotlistSection'))
    expect(briefBodyOnly.match(/loadHotlistCached\(\)/g)).toHaveLength(1)
    expect(briefBodyOnly).not.toContain('const hotlist = await loadHotlistCached()')
  })
})

describe('热榜站内搜入口（升级第 7 条）', () => {
  const page = read('src/app/brief/page.tsx')
  const strip = read('src/components/home-brief-strip.tsx')
  // HotRow 函数体：从定义处起到下一个顶层函数为止，断言只针对这一行。
  const hotRow = page.slice(page.indexOf('function HotRow'), page.indexOf('function SourceColumn'))

  it('HotRow 每行都有站内搜入口：q 用全标题编码，不截断', () => {
    expect(page).toContain("import { ArrowRight, ExternalLink, Flame, MessageCircleQuestion, Newspaper, Search, Sparkles } from 'lucide-react'")
    expect(hotRow).toContain('href={`/search?q=${encodeURIComponent(item.title)}`}')
    expect(hotRow).toContain('aria-label={`站内搜「${item.title}」`}')
    // q 拼的是 item.title 本身，不是对截断后的副本编码
    expect(hotRow).not.toMatch(/encodeURIComponent\(item\.title\.(slice|substring|split)/)
  })

  it('站内搜是独立的 Next Link（同页跳转），不嵌进标题外链、不抢点击区', () => {
    expect(hotRow).toMatch(/<Link[^>]*href=\{`\/search\?q=/)
    // HotRow 里唯一的 target="_blank" 是标题直达原平台的那个 <a>；
    // 站内搜 Link 上没有任何 target 属性（Next Link 默认同页跳转）。
    expect(hotRow.match(/target="_blank"/g)?.length ?? 0).toBe(1)
    // 搜按钮出现在标题 </a> 之后，与标题链接并列，不嵌套
    //（不用“站内搜”三个字定位：函数头的注释里就有它；用 <Link> 本身定位）
    expect(hotRow.indexOf('</a>')).toBeGreaterThan(-1)
    expect(hotRow.indexOf('<Link')).toBeGreaterThan(hotRow.indexOf('</a>'))
    expect(hotRow.indexOf('aria-label={`站内搜')).toBeGreaterThan(hotRow.indexOf('</a>'))
    // 标题仍是外链主链路
    expect(hotRow).toContain('safeHref(item.url)')
  })

  it('简报胶囊（方案 C，William 2026-12-12 22:26 令移出首页正文）：单行截断、只链 /brief，不再外链/站内搜各源条目', () => {
    expect(strip).toContain("import { ArrowRight, Flame, X } from 'lucide-react'")
    expect(strip).toContain('href="/brief"')
    expect(strip).toContain('aria-label="关闭今日简报"')
    expect(strip).toContain('min-w-0 flex-1 truncate')
    expect(strip).toContain('shrink-0')
    // 胶囊不再渲染各源外链条目，故无 safeHref(pick.url) / 站内搜入口；
    // 完整热榜行（safeHref + 站内搜）仍在 /brief 页，由上方用例锁定
    expect(strip).not.toContain('safeHref(pick.url)')
    expect(strip).not.toContain('/search?q=')
  })

  it('q 编码行为：特殊字符与斜杠都编进 q，标题全量可搜', () => {
    const href = `/search?q=${encodeURIComponent('AI 工具 & 活动/测试')}`
    expect(href).toBe('/search?q=AI%20%E5%B7%A5%E5%85%B7%20%26%20%E6%B4%BB%E5%8A%A8%2F%E6%B5%8B%E8%AF%95')
  })
})

describe('首页简报条守卫', () => {
  const strip = read('src/components/home-brief-strip.tsx')

  it('取不到、过期（48h 熔断）、已关闭或全空时返回 null 不渲染', () => {
    expect(strip).toContain('if (!isBriefFresh(data.date)) return')
    expect(strip).toContain('if (!brief || dismissed) return null')
    expect(strip).toContain('if (!headline && brief.newSites.length === 0) return null')
  })

  it('只露出一条经术语清洗的标题并链到 /brief，不渲染外链条目', () => {
    expect(strip).toContain('href="/brief"')
    // #639 合入：开场白先 humanizeBriefOpening 清字段名泄漏，再 sanitizeUserCopy 清术语
    expect(strip).toContain('sanitizeUserCopy(humanizeBriefOpening(brief.opening || brief.hotPicks[0]?.title')
    expect(strip).not.toContain('safeHref(pick.url)')
    expect(strip).not.toContain('pick.url')
  })

  // U-358：简报条不再经服务端 todaySlots 注入——它只在「今日中心」小窗打开时才需要，
  // 现由 NavigationContent 以 dynamic(ssr:false) 按需加载（见 navigation-content.tsx 的
  // BriefStripContent），首页首屏不再为它付取数与 JS 体积；小窗未打开时正文上方无堆叠。
  // William 2026-12-12 22:26 令：快讯不在首页出现，方案 C 的搜索框下胶囊挂载已移除，
  // BriefStripContent 在 navigation-content 只剩 import + 小窗 briefContent 两处。
  it('简报条由导航中心 dynamic(ssr:false) 按需加载，首页正文无胶囊挂载', () => {
    const home = read('src/app/page.tsx')
    expect(home).not.toContain('HomeBriefStrip')
    expect(home).not.toContain('todaySlots')
    const nav = read('src/components/navigation-content.tsx')
    // #487（a508c5dd）：dynamic() 定义抽到 navigation-content-lazy.tsx，
    // 懒加载行为本身未变；动态导入锚点改读 lazy 桶，挂载顺序仍在 nav 里钉。
    const lazy = read('src/components/navigation-content-lazy.tsx')
    expect(lazy).toContain("() => import('@/components/home-brief-strip')")
    expect(lazy).toContain('{ ssr: false')
    expect(nav).toContain('briefContent={<BriefStripContent />}')
    expect(nav.match(/BriefStripContent/g) ?? []).toHaveLength(2)
  })
})

describe('待读岛守卫', () => {
  it('/brief 在今日重温之后挂待读岛，SSR 壳本身不带用户数据', () => {
    const page = read('src/app/brief/page.tsx')
    expect(page).toContain('<BriefResurface />')
    expect(page).toContain('<BriefTriage />')
    expect(page.indexOf('<BriefTriage />')).toBeGreaterThan(page.indexOf('<BriefResurface />'))
    const island = read('src/app/brief/brief-triage.tsx')
    expect(island).toContain("'use client'")
    // 无内容时安静消失，不拿空盒子占版面：箱空、或箱里无 24h 内到期都消失
    expect(island).toContain('if (!favorites.ready || !settings.enabled || inboxCount === 0 || picks.length === 0) return null')
    // 岛只读本机收藏与分流偏好，不读服务端简报数据
    expect(island).not.toContain('@/lib/server/brief')
    // 文案方向写清：快过期的新收 vs 好久没翻的旧藏
    expect(island).toContain('快过期的新收')
    expect(island).toContain('好久没翻的旧藏')
  })

  it('待读行共用组件：标题即重开链接，续期/值得留/移出带无障碍标签', () => {
    const row = read('src/components/triage-inbox-row.tsx')
    expect(row).toContain('onReopen(item.siteId)')
    expect(row).toContain('aria-label={`续期')
    expect(row).toContain('aria-label={`把')
    expect(row).toContain('aria-label={`移出')
    expect(row).toContain('safeHref(item.href)')
    expect(row).toContain('min-h-11')
    // 快到期（剩余 ≤ 24h）徽标标红，与普通待读行视觉区分
    expect(row).toContain('msLeft <= DAY_MS')
    expect(row).toContain('bg-rose-500/10')
  })
})

describe('简报页 metadata 收录口径与正文同源（战略轮次42，#844）', () => {
  const page = read('src/app/brief/page.tsx')
  const meta = page.slice(page.indexOf('export async function generateMetadata'), page.indexOf('function HotRow'))

  it('新鲜简报须有条目才可索引，过期判定复用 isBriefFresh 不另立窗口', () => {
    expect(meta).toContain('isBriefFresh(brief.date)')
    expect(meta).toContain('brief.hotPicks.length + brief.newSites.length > 0')
  })

  it('无新鲜简报但热榜有条目时可索引，描述只报热榜真实条数', () => {
    expect(meta).toContain('loadHotlistCached()')
    expect(meta).toContain('hotlistItems > 0')
    expect(meta).toContain('当前共 ${hotlistItems} 条')
  })

  it('metadata 双 loader 并行启动、按需 await（方案 A，不裸 Promise.all）', () => {
    // brief 与 hotlist 同时起跑；新鲜简报分支不等 hotlist（裸
    // Promise.all 会让新鲜路径白等 hotlist 故障重试），故先启动、
    // 只在需要时 await hotlistPromise。
    const briefStart = meta.indexOf('const briefPromise = loadBriefTodayCached()')
    const hotlistStart = meta.indexOf('const hotlistPromise = loadHotlistCached()')
    const briefAwait = meta.indexOf('await briefPromise')
    expect(briefStart).toBeGreaterThanOrEqual(0)
    expect(hotlistStart).toBeGreaterThanOrEqual(0)
    expect(briefAwait).toBeGreaterThan(briefStart)
    expect(briefAwait).toBeGreaterThan(hotlistStart)
    expect(meta).toContain('const hotlist = await hotlistPromise')
    expect(meta).not.toContain('const brief = await loadBriefTodayCached()')
    expect(meta).not.toContain('const hotlist = await loadHotlistCached()')
  })

  it('只剩过期存档或降级壳时 noindex，存档标题带日期不冒充今天', () => {
    expect(meta).toContain('robots: { index: false, follow: true }')
    expect(meta).toContain('存档）`')
    // noindex 只出现在最后兜底分支，不误伤可索引两态
    expect(meta.match(/index: false/g)).toHaveLength(1)
  })
})
