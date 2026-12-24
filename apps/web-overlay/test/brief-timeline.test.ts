// /brief 时间线回归测试（W317 前端实施）。
//
// 依据（原文为准，不转写）：
//  - docs/specs/SPEC-brief-history-contract-2026-12-02.md（端点契约 §1.3/§1.4、R1/R2 红线）
//  - docs/specs/SPEC-brief时间线-2026-12-02.md（PRD 14 条 AC）
//  - deliverables/qa/brief-timeline-ac-testability-W314.md（判定表 + W316 补遗）
//
// 断言纪律（判定表 + W292/W294 教训）：钉机制不钉字面量。
//  - 不钉「共 N 条」这类数字恒等；
//  - 空态/降级**分开断言**（契约 §1.4：故障 ≠ 空表）；
//  - 源码级只钉语义锚（aria-busy、days 字段、无 FROM hotlist_entries），不钉整段文案。
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

afterAll(() => {
  vi.resetModules()
})

// next/link 在 node 环境无 Next 运行时
vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...p }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href, ...p }, children),
  }
})

async function loadTimeline() {
  return import('../src/app/brief/brief-timeline')
}

/** 投影后的瘦身形状（lib/brief-history-projection；完整契约形状见投影测试） */
function day(overrides: Record<string, unknown> = {}) {
  return {
    date: '2026-12-01',
    opening: '今天的开场白',
    newSiteCount: 1,
    hotPickCount: 1,
    newSites: [{ id: 's1', title: '站点甲' }],
    newSitesScope: 'today' as const,
    hotPicks: [{ rank: 1, title: '热榜甲', url: 'https://h.example.com', source: 'weibo' }],
    ...overrides,
  }
}

function render(history: unknown) {
  return loadTimeline().then(({ BriefTimeline }) =>
    renderToStaticMarkup(createElement(BriefTimeline, { history: history as never })),
  )
}

describe('AC-D1：按 date 分组，日期取自记录原值', () => {
  it('多天渲染多个日期头，且 date 文本等于入参原值（不重算、不换算）', async () => {
    const days = [day({ date: '2026-12-01' }), day({ date: '2026-11-30' }), day({ date: '2026-11-29' })]
    const html = await render({ ok: true, days, hasMore: false })
    for (const d of days) {
      expect(html).toContain(`dateTime="${d.date}"`)
      expect(html).toContain(`>${d.date}<`)
    }
  })

  it('机制断言：换日期，输出跟着换', async () => {
    const html = await render({ ok: true, days: [day({ date: '2027-01-15' })], hasMore: false })
    expect(html).toContain('2027-01-15')
    expect(html).not.toContain('2026-12-01')
  })
})

describe('AC-D3/D4：口径与开场白原样透传，不二次编造', () => {
  it('newSitesScope=today 与 recent 输出不同口径标识', async () => {
    const todayHtml = await render({ ok: true, days: [day({ newSitesScope: 'today' })], hasMore: false })
    const recentHtml = await render({ ok: true, days: [day({ newSitesScope: 'recent' })], hasMore: false })
    expect(todayHtml).toContain('今日新收录')
    expect(recentHtml).toContain('最近收录')
    // 两者必须不同——若都渲染成同一句，说明 scope 被忽略
    expect(todayHtml).not.toBe(recentHtml)
  })

  it('开场白文本原样出现（不替换、不省略）', async () => {
    const opening = '这是一段来自当日快照的开场白'
    const html = await render({ ok: true, days: [day({ opening })], hasMore: false })
    expect(html).toContain(opening)
  })
})

describe('AC-S1：空态（days:[]，端点 200）', () => {
  it('渲染 AC-S1 文案，且不渲染任何日期条目', async () => {
    const { BRIEF_HISTORY_EMPTY_COPY } = await loadTimeline()
    const html = await render({ ok: true, days: [], hasMore: false })
    expect(html).toContain(BRIEF_HISTORY_EMPTY_COPY)
    // 空态不能出现日期时间元素（那是「有数据」的形状）
    expect(html).not.toContain('<time')
  })

  it('空态不使用 role=alert（AC-S1 明文：不报错）', async () => {
    const html = await render({ ok: true, days: [], hasMore: false })
    expect(html).not.toContain('role="alert"')
  })
})

describe('AC-S3：降级（history=null）不冒充数据', () => {
  it('null 时整块不渲染——既不出现空态文案，也不出现列表', async () => {
    const { BRIEF_HISTORY_EMPTY_COPY } = await loadTimeline()
    const html = await render(null)
    expect(html).toBe('')
    // 关键判据（契约 §1.4）：故障 ≠ 空表。降级时绝不能说出「还没有历史简报」
    expect(html).not.toContain(BRIEF_HISTORY_EMPTY_COPY)
  })
})

describe('AC-M1/M2：数字只能由数组长度实算，≤0 不写', () => {
  it('计数随数组长度变化（不写死）', async () => {
    const one = await render({ ok: true, days: [day()], hasMore: false })
    const many = await render({
      ok: true,
      days: [day({ newSiteCount: 2, newSites: [day().newSites[0], { ...day().newSites[0], id: 's2' }] })],
      hasMore: false,
    })
    expect(one).not.toBe(many)
  })

  it('两个数组都为空时不输出任何数字串（不出现「0 个」）', async () => {
    const html = await render({
      ok: true,
      days: [day({ newSiteCount: 0, hotPickCount: 0, newSites: [], hotPicks: [] })],
      hasMore: false,
    })
    expect(html).not.toMatch(/新收录\s*0\s*个/)
    expect(html).not.toMatch(/热榜精选\s*0\s*条/)
  })
})

describe('AC-S2：加载骨架带 aria-busy', () => {
  it('骨架组件渲染 aria-busy="true"', async () => {
    const { BriefTimelineSkeleton } = await loadTimeline()
    const html = renderToStaticMarkup(createElement(BriefTimelineSkeleton))
    expect(html).toContain('aria-busy="true"')
  })
})

describe('R1 红线：文案不得出现暗示高频更新的词', () => {
  it('时间线组件源码不含「实时 / 快讯 / 秒级 / 最新动态」', async () => {
    const { readFileSync } = await import('node:fs')
    const { dirname, resolve } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = dirname(fileURLToPath(import.meta.url))
    let src = ''
    for (const rel of ['../src/app/brief/brief-timeline.tsx', '../../web-overlay/src/app/brief/brief-timeline.tsx']) {
      try {
        src = readFileSync(resolve(here, rel), 'utf8')
        break
      } catch {
        // 继续尝试
      }
    }
    expect(src, '找不到 brief-timeline.tsx').not.toBe('')

    // 只查**用户可见文案**：注释里允许出现禁词（本项目就在注释里声明这条禁令），
    // 断言必须剥掉注释，否则「注释声明禁令」会被判成违规——那是误伤不是守卫。
    // 剥法：去 /* */ 与 // 行注释，保留字符串与 JSX 文本。
    const stripComments = (s: string) =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1')
    const codeOnly = stripComments(src)

    // 机制断言：剥注释后的代码里不得出现禁词
    for (const forbidden of ['实时', '快讯', '秒级', '最新动态']) {
      expect(codeOnly, `R1 禁词「${forbidden}」出现在可见文案里`).not.toContain(forbidden)
    }

    // 反向自证：确认剥离确实把注释去掉了（否则上一条恒绿）
    expect(codeOnly.length).toBeLessThan(src.length)
    expect(src).toContain('实时') // 注释里确实有，剥后才没有
  })
})

describe('历史简报计数口径：recent 不冒充「新收录」', () => {
  it('scope=recent 时日期头写「最近收录 N 个」，today 才写「新收录 N 个」', async () => {
    const recentHtml = await render({ ok: true, days: [day({ newSitesScope: 'recent' })], hasMore: false })
    expect(recentHtml).toContain('最近收录 1 个')
    expect(recentHtml).not.toContain('新收录 1 个')
    const todayHtml = await render({ ok: true, days: [day({ newSitesScope: 'today' })], hasMore: false })
    expect(todayHtml).toContain('新收录 1 个')
  })
})

describe('瘦身投影：完整对象不进 flight（#844）', () => {
  it('计数由数组长度实算、条目截断到渲染上限、冗余字段不保留', async () => {
    const { projectBriefHistory } = await import('../src/lib/brief-history-projection')
    const full = {
      ok: true,
      hasMore: true,
      days: [
        {
          date: '2026-12-01',
          generatedAt: 1700000000000,
          opening: '开场白',
          openingMode: 'template' as const,
          newSitesScope: 'today' as const,
          newSites: Array.from({ length: 6 }, (_, i) => ({
            id: `s${i}`,
            title: `站点${i}`,
            url: 'https://a.example.com',
            description: '描述',
            createdAt: 1700000000000,
            addedOn: '2026-12-01',
          })),
          hotPicks: Array.from({ length: 10 }, (_, i) => ({
            rank: i + 1,
            title: `热榜${i}`,
            url: 'https://h.example.com',
            hotValue: 100,
            hotLabel: '100万',
            source: 'weibo',
            sourceName: '微博',
            fetchedAt: 1700000000000,
          })),
        },
      ],
    }
    const slim = projectBriefHistory(full)
    expect(slim.hasMore).toBe(true)
    expect(slim.days[0].newSiteCount).toBe(6)
    expect(slim.days[0].hotPickCount).toBe(10)
    expect(slim.days[0].newSites).toHaveLength(4)
    expect(slim.days[0].hotPicks).toHaveLength(3)
    const serialized = JSON.stringify(slim)
    for (const dropped of ['sourceName', 'hotValue', 'hotLabel', 'fetchedAt', 'addedOn', 'generatedAt', 'openingMode', 'description']) {
      expect(serialized).not.toContain(dropped)
    }
  })

  it('page.tsx 投影后才传给客户端岛（守卫：改回直传完整 history 即变红）', async () => {
    const { readFileSync } = await import('node:fs')
    const { dirname, resolve } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = dirname(fileURLToPath(import.meta.url))
    let src = ''
    for (const rel of ['../src/app/brief/page.tsx', '../../web-overlay/src/app/brief/page.tsx']) {
      try {
        src = readFileSync(resolve(here, rel), 'utf8')
        break
      } catch {
        // 继续尝试
      }
    }
    expect(src, '找不到 brief/page.tsx').not.toBe('')
    expect(src).toContain('projectBriefHistory(history)')
    expect(src).not.toContain('<BriefTimeline history={history} />')
  })
})
