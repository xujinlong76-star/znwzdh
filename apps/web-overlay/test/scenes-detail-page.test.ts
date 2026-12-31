// 场景落地页（/scenes/[id]）页面级测试（W304）。
//
// 背景：该页 239 行已入库（840ddb8a / 068313bd），但页面级测试为零——
// 既有 33 条只覆盖 scene-meta / scene-switch 纯函数，页面渲染与 404 分支无人守。
//
// 断言纪律（今日教训，钉行为不钉字面量）：
//  - 计数行不钉整句文案，改为「从入参算出来的数字出现在输出里、且随入参变化」；
//  - 404 不钉源码 toContain('notFound()')，改为 spy 真实调用（改结构/改缩进都不误伤）；
//  - 步骤数、站点数、站点标题全部来自 mock 入参，改入参必须改变输出。
//
// 渲染方式同仓内先例（drama-due-badge / p3-13）：node 无 jsdom，
// 用 react-dom/server 的 renderToStaticMarkup 直渲服务端组件。
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// mock 卫生兜底（仓规）：isolate:false 下同 worker 的后续文件不应看到本题 mock。
afterAll(() => {
  vi.resetModules()
})

// 404 行为断言：notFound 必须真的被调用，而不是源码里写了这几个字。
// 关键：Next 的 notFound() 不是「打个标记」，它**抛异常**中断渲染。
// 桩成普通 fn 会让页面继续往下跑（step 之后 probe.status 读到 null 直接崩），
// 那样测的就不是真实语义。这里抛一个可识别的哨兵，由调用方判定是否真的发生了 404。
const notFoundSpy = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({
  notFound: () => {
    notFoundSpy()
    throw new Error('NEXT_NOT_FOUND_SENTINEL')
  },
}))

// A-03 后页面在判定前 await connection()（请求级动态 opt-in）。单测直渲
// 没有 Next 请求上下文，且真实 next/server 会把 react-server 图带进
// node 测试环境（lucide createContext 崩）；connection 在此只作无副作用桩，
// 404/渲染断言不变（状态码由 dynamic-404-status 守卫 + 生产栈矩阵守）。
vi.mock('next/server', () => ({
  connection: async () => {},
}))

// 图标库桩：页面直引 lucide-react，其 context 在 node 测试环境的
// react-server 解析下 createContext 不可用（与页面分支逻辑无关）。
// 本测试只断言标题/步骤/卡片/计数与 notFound，图标渲染成空 svg 即可。
vi.mock('lucide-react', async () => {
  const React = await import('react')
  const stub = () => React.createElement('svg')
  return {
    ArrowRight: stub,
    Briefcase: stub,
    CheckCircle2: stub,
    Circle: stub,
    Clapperboard: stub,
    Compass: stub,
    ExternalLink: stub,
    GraduationCap: stub,
    Heart: stub,
    Lightbulb: stub,
    Loader2: stub,
    PlayCircle: stub,
    Send: stub,
    Sparkles: stub,
    Star: stub,
    X: stub,
  }
})

/** 断言某次页面调用以 notFound() 结束：捕获哨兵即为命中，其它异常照常抛。 */
async function expectNotFound(fn: () => Promise<unknown>) {
  let caught: unknown = null
  try {
    await fn()
  } catch (e) {
    caught = e
  }
  expect(notFoundSpy).toHaveBeenCalled()
  expect(String((caught as Error)?.message ?? caught)).toContain('NEXT_NOT_FOUND_SENTINEL')
}

// next/link 在 node 环境没有 Next 运行时：替成直通 <a>。
vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})

// 取数层桩：loadSceneDetail / loadScenes 由每个用例决定返回值，并支持自定义异步钩子测并发。
const sceneState = vi.hoisted(() => ({
  detail: null as unknown,
  summaries: null as unknown,
  onDetail: null as null | ((id: string) => Promise<unknown>),
  onSummaries: null as null | ((revalidate?: number) => Promise<unknown>),
}))
vi.mock('@/lib/server/scenes', () => ({
  loadSceneDetail: async (id: string) =>
    sceneState.onDetail ? sceneState.onDetail(id) : sceneState.detail,
  loadScenes: async (revalidate?: number) =>
    sceneState.onSummaries ? sceneState.onSummaries(revalidate) : sceneState.summaries,
}))

// 其余依赖桩：本测试只关心页面的结构与分支，不关心 SEO 外壳。
vi.mock('@/components/breadcrumbs', () => ({
  Breadcrumbs: () => null,
}))
vi.mock('@/components/json-ld', () => ({
  JsonLd: () => null,
}))
vi.mock('@/components/footer', () => ({
  Footer: () => null,
}))
vi.mock('@/components/ui/container', async () => {
  const React = await import('react')
  return {
    Container: ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement('main', props, children),
  }
})
vi.mock('@/lib/seo/origin', () => ({ configuredSiteOrigin: () => null }))
vi.mock('@/lib/seo/json-ld', () => ({ itemListLd: () => ({}) }))
vi.mock('@/lib/seo/metadata', () => ({ pageShareMetadata: async () => ({}) }))
vi.mock('@/lib/seo/og-text', () => ({ ogImageUrl: () => '' }))

// 页面模块在 mock 之后动态导入，确保拿到桩。
async function loadPage() {
  const mod = await import('../src/app/scenes/[id]/page')
  return mod.default
}

/** 真实形状的场景详情（字段照 lib/server/scenes.ts:32-42）。 */
function sceneFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'make-ppt',
    title: '做一份 PPT',
    description: '从找模板到成稿，把一份 PPT 做完。',
    intro: '照着步骤走就能交稿。',
    siteCount: 7,
    updatedAt: 1700000000000,
    steps: [
      {
        label: '第1步：找模板与灵感',
        queries: ['ppt 模板'],
        fallback: false,
        sites: [
          { siteId: 's1', title: '模板A', url: 'https://a.example.com', description: null, categoryId: 'c1', reason: '找模板——海量模板库' },
          { siteId: 's2', title: '模板B', url: 'https://b.example.com', description: null, categoryId: 'c1', reason: '找模板——设计感强' },
        ],
      },
      {
        label: '第2步：排版与成稿',
        queries: ['ppt 排版'],
        fallback: false,
        sites: [
          { siteId: 's3', title: '成稿C', url: 'https://c.example.com', description: null, categoryId: 'c2', reason: '排版——一键美化' },
        ],
      },
    ],
    ...overrides,
  }
}

const params = (_id: string) => Promise.resolve({ id: _id })

beforeEach(() => {
  notFoundSpy.mockReset()
  sceneState.detail = null
  sceneState.summaries = null
  sceneState.onDetail = null
  sceneState.onSummaries = null
})

describe('(a) 正常路径：渲染标题/步骤/站点卡/计数行', () => {
  it('渲染出 h1、每步标题、每张站点卡标题，且都来自 mock 入参', async () => {
    const scene = sceneFixture()
    sceneState.detail = { status: 'ok', data: { scene, degraded: null } }
    sceneState.summaries = []

    const Page = await loadPage()
    const el = await (Page as unknown as (p: unknown) => Promise<ReactElement>)({ params: params('make-ppt') })
    const html = renderToStaticMarkup(el)

    // h1 含场景标题（入参驱动）
    expect(html).toContain(scene.title)
    // 两步的标签都渲染（步骤数来自入参）
    for (const step of scene.steps) expect(html).toContain(step.label)
    // 每张站点卡的标题都渲染，且链到 /site/:id（顺序无关）
    for (const step of scene.steps) {
      for (const site of step.sites) {
        expect(html).toContain(site.title)
        expect(html).toContain(`/site/${site.siteId}`)
      }
    }
    // 未走 404
    expect(notFoundSpy).not.toHaveBeenCalled()
  })

  it('计数行的数字来自入参：换入参必须换数字（不钉整句文案）', async () => {
    const scene = sceneFixture()
    sceneState.detail = { status: 'ok', data: { scene, degraded: null } }
    sceneState.summaries = []

    const Page = await loadPage()
    const el = await (Page as unknown as (p: unknown) => Promise<ReactElement>)({ params: params('make-ppt') })
    const html = renderToStaticMarkup(el)

    // 页面口径是「共 {steps.length} 步 · 本页列出 {siteCount} 个」
    expect(html).toContain(String(scene.steps.length))
    expect(html).toContain(String(scene.siteCount))

    // 机制断言：把入参换成另一组数，输出必须跟着变（防写死数字假绿）
    const scene2 = sceneFixture({ siteCount: 42 })
    sceneState.detail = { status: 'ok', data: { scene: scene2, degraded: null } }
    const Page2 = await loadPage()
    const el2 = await (Page2 as unknown as (p: unknown) => Promise<ReactElement>)({ params: params('make-ppt') })
    const html2 = renderToStaticMarkup(el2)
    expect(html2).toContain('42')
    expect(html2).not.toContain(String(scene.siteCount) + ' 个') // 旧值不再作为计数出现
  })
})

describe('(b) miss 路径：中枢明确 404 → notFound()', () => {
  it('status 为 miss 时真实调用 notFound（不靠源码字面量）', async () => {
    sceneState.detail = { status: 'miss' }
    sceneState.summaries = []

    const Page = await loadPage()
    await expectNotFound(() => Page({ params: params('no-such-scene') }))
  })
})

describe('(c) 非法 id：解码失败 → notFound()', () => {
  it('畸形百分号编码让 safeDecodeParam 返回 null，页面 notFound()', async () => {
    // '%E0%A4%A' 是畸形百分号序列，decodeURIComponent 会抛 → safeDecodeParam 返回 null
    const Page = await loadPage()
    await expectNotFound(() => Page({ params: params('%E0%A4%A') }))
  })
})

describe('(d) SSR 枢纽内链：平替/分类/目录/图谱出口（#844）', () => {
  const HUB = [
    ['/similar', '按工具找平替与替代方案'],
    ['/category', '按分类浏览 AI 工具'],
    ['/sites', '浏览全部收录工具'],
    ['/graph', '平替图谱：看同类工具的替代关系'],
  ] as const

  it('正常渲染含四条枢纽内链与任务锚文本', async () => {
    sceneState.detail = { status: 'ok', data: { scene: sceneFixture(), degraded: null } }
    sceneState.summaries = []
    const Page = await loadPage()
    const el = await (Page as unknown as (p: unknown) => Promise<ReactElement>)({ params: params('make-ppt') })
    const html = renderToStaticMarkup(el)
    expect(html).toContain('aria-label="选型入口"')
    for (const [href, anchor] of HUB) {
      expect(html).toContain(`href="${href}"`)
      expect(html).toContain(anchor)
    }
  })

  it('降级壳同样含枢纽内链（nav 在 scene 条件之外）', async () => {
    sceneState.detail = { status: 'unavailable' }
    sceneState.summaries = null
    const Page = await loadPage()
    const el = await (Page as unknown as (p: unknown) => Promise<ReactElement>)({ params: params('make-ppt') })
    const html = renderToStaticMarkup(el)
    expect(html).toContain('这个场景暂时加载不出来')
    for (const [href] of HUB) expect(html).toContain(`href="${href}"`)
  })
})

describe('(e) M2-3 并发取数与降级契约', () => {
  it('loadSceneDetail 与 loadScenes 并发发起（loadScenes 不等待 detail 完成）', async () => {
    const events: string[] = []
    let releaseDetail!: () => void
    const detailGate = new Promise<void>((r) => {
      releaseDetail = r
    })
    sceneState.onDetail = async () => {
      events.push('detail:start')
      await detailGate
      events.push('detail:end')
      return { status: 'ok', data: { scene: sceneFixture(), degraded: null } }
    }
    sceneState.onSummaries = async () => {
      events.push('summaries:start')
      return [
        {
          id: 'edit-video',
          title: '做短视频',
          description: 'desc',
          intro: 'intro',
          stepCount: 6,
          resolvedStepCount: 6,
          siteCount: 12,
          stepLabels: ['第一步'],
          updatedAt: null,
        },
      ]
    }

    const Page = await loadPage()
    const pending = (Page as unknown as (p: unknown) => Promise<ReactElement>)({ params: params('make-ppt') })
    // 等待微任务让 Promise.all 两条分支都启动
    await new Promise((r) => setTimeout(r, 10))
    expect(events).toEqual(['detail:start', 'summaries:start'])
    releaseDetail()
    const el = await pending
    const html = renderToStaticMarkup(el)
    expect(html).toContain('做短视频')
    expect(events).toEqual(['detail:start', 'summaries:start', 'detail:end'])
  })

  it('probe 非 ok（降级）时即便 summaries 有数据，siblings 仍保持为空', async () => {
    sceneState.detail = { status: 'failed' }
    sceneState.summaries = [
      {
        id: 'edit-video',
        title: '不应渲染的同类场景',
        description: 'desc',
        intro: 'intro',
        stepCount: 6,
        resolvedStepCount: 6,
        siteCount: 12,
        stepLabels: ['第一步'],
        updatedAt: null,
      },
    ]
    const Page = await loadPage()
    const el = await (Page as unknown as (p: unknown) => Promise<ReactElement>)({ params: params('make-ppt') })
    const html = renderToStaticMarkup(el)
    expect(html).toContain('这个场景暂时加载不出来')
    expect(html).not.toContain('不应渲染的同类场景')
  })
})
