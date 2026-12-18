/**
 * /scenes 索引降级态/真空态枢纽出口真渲染守卫（#993，#844）。
 *
 * 背景：原守卫是静态 readFileSync 查 href，不执行组件，新增 JSX 行
 * 覆盖为 0，patch 覆盖率门禁判 0/53。这里真渲染两个分支：
 *  - 真空态：ScenesExplorer scenes=[] 初始即空态分支；
 *  - 降级态：loadScenes 返回 null 时 ScenesIndexPage 的说明壳。
 * 断言四枢纽 href 与锚文本真的出现在 HTML 里，删链/改锚文本即红。
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

afterAll(() => {
  vi.resetModules()
})

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})
vi.mock('lucide-react', async () => {
  const React = await import('react')
  const stub = () => React.createElement('svg')
  return {
    ArrowRight: stub,
    Globe: stub,
    Heart: stub,
    ListOrdered: stub,
    Search: stub,
    X: stub,
    Briefcase: stub,
    Clapperboard: stub,
    Compass: stub,
    GraduationCap: stub,
    Sparkles: stub,
    CheckCircle2: stub,
    Circle: stub,
    Loader2: stub,
    Send: stub,
  }
})
vi.mock('../src/components/scenes/scene-actions', () => ({ SceneStudio: () => null }))
vi.mock('@/lib/server/scenes', () => ({ loadScenes: async () => null }))
vi.mock('@/components/breadcrumbs', () => ({ Breadcrumbs: () => null }))
vi.mock('@/components/json-ld', () => ({ JsonLd: () => null }))
vi.mock('@/components/footer', () => ({ Footer: () => null }))
vi.mock('@/components/ui/container', async () => {
  const React = await import('react')
  return {
    Container: ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement('main', props, children),
  }
})
vi.mock('@/lib/seo/origin', () => ({ configuredSiteOrigin: () => null }))
vi.mock('@/lib/seo/metadata', () => ({ pageShareMetadata: async () => ({}) }))

const HUBS: [string, string][] = [
  ['/', '回首页找站'],
  ['/category', '按分类逛'],
  ['/similar', '找平替'],
  ['/sites', '全部网站'],
]

function expectHubs(html: string) {
  for (const [href, anchor] of HUBS) {
    expect(html).toContain(`href="${href}"`)
    expect(html).toContain(anchor)
  }
}

describe('/scenes 空态枢纽出口真渲染', () => {
  it('真空态（scenes=[]）渲染四枢纽出口', async () => {
    const { ScenesExplorer } = await import('../src/components/scenes/scenes-explorer')
    const html = renderToStaticMarkup(createElement(ScenesExplorer, { scenes: [] }))
    expect(html).toContain('场景包还没准备好')
    expectHubs(html)
  })

  it('降级态（loadScenes=null）渲染四枢纽出口', async () => {
    const { default: ScenesIndexPage } = await import('../src/app/scenes/page')
    const html = renderToStaticMarkup(await ScenesIndexPage())
    expect(html).toContain('场景包暂时加载不出来')
    expectHubs(html)
  })
})
