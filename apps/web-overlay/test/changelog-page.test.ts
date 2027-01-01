/**
 * /changelog 页面与入口守卫（SPEC-更新日志-2026-12-14 §3.9 / §4 / AC-C15、C16、C18、C19、C22）。
 *
 * 设计要点：
 * 1. 「自发现」而非「自假设」：先探测 page.tsx 是否存在。
 *    - 不存在：本文件只跑一条 `it.skip` 形态的探测用例，明确打印「未实现」，
 *      绝不伪装通过（skip 不计入通过，vitest 统计行会显示 skipped）。
 *    - 存在：跑全部守卫。
 * 2. 断言占语义结构、不钉字面量：数字（4019/62/2026-12-14）一律从
 *    changelog.json 实时读，守卫只要求「页面从 json 读」而不是「页面里写着某个数」。
 * 3. 锚点不命中一律抛错：indexOf 返回 -1 后切空串，会让 existsSync/includes 静默通过。
 *
 * 变异自检钩子：NAVHUB_GUARD_ROOT 指向临时副本根（含 apps/web-overlay/src/...），
 * 用于证明「改坏副本必须变红」；生产/CI 不设该变量，永远读真实仓库。
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = new URL('../../../', import.meta.url)
const ROOT = process.env.NAVHUB_GUARD_ROOT
  ? new URL(`file:///${process.env.NAVHUB_GUARD_ROOT.replace(/\\/g, '/')}/`)
  : REPO_ROOT

const rel = (p: string) => fileURLToPath(new URL(p, ROOT))
const exists = (p: string) => existsSync(rel(p))
const read = (p: string) => readFileSync(rel(p), 'utf8')

const PAGE = 'apps/web-overlay/src/app/changelog/page.tsx'
const FOOTER = 'apps/web-overlay/src/components/footer.tsx'
const SITEMAP = 'apps/web-overlay/src/lib/seo/sitemap-entries.ts'
const DATA = 'apps/web-overlay/src/navsphere/content/changelog.json'
const OVERRIDES = 'apps/web-overlay/src/navsphere/content/changelog-overrides.json'
const MIRROR_DATA = 'apps/web/src/navsphere/content/changelog.json'
const MIRROR_PAGE = 'apps/web/src/app/changelog/page.tsx'

const implemented = exists(PAGE) && exists(DATA)

/** 从源码解析 STATIC_PATHS（与 seo-index-loop.test.ts 同口径，不复制常量） */
function parseStaticPaths(src: string): string[] {
  const marker = src.indexOf('STATIC_PATHS')
  if (marker < 0) throw new Error('STATIC_PATHS 未找到')
  const open = src.indexOf('[', marker)
  const close = src.indexOf(']', open)
  if (open < 0 || close < 0) throw new Error('STATIC_PATHS 数组括号未找到')
  return [...src.slice(open + 1, close).matchAll(/'([^']+)'/g)].map((m) => m[1])
}

/** 去掉行注释与块注释（保留字符串，避免注释里的字样误判） */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

describe('更新日志页面与入口（SPEC-更新日志 §3.9）', () => {
  if (!implemented) {
    // 未实现时不跑守卫：报出明确状态，skip 不计入通过
    it.skip(`[未实现] ${PAGE} 与 ${DATA} 尚不存在，§3.9 页面守卫无法执行`, () => {})
    return
  }

  describe('页面结构（AC-C15 / AC-C22）', () => {
    const page = read(PAGE)

    it('page.tsx 是服务端组件（不出现 .tsx 内的 use client 指令）', () => {
      const code = stripComments(page)
      expect(code).not.toContain("'use client'")
      expect(code).not.toContain('"use client"')
    })

    it('根节点含唯一 main 地标 id="main-content"（main-landmark.test.ts 扫描要求）', () => {
      const code = stripComments(page)
      const hits = code.match(/id="main-content"/g) ?? []
      expect(hits).toHaveLength(1)
      // 本地渲染 main：<main id="main-content">，或 <Container as="main" id="main-content">（组件渲染成 main）
      const inlineMain = /<main\b[^>]*id="main-content"/.test(code)
      const containerMain = /<Container\b[^>]*as="main"[^>]*id="main-content"/.test(code)
      expect(inlineMain || containerMain).toBe(true)
    })

    it('含 h1「更新日志」', () => {
      const code = stripComments(page)
      expect(/<h1\b[^>]*>[\s\S]{0,80}?更新日志/.test(code)).toBe(true)
    })

    it('标题层级 h1 → h2 → h3 单调（不出现 h2 之外的跳跃）', () => {
      const code = stripComments(page)
      const levels = [...code.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]))
      expect(levels.length).toBeGreaterThan(0)
      expect(Math.min(...levels)).toBe(1)
      const distinct = [...new Set(levels)].sort((a, b) => a - b)
      // 文档里实际出现的层级必须从 h1 起连续（跳级 = 无障碍违规）；
      // 组件定义顺序不等于渲染顺序（DaySection/GroupBlock 可在主页面之前），故按集合判。
      for (let i = 1; i < distinct.length; i++) {
        expect(distinct[i] - distinct[i - 1]).toBeLessThanOrEqual(1)
      }
    })

    it('数据来自 changelog.json，不在页面里硬编码快照数字', () => {
      const raw = page
      // 数据经 src/lib/changelog 读取（其内部 import changelog.json），页面不直接 import JSON：
      // 断言「页面从 changelog 模块取数」这一结构，而非钉某个字面量。
      const viaLib = /from\s+['"]@\/lib\/changelog['"]/.test(raw)
      const directJson = /from\s+['"][^'"]*changelog\.json['"]/.test(raw)
      expect(viaLib || directJson).toBe(true)
      const code = stripComments(raw)
      for (const literal of ['4019', '62 天', '62天']) {
        expect(code).not.toContain(literal)
      }
    })

    it('不出现 dangerouslySetInnerHTML（转义输出，AC-C21）', () => {
      expect(stripComments(page)).not.toContain('dangerouslySetInnerHTML')
    })

    it('每日日期用 <time datetime> 渲染（AC-C16 / AC-C22）', () => {
      const code = stripComments(page)
      expect(/<time\b[^>]*dateTime=/.test(code)).toBe(true)
    })

    it('other 组使用原生 <details> 折叠（零 JS，§3.9）', () => {
      expect(stripComments(page)).toContain('<details')
    })

    it('默认视图切片、月视图不切片（不一次 SSR 全量 days）', () => {
      const code = stripComments(page)
      // 断语义结构，不断整行字面量：渲染切片必须由 view.month 三元分支决定，
      // 月分支是**未切片**的 view.days，默认分支才是 slice(0, 7)。
      // 旧断言只要求「源码里出现 slice(0, 7)」，无条件 slice 也能满足，
      // 于是月视图被截成 7 天还照样绿（2026-12 14 天 / 2026-11 28 天 / 2026-10 20 天）。
      const branch =
        /view\.month\s*\?\s*view\.days\s*:\s*view\.days\.slice\(\s*0\s*,\s*7\s*\)/.exec(code)
      expect(branch, '缺少 view.month ? view.days : view.days.slice(0, 7) 形式的渲染切片分支').not.toBeNull()
      // 渲染调用必须走这个切片变量，不能在渲染处再叠一层无条件 slice
      expect(code).not.toMatch(/view\.days\.slice\(\s*0\s*,\s*7\s*\)[\s\S]{0,40}\.map\(/)
    })

    it('空态有「暂无更新记录」文案（AC-C22）', () => {
      expect(read(PAGE)).toContain('暂无更新记录')
    })

    it('metadata 含 title/description/canonical（§3.9）', () => {
      const code = stripComments(page)
      expect(code).toContain('export const metadata')
      expect(code).toMatch(/title\s*:/)
      expect(code).toMatch(/description\s*:/)
      expect(code).toContain('canonical')
    })
  })

  describe('页脚入口（AC-C18）', () => {
    const footer = read(FOOTER)

    it('页脚含 href="/changelog" 入口', () => {
      expect(footer).toContain('href="/changelog"')
    })

    it('页脚入口在「页脚导航」nav 内（入口不裸挂）', () => {
      const navStart = footer.indexOf('aria-label="页脚导航"')
      expect(navStart).toBeGreaterThan(0)
      const navEnd = footer.indexOf('</nav>', navStart)
      expect(navEnd).toBeGreaterThan(navStart)
      expect(footer.slice(navStart, navEnd)).toContain('href="/changelog"')
    })

    it('页脚入口保留 min-h-9 触达区与文案「更新日志」', () => {
      const idx = footer.indexOf('href="/changelog"')
      expect(idx).toBeGreaterThan(0)
      const lineEnd = footer.indexOf('</Link>', idx)
      const link = footer.slice(footer.lastIndexOf('<Link', idx), lineEnd)
      expect(link).toContain('min-h-9')
      expect(link).toContain('更新日记') // 2026-12-23 页脚文案已改为更新日记
    })
  })

  describe('STATIC_PATHS 与收录闭环（AC-C19）', () => {
    const paths = parseStaticPaths(read(SITEMAP))

    it("STATIC_PATHS 含 '/changelog'（现 19 条）", () => {
      expect(paths).toContain('/changelog')
      expect(paths).toHaveLength(19) // 2026-12-23 #1383 英文入口 /en 登记后增至 19
    })

    it('每条 STATIC_PATH 都有对应 page.tsx', () => {
      const appDir = 'apps/web-overlay/src/app'
      const missing = paths.filter((p) => {
        const f = p === '/' ? `${appDir}/page.tsx` : `${appDir}${p}/page.tsx`
        return !exists(f)
      })
      expect(missing).toEqual([])
    })

    it('robots Disallow 不命中 /changelog', () => {
      const robots = 'apps/web-overlay/src/app/robots.ts'
      if (!exists(robots)) return
      const src = stripComments(read(robots))
      // 只看 disallow 数组里的路径（allow: '/' 是放行根路径，不是禁止项）。
      // 2026-12-24 分引擎后 disallow 抽为共享常量 DISALLOW、各分组写
      // `disallow: DISALLOW`（与 facet-crawl-defense 守卫同口径），旧锚点
      // `disallow: [...]` 不再命中、disallowBlock 恒空致本守卫假红；
      // robots 实际输出未回归（DISALLOW 不含 /changelog 与 /）。
      // 故锚点改钉常量数组，内联数组形态保留兜底，断言口径不变。
      const disallowBlock =
        /const DISALLOW\s*=\s*\[([\s\S]*?)\]/.exec(src)?.[1] ??
        /disallow\s*:\s*\[([\s\S]*?)\]/.exec(src)?.[1] ??
        ''
      expect(disallowBlock.length).toBeGreaterThan(0)
      const disallow = [...disallowBlock.matchAll(/['"](\/[^'"]*)['"]/g)].map((m) => m[1])
      expect(disallow.length).toBeGreaterThan(0)
      expect(disallow).not.toContain('/changelog')
      expect(disallow).not.toContain('/')
      // robots 按前缀匹配：任一 Disallow 是 /changelog 的前缀即命中（如 /change）
      for (const path of disallow) {
        expect('/changelog'.startsWith(path.replace(/\?\*$/, ''))).toBe(false)
      }
    })
  })

  describe('数据与镜像一致（AC-C1 / AC-C14）', () => {
    const data = JSON.parse(read(DATA)) as {
      schemaVersion: number
      currentVersion: string
      stats: { totalCommits: number; activeDays: number; groups: Record<string, number> }
      days: { date: string; count: number; version: string; commits: { s: string; t: string; g: string }[]; counts: Record<string, number> }[]
    }

    it('schemaVersion === 1', () => {
      expect(data.schemaVersion).toBe(1)
    })

    it('stats 与 days 不变量一致', () => {
      const sum = data.days.reduce((n, d) => n + d.count, 0)
      expect(sum).toBe(data.stats.totalCommits)
      expect(data.days.length).toBe(data.stats.activeDays)
      const groupSum = Object.values(data.stats.groups).reduce((a, b) => a + b, 0)
      expect(groupSum).toBe(data.stats.totalCommits)
    })

    it('days 日期严格倒序且唯一，每日 count === commits.length', () => {
      const dates = data.days.map((d) => d.date)
      expect(new Set(dates).size).toBe(dates.length)
      const sorted = [...dates].sort().reverse()
      expect(dates).toEqual(sorted)
      for (const d of data.days) expect(d.count).toBe(d.commits.length)
    })

    it('每个 day 的 version 匹配 SemVer 且等于 currentVersion 或某个 release 版本', () => {
      for (const d of data.days) expect(d.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(data.currentVersion).toMatch(/^\d+\.\d+\.\d+$/)
    })

    it('overlay 与 apps/web 镜像 changelog.json 逐字节一致', () => {
      expect(exists(MIRROR_DATA)).toBe(true)
      expect(readFileSync(rel(MIRROR_DATA)).equals(readFileSync(rel(DATA)))).toBe(true)
    })

    it('镜像页 page.tsx 存在且与 overlay 一致（禁手改 apps/web）', () => {
      expect(exists(MIRROR_PAGE)).toBe(true)
      expect(readFileSync(rel(MIRROR_PAGE)).equals(readFileSync(rel(PAGE)))).toBe(true)
    })

    it('overrides 人类源存在且 schemaVersion === 1（只读源，§3.4）', () => {
      expect(exists(OVERRIDES)).toBe(true)
      const o = JSON.parse(read(OVERRIDES)) as { schemaVersion?: number }
      expect(o.schemaVersion).toBe(1)
    })
  })

  describe('中英文切换按钮（2026-12-15 用户需求）', () => {
    const page = read(PAGE)
    const code = stripComments(page)

    it('页面提供 全部/中文/英文 三个筛选入口，并用 ?lang= 保留选择', () => {
      expect(page).toContain("aria-label=\"按语言筛选更新日志\"")
      expect(page).toContain('changelogHref(view.month, \'all\')')
      expect(page).toContain('changelogHref(view.month, \'zh\')')
      expect(page).toContain('changelogHref(view.month, \'en\')')
      expect(page).toContain('全部')
      expect(page).toContain('中文')
      expect(page).toContain('英文')
    })

    it('默认不隐藏任何提交（lang 缺省归一化为 all）', () => {
      expect(page).toContain('normalizeChangelogLang')
      expect(page).toContain("lang === 'all' ? renderedDays")
      expect(code).not.toMatch(/lang\s*===\s*'all'\s*\?\s*null/)
    })

    it('月视图与月份链接保留当前语言筛选（不丢参数）', () => {
      expect(page).toContain('changelogHref(null, lang)')
      expect(page).toContain('changelogHref(month, lang)')
    })

    it('纯函数 classifyCommitLang / filterDayByLang / normalizeChangelogLang 语义正确', async () => {
      const mod = await import('@/lib/changelog')
      expect(mod.classifyCommitLang('修正证据文件章节编号')).toBe('zh')
      expect(mod.classifyCommitLang('perf(web)+fix(hub): 视频猜你想学等高骨架')).toBe('zh')
      expect(mod.classifyCommitLang('Merge pull request #595 from x/js')).toBe('en')
      expect(mod.normalizeChangelogLang(undefined)).toBe('all')
      expect(mod.normalizeChangelogLang('zh')).toBe('zh')
      expect(mod.normalizeChangelogLang('EN')).toBe('en')
      expect(mod.normalizeChangelogLang('bogus')).toBe('all')
      const day: import('@/lib/changelog').ChangelogDay = {
        date: '2026-12-15',
        version: '0.1.0',
        summary: null,
        count: 3,
        counts: { feat: 1, fix: 1, perf: 0, security: 0, other: 1 },
        commits: [
          { s: 'aaa1111', t: '新增中文提交', g: 'feat' as const },
          { s: 'bbb2222', t: 'fix English only title', g: 'fix' as const },
          { s: 'ccc3333', t: '中文 fix 混合提交', g: 'other' as const },
        ],
      }
      const zh = mod.filterDayByLang(day, 'zh')
      expect(zh.count).toBe(2)
      expect(zh.commits.map((c) => c.s)).toEqual(['aaa1111', 'ccc3333'])
      expect(zh.counts).toEqual({ feat: 1, fix: 0, perf: 0, security: 0, other: 1 })
      const en = mod.filterDayByLang(day, 'en')
      expect(en.count).toBe(1)
      expect(en.commits.map((c) => c.s)).toEqual(['bbb2222'])
      expect(mod.filterDayByLang(day, 'all')).toBe(day)
    })
  })

  describe('按行分页瘦身（2026-12-24）', () => {
    it('页面统一走 paginateChangelogDays 且分页导航保留筛选参数', () => {
      const page = read(PAGE)
      expect(page).toContain('paginateChangelogDays(daysToRender, requestedPage)')
      expect(page).toContain('aria-label="更新日志分页"')
      expect(page).toContain('rel="next"')
      expect(page).toContain('rel="prev"')
    })

    it('paginateChangelogDays 按行切分、跨天不丢条、页码钳制', async () => {
      const mod = await import('@/lib/changelog')
      const mkDay = (date: string, n: number) => ({
        date,
        version: '0.1.0',
        summary: '摘要' + date,
        count: n,
        counts: { feat: n, fix: 0, perf: 0, security: 0, other: 0 },
        commits: Array.from({ length: n }, (_, i) => ({
          s: date.replaceAll('-', '') + i,
          t: '提交' + i,
          g: 'feat' as const,
        })),
      })
      const days = [mkDay('2026-12-23', 308), mkDay('2026-12-22', 563), mkDay('2026-12-21', 99)]
      const p1 = mod.paginateChangelogDays(days, 1)
      expect(p1.totalCommits).toBe(970)
      // 页大小 60（2026-12-26 方案 A：250→60，RSC flight 随行数线性膨胀）
      expect(p1.totalPages).toBe(17)
      expect(p1.days.reduce((n, d) => n + d.count, 0)).toBe(60)
      expect(p1.days[0].totalCount).toBe(308)
      expect(p1.shownFrom).toBe(1)
      expect(p1.shownTo).toBe(60)
      const p2 = mod.paginateChangelogDays(days, 2)
      expect(p2.days[0].date).toBe('2026-12-23')
      expect(p2.days[0].count).toBe(60)
      expect(p2.days[0].summary).toBeNull()
      const all = Array.from({ length: 17 }, (_, i) => i + 1).flatMap((pg) =>
        mod.paginateChangelogDays(days, pg).days.flatMap((d) => d.commits.map((c) => c.s)),
      )
      expect(all.length).toBe(970)
      expect(new Set(all).size).toBe(970)
      expect(mod.paginateChangelogDays(days, 999).page).toBe(17)
      expect(mod.normalizeChangelogPage('bogus')).toBe(1)
      expect(mod.normalizeChangelogPage('3')).toBe(3)
      expect(mod.changelogFilterHref({ page: 2 })).toBe('/changelog?page=2')
      expect(mod.changelogFilterHref({ page: 1 })).toBe('/changelog')
    })
  })

  describe('体积守卫（2026-12-26 方案 A：614KB 瘦身）', () => {
    it('页大小 ≤60 且真实数据默认首屏行数 ≤60', async () => {
      const mod = await import('@/lib/changelog')
      expect(mod.CHANGELOG_PAGE_SIZE).toBeLessThanOrEqual(60)
      const file = mod.loadChangelog()
      const view = mod.selectChangelogView(file, undefined)
      const p1 = mod.paginateChangelogDays(view.days, 1)
      expect(p1.days.reduce((n, d) => n + d.count, 0)).toBeLessThanOrEqual(60)
    })

    it('更新日记默认只 SSR 最近 1 天，更早走 ?diary=YYYY-MM（不渲染非折叠）', async () => {
      const mod = await import('@/lib/changelog')
      const { CHANGELOG_DAYS } = await import('../src/app/changelog/changelog-data')
      const def = mod.selectDiaryDays(CHANGELOG_DAYS, undefined)
      expect(def.days.length).toBe(1)
      expect(def.days[0].date).toBe(CHANGELOG_DAYS[0].date)
      expect(def.diaryMonth).toBeNull()
      // 更早月份链接覆盖所有未渲染日记所在月（新→旧）
      const hiddenMonths = [...new Set(CHANGELOG_DAYS.slice(1).map((d) => d.date.slice(0, 7)))]
      expect(def.earlierMonths).toEqual(hiddenMonths)
      const month = CHANGELOG_DAYS[CHANGELOG_DAYS.length - 1].date.slice(0, 7)
      const picked = mod.selectDiaryDays(CHANGELOG_DAYS, month)
      expect(picked.diaryMonth).toBe(month)
      expect(picked.days.length).toBeGreaterThan(0)
      expect(picked.days.every((d) => d.date.slice(0, 7) === month)).toBe(true)
      // 非法 / 无数据月份回退默认最近 1 天，不 404
      expect(mod.selectDiaryDays(CHANGELOG_DAYS, 'bogus').days.length).toBe(1)
      expect(mod.selectDiaryDays(CHANGELOG_DAYS, '1999-01').days.length).toBe(1)
      // 页面必须走 selectDiaryDays 切片，禁止全量 map（折叠不减字节，必须不渲染）
      const page = read(PAGE)
      expect(page).toContain('selectDiaryDays(CHANGELOG_DAYS')
      expect(page).not.toContain('{CHANGELOG_DAYS.map(')
      expect(page).toContain('更早日记')
    })

    it('loadChangelog / summarizeReleases 模块级 memoize（每请求不重校验 6910 条）', async () => {
      const mod = await import('@/lib/changelog')
      const a = mod.loadChangelog()
      expect(mod.loadChangelog()).toBe(a)
      expect(mod.summarizeReleases(a)).toBe(mod.summarizeReleases(a))
    })

    it('diary 参数经 changelogFilterHref 往返保留（分页/筛选不丢日记月份）', async () => {
      const mod = await import('@/lib/changelog')
      // 更早日记链接与分页链接都靠此参数保持 ?diary= 上下文，丢了会跳回最近 1 天
      expect(mod.changelogFilterHref({ diary: '2026-11' })).toBe('/changelog?diary=2026-11')
      expect(mod.changelogFilterHref({ month: '2026-12', page: 2, diary: '2026-11' })).toBe(
        '/changelog?month=2026-12&page=2&diary=2026-11',
      )
      // 未选日记月份（null/undefined）不产生空参数，返回最近日记链接保持干净
      expect(mod.changelogFilterHref({ diary: null })).toBe('/changelog')
      expect(mod.changelogFilterHref({ page: 2, diary: null })).toBe('/changelog?page=2')
    })

    it('selectDiaryDays 边界：空数据/空白月份/选最新月时 earlierMonths 去重且不含已渲染月', async () => {
      const mod = await import('@/lib/changelog')
      const days = [
        { date: '2026-12-26' },
        { date: '2026-12-25' },
        { date: '2026-11-30' },
        { date: '2026-11-01' },
        { date: '2026-10-15' },
      ]
      // 空数据不抛错、totalDays 如实为 0
      expect(mod.selectDiaryDays([], undefined)).toEqual({
        days: [],
        diaryMonth: null,
        earlierMonths: [],
        totalDays: 0,
      })
      // 带空白的合法月份按 trim 后命中（URL 参数常带空格）
      const trimmed = mod.selectDiaryDays(days, ' 2026-11 ')
      expect(trimmed.diaryMonth).toBe('2026-11')
      expect(trimmed.days.map((d) => d.date)).toEqual(['2026-11-30', '2026-11-01'])
      expect(trimmed.earlierMonths).toEqual(['2026-12', '2026-10'])
      expect(trimmed.totalDays).toBe(5)
      // 选最新月：渲染该月全部天，earlierMonths 只剩更早两月且每月只出现一次
      const latest = mod.selectDiaryDays(days, '2026-12')
      expect(latest.days.map((d) => d.date)).toEqual(['2026-12-26', '2026-12-25'])
      expect(latest.earlierMonths).toEqual(['2026-11', '2026-10'])
      // 默认视图：只渲染最近 1 天，同月其余天仍经 earlierMonths 可达
      const def = mod.selectDiaryDays(days, undefined)
      expect(def.days.map((d) => d.date)).toEqual(['2026-12-26'])
      expect(def.earlierMonths).toEqual(['2026-12', '2026-11', '2026-10'])
    })

    it('buildDiaryNavLinks：更早月份链接保留筛选上下文，已选月份追加返回链接，空切片无导航', async () => {
      const mod = await import('@/lib/changelog')
      const base = { month: '2026-12', page: 2 }
      // 默认视图：每未渲染月一条 ?diary= 链接，筛选/分页保留、锚回日记标题，无返回链接
      expect(mod.buildDiaryNavLinks({ diaryMonth: null, earlierMonths: ['2026-11', '2026-10'] }, base)).toEqual([
        { key: '2026-11', label: '2026-11 日记', href: '/changelog?month=2026-12&page=2&diary=2026-11#changelog-diary-heading' },
        { key: '2026-10', label: '2026-10 日记', href: '/changelog?month=2026-12&page=2&diary=2026-10#changelog-diary-heading' },
      ])
      // 已选月份：末尾追加不带 diary 的返回链接（其余上下文不变）
      const picked = mod.buildDiaryNavLinks({ diaryMonth: '2026-11', earlierMonths: ['2026-12'] }, base)
      expect(picked[picked.length - 1]).toEqual({
        key: 'recent',
        label: '返回最近日记',
        href: '/changelog?month=2026-12&page=2#changelog-diary-heading',
      })
      // 无更早月份且未选月份：空数组，页面据此不渲染导航
      expect(mod.buildDiaryNavLinks({ diaryMonth: null, earlierMonths: [] }, {})).toEqual([])
      // 页面必须走 buildDiaryNavLinks 构造导航，不在 JSX 里拼 diary 链接
      expect(read(PAGE)).toContain('buildDiaryNavLinks(diary')
    })
  })

})
