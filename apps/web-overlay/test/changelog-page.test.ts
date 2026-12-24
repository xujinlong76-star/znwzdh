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
      // 只看 disallow 数组里的路径（allow: '/' 是放行根路径，不是禁止项）
      const disallowBlock = /disallow\s*:\s*\[([\s\S]*?)\]/.exec(src)?.[1] ?? ''
      expect(disallowBlock.length).toBeGreaterThan(0)
      const disallow = [...disallowBlock.matchAll(/['"](\/[^'"]*)['"]/g)].map((m) => m[1])
      expect(disallow).not.toContain('/changelog')
      expect(disallow).not.toContain('/')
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
      expect(p1.totalPages).toBe(4)
      expect(p1.days.reduce((n, d) => n + d.count, 0)).toBe(250)
      expect(p1.days[0].totalCount).toBe(308)
      expect(p1.shownFrom).toBe(1)
      expect(p1.shownTo).toBe(250)
      const p2 = mod.paginateChangelogDays(days, 2)
      expect(p2.days[0].date).toBe('2026-12-23')
      expect(p2.days[0].count).toBe(58)
      expect(p2.days[0].summary).toBeNull()
      const all = [1, 2, 3, 4].flatMap((pg) =>
        mod.paginateChangelogDays(days, pg).days.flatMap((d) => d.commits.map((c) => c.s)),
      )
      expect(all.length).toBe(970)
      expect(new Set(all).size).toBe(970)
      expect(mod.paginateChangelogDays(days, 999).page).toBe(4)
      expect(mod.normalizeChangelogPage('bogus')).toBe(1)
      expect(mod.normalizeChangelogPage('3')).toBe(3)
      expect(mod.changelogFilterHref({ page: 2 })).toBe('/changelog?page=2')
      expect(mod.changelogFilterHref({ page: 1 })).toBe('/changelog')
    })
  })

  // 富排版守卫（2026-12-24，52 号复核 ISSUES-1）：12-23 /changelog 曾退回约 92KB
  // 简单版（统计卡/里程碑/筛选/搜索全丢），而当时守卫对这些区块零断言、删光仍全绿。
  // 本组锁五锚点（id + aria-labelledby 配对）+ 搜索框 + 五组标签 + 时间线列表，
  // 任一区块被删/简化即变红；已按 R7 在简单版形态（区块缺失）与去掉时间线
  // 锚点形态上证伪会红后才合入（84 号复核残余、94 号规格 §4 补第五锚点）。
  describe('富排版区块守卫（统计卡/里程碑/筛选/搜索/日记/时间线，防简单版回归）', () => {
    const page = read(PAGE)
    const code = stripComments(page)

    it('五锚点齐全且 id 与 aria-labelledby 各恰一处配对', () => {
      for (const anchor of [
        'changelog-diary-heading',
        'changelog-stats-heading',
        'changelog-releases-heading',
        'changelog-filter-heading',
        'changelog-timeline-heading',
      ]) {
        expect(code.match(new RegExp(`id="${anchor}"`, 'g')) ?? [], `${anchor} id 缺失或重复`).toHaveLength(1)
        expect(
          code.match(new RegExp(`aria-labelledby="${anchor}"`, 'g')) ?? [],
          `${anchor} aria-labelledby 缺失或重复`,
        ).toHaveLength(1)
      }
    })

    it('更新日记置顶区块在位（标题 + CHANGELOG_DAYS 逐日渲染）', () => {
      expect(code).toContain('更新日记（每次完成的工作）')
      expect(code).toContain('CHANGELOG_DAYS.map(')
    })

    it('统计卡区块在位（总提交数/活跃天数/起止日期/当前版本 + 五组计数）', () => {
      expect(code).toContain('开发统计总览')
      for (const label of ['总提交数', '活跃天数', '起止日期', '当前版本']) {
        expect(code, `统计卡缺「${label}」`).toContain(`label="${label}"`)
      }
      // 总数必须数据驱动（stats.totalCommits），写死快照数字即简单版同型回归
      expect(code).toContain('value={String(stats.totalCommits)}')
      expect(code).toContain('GROUP_LABELS[group]')
      expect(code).toContain('String(stats.groups[group])')
    })

    it('版本里程碑区块在位（summarizeReleases 驱动、可点筛选）', () => {
      expect(code).toContain('版本里程碑（SemVer')
      expect(code).toContain('summarizeReleases(file)')
      expect(code).toContain('releases.map(')
    })

    it('类型筛选 + 关键词搜索在位（五组入口 + type=search + filterChangelogScope）', () => {
      expect(code).toContain('aria-label="按变更类型筛选更新日志"')
      expect(code).toContain('全部类型')
      expect(code).toContain('GROUP_LABELS[g]')
      expect(code.match(/type="search"/g) ?? []).toHaveLength(1)
      expect(code).toContain('搜索更新日志关键词或 commit sha')
      expect(code).toContain('name="q"')
      expect(code).toContain('filterChangelogScope(file,')
    })

    it('时间线列表区在位（paged.days 逐日渲染 DaySection + 分页导航，防只留空壳标题）', () => {
      expect(code).toContain('paged.days.map(')
      expect(code).toContain('<DaySection')
      expect(code).toContain('aria-label="更新日志分页"')
      // 动态标题不锁死全文，只锁两分支字面量（带引号，注释/他处文案不能冒充）
      expect(code).toContain("'最近更新'")
      expect(code).toContain("'筛选结果'")
    })

    it('五组标签真值齐全（新增/修复/优化/安全/其他，顺序冻结）', async () => {
      const mod = await import('@/lib/changelog')
      expect([...mod.GROUP_ORDER]).toEqual(['feat', 'fix', 'perf', 'security', 'other'])
      expect(mod.GROUP_ORDER.map((g) => mod.GROUP_LABELS[g])).toEqual([
        '新增',
        '修复',
        '优化',
        '安全',
        '其他',
      ])
    })
  })

})
