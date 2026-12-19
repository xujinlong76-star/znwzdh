/**
 * 影院区渲染口径（口径更正 2026-12-16：区分「组件 renderToString」与「首页首屏 SSR HTML」）。
 *
 * 断言服务端渲染输出本身，而不是源码字符串：
 *  - 组件级：有带 data 的 initial 时组件渲染出首张海报 <img>（eager + fetchpriority
 *    high），榜单与翻页按钮也在；
 *  - 导航数据拉取失败 / 拿到但 0 站时都如实显示「暂时拉不到」，不再写「加载中」；
 *  - 没给 initial 时走老路：SSR 输出无海报、写「加载中」。
 * 真实首页路径（home-capsule-row.tsx:48-51 / :331）：DramaMiniDialog 走 dynamic({ ssr: false }) 且
 * dramaOpen 初始 false 条件渲染——首页 SSR HTML 里没有 HomeDramaCinema、没有海报 <img>；
 * 只有点击「短剧速览」胶囊后才挂载并拿到 initial。本文件下方组件级 renderToString
 * 断言不承诺首页首屏已有海报。
 * 另有两层源码守卫（本仓库无 jsdom、按惯例补源码断言）：navigation-content
 * 不再对影院区用 ssr: false、page.tsx 真的在服务端算 cinemaInitial。
 *
 * 仓库 vitest 是 node 环境、无 jsdom：用 react-dom/server 的 renderToString
 * 做服务端渲染断言（不挂载，effect 不跑，正好对应 SSR 输出）。next/link 与
 * useWatchlist 用 vi.mock 隔离——本文件测影院区的 SSR 数据路径，不测 Link
 * 与追剧清单钩子本身（它们的覆盖在其余测试里）。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi, afterAll } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { HomeDramaCinema, type CinemaInitialData } from '../src/components/home-drama-cinema'
import { getFirstDramaPoster } from '../src/lib/server/cinema-media'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = join(HERE, '..')
const OVERLAY_ROOT = join(HERE, '..', '..', 'web-overlay')
const readSrc = (rel: string): string | null => {
  for (const root of [WEB_ROOT, OVERLAY_ROOT]) {
    try {
      return readFileSync(join(root, rel), 'utf8')
    } catch {
      // 镜像与 overlay 双份并存时优先读镜像
    }
  }
  return null
}

// next/link 在 node 测试环境没有 Next 运行时：替成直通 <a>，只保留 href/文案。
vi.mock('next/cache', () => ({
  // Cache Components 的 cacheLife/cacheTag 只在 Next 运行时可用；vitest 直调
  // generateMetadata/服务端函数时无该运行时，桩为无操作（缓存分档不属本测试口径）
  cacheLife: () => {},
  cacheTag: () => {},
  revalidateTag: () => {},
  revalidatePath: () => {},
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}))
vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement(
        'a',
        { href: typeof href === 'string' ? href : '#', ...props },
        children,
      ),
  }
})

// useWatchlist：SSR 输出里「继续追」行只在 ready 且有条目时才渲染；这里固定
// ready:false，让输出只取决于 initial，不依赖本机 localStorage。
// WatchlistAddButton 在渲染期会调 findByPlatformAndTitle 并读 storageBlocked，
// 一并给桩（它本身的覆盖在其余测试里）。
vi.mock('@/hooks/useWatchlist', () => ({
  useWatchlist: () => ({
    ready: false,
    entries: [],
    storageBlocked: null,
    findByPlatformAndTitle: () => undefined,
    isWatching: () => false,
    add: () => null,
    remove: () => undefined,
  }),
}))

const POSTER = {
  key: 'poster-urban',
  title: '都市情感短剧',
  width: 440,
  height: 784,
  data: 'data:image/webp;base64,AAAA',
}

const SITES = [
  { id: 's1', title: '红果短剧', href: 'https://www.hongguo.com' },
  { id: 's2', title: '抖音短剧', href: 'https://www.douyin.com' },
]

function render(initial?: CinemaInitialData): string {
  return renderToString(createElement(HomeDramaCinema, { initial }))
}

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('组件级渲染：HomeDramaCinema 拿到带 data 的 initial 时出首张海报 <img>（仅小窗打开后）', () => {
  it('组件渲染输出含首张海报 <img>（eager + fetchpriority high）——不是首页首屏 HTML', () => {
    const html = render({
      poster: POSTER,
      dramaSites: SITES,
      aiToolsCount: 12,
      navStatus: 'done',
    })
    expect(html).toContain('alt="都市情感短剧"')
    expect(html).toContain('loading="eager"')
    // React 19 在 SSR HTML 里把 fetchPriority 原样写成驼峰 fetchPriority="high"
    //（HTML 属性名大小写不敏感，浏览器照常认作高优先级）。
    expect(html).toContain('fetchPriority="high"')
    expect(html).toContain('src="data:image/webp;base64,AAAA"')
  })

  it('榜单站点与翻页按钮都在 SSR HTML 里', () => {
    const html = render({
      poster: POSTER,
      dramaSites: SITES,
      aiToolsCount: 12,
      navStatus: 'done',
    })
    expect(html).toContain('红果短剧')
    expect(html).toContain('抖音短剧')
    expect(html).toContain('aria-label="向左翻页"')
    expect(html).toContain('aria-label="向右翻页"')
  })

  it('initial 只带 poster 单张：输出不含整份 posters 数组的第二张（真首页 SSR 无海报另见入口接线用例）', () => {
    const html = render({
      poster: POSTER,
      dramaSites: SITES,
      aiToolsCount: 12,
      navStatus: 'done',
    })
    expect(html).not.toContain('古装甜宠短剧')
  })
})

describe('组件级渲染（小窗内部）：导航数据拿不到时如实说「暂时拉不到」', () => {
  it('navStatus failed → 显示「暂时拉不到」，不写「加载中」', () => {
    const html = render({ poster: null, dramaSites: [], aiToolsCount: null, navStatus: 'failed' })
    expect(html).toContain('榜单暂时拉不到')
    expect(html).not.toContain('榜单加载中')
  })

  it('done 但 0 站 → 同样显示「暂时拉不到」，不再谎称「加载中」', () => {
    const html = render({ poster: null, dramaSites: [], aiToolsCount: null, navStatus: 'done' })
    expect(html).toContain('榜单暂时拉不到')
    expect(html).not.toContain('榜单加载中')
  })
})

describe('组件级渲染（小窗内部）：没给 initial 时走老路', () => {
  it('无海报、无榜单时显示「加载中」，且没有任何 <img>', () => {
    const html = render()
    expect(html).toContain('榜单加载中')
    expect(html).not.toContain('<img')
  })
})

describe('服务端读取：getFirstDramaPoster 真读到 public/drama-media.json 的首张', () => {
  it('返回 posters[0]（都市情感短剧），只传同源 WebP URL，不传图片字节', async () => {
    const poster = await getFirstDramaPoster()
    expect(poster).not.toBeNull()
    expect(poster?.key).toBe('poster-urban')
    expect(poster?.title).toBe('都市情感短剧')
    expect(poster?.data).toMatch(/^\/assets\/drama-poster-urban-[a-f0-9]{12}\.webp$/)
    const data = poster!.data
    expect(Buffer.byteLength(data)).toBeLessThan(80)
    const image = readFileSync(join(OVERLAY_ROOT, 'public', data))
    expect(image.toString('ascii', 0, 4)).toBe('RIFF')
    expect(image.toString('ascii', 8, 12)).toBe('WEBP')
    expect(data).toContain(createHash('sha256').update(image).digest('hex').slice(0, 12))
    expect(Buffer.byteLength(JSON.stringify(poster))).toBeLessThan(256)
  })

  it('用真实首张海报做组件级渲染：输出含该海报（组件级 ≠ 首页首屏 SSR）', async () => {
    const poster = await getFirstDramaPoster()
    expect(poster).not.toBeNull()
    const html = render({
      poster,
      dramaSites: SITES,
      aiToolsCount: 12,
      navStatus: 'done',
    })
    expect(html).toContain('alt="都市情感短剧"')
    expect(html).toContain('fetchPriority="high"')
    expect(html).toContain(`src="${poster!.data}"`)
    expect(html).not.toContain('data:image/webp;base64,')
  })
})

describe('接线守卫：cinemaInitial 服务端直传与真实入口条件', () => {
  it('首页极简胶囊与迷你剧场小窗保留 cinemaInitial 服务端直传（小窗打开时直接有首图）', () => {
    const navSrc = readSrc('src/components/navigation-content.tsx')
    const stripSrc = readSrc('src/components/home-capsule-row.tsx')
    const dialogSrc = readSrc('src/components/home-windows/drama-mini-dialog.tsx')
    expect(navSrc).not.toBeNull()
    expect(stripSrc).not.toBeNull()
    expect(dialogSrc).not.toBeNull()
    // #487（a508c5dd）：NavigationContentProps 类型抽到 navigation-content-support.tsx，
    // prop 本身仍由 page.tsx 传入 NavigationContent（cinemaInitial={cinemaInitial}），
    // 类型声明改读 support 文件，传值断言仍钉 nav。
    const propsSrc = readSrc('src/components/navigation-content-support.tsx')
    expect(propsSrc).not.toBeNull()
    expect(propsSrc).toContain('cinemaInitial?: CinemaInitialData')
    expect(navSrc).toContain('cinemaInitial={cinemaInitial}')
    expect(stripSrc).toContain('cinemaInitial?: CinemaInitialData')
    expect(stripSrc).toContain('initial={cinemaInitial}')
    expect(dialogSrc).toContain('<HomeDramaCinema initial={initial} />')
  })

  it('page.tsx 在服务端算 cinemaInitial（读首张海报 + 算榜单），并传给 NavigationContent', () => {
    const src = readSrc('src/app/page.tsx')
    expect(src, 'page.tsx 读不到').not.toBeNull()
    expect(src).toContain('getFirstDramaPoster()')
    // 变异实证（2026-12-16）：旧版只断言 getFirstDramaPoster()，把下面这行改成 poster: null 后
    // 旧测试仍 12/12 全绿 —— 假绿。这里把「page.tsx 真的把首张海报原样塞进 cinemaInitial」钉住。
    expect(src).toContain('poster: cinemaPoster,')
    expect(src).not.toMatch(/poster:\s*null\s*,/)
    expect(src).toContain('collectDramaSites(navigationItems)')
    expect(src).toContain('cinemaInitial={cinemaInitial}')
  })

  it('状态锁：首页短剧影院是「小窗 + ssr:false + 条件渲染」，首页首屏 SSR 无海报 <img>', () => {
    const stripSrc = readSrc('src/components/home-capsule-row.tsx')
    const pageSrc = readSrc('src/app/page.tsx')
    const cinemaSrc = readSrc('src/components/home-drama-cinema.tsx')
    expect(stripSrc, 'home-capsule-row.tsx 读不到').not.toBeNull()
    expect(pageSrc, 'page.tsx 读不到').not.toBeNull()
    expect(cinemaSrc, 'home-drama-cinema.tsx 读不到').not.toBeNull()
    expect(stripSrc).toContain('const [dramaOpen, setDramaOpen] = useState(false)')
    expect(stripSrc).toContain('{dramaOpen ? (')
    expect(stripSrc).toContain('DramaMiniDialog = dynamic(')
    expect(stripSrc).toContain('ssr: false')
    expect(pageSrc).not.toContain('HomeDramaCinema')
    expect(cinemaSrc).toContain('useState<MediaEntry[]>(initial?.poster ? [initial.poster] : [])')
  })

  it('影院组件有 initial 时不再请求 /api/home/navigation（同一份数据不拉两次）', () => {
    const src = readSrc('src/components/home-drama-cinema.tsx')
    expect(src, 'home-drama-cinema.tsx 读不到').not.toBeNull()
    expect(src).toContain('hasServerNav')
    expect(src).toContain("if (hasServerNav) {")
  })
})

describe('服务端读取：standalone 部署布局（cwd=/app，public 在 apps/web/public）', () => {
  it('cwd 下只有 apps/web/public/drama-media.json 时仍读到首张海报', async () => {
    // 生产 standalone 镜像 WORKDIR=/app、public 拷到 apps/web/public
    // （docker/Dockerfile.web.slim），候选路径缺这一档时首张海报恒为 null，
    // 首页 SSR 无海报、LCP 退化为客户端 fetch 后才出图（2026-12-16 线上实测）。
    const root = mkdtempSync(join(tmpdir(), 'cinema-standalone-'))
    const prevCwd = process.cwd()
    try {
      const pub = join(root, 'apps', 'web', 'public')
      mkdirSync(pub, { recursive: true })
      writeFileSync(
        join(pub, 'drama-media.json'),
        JSON.stringify({
          posters: [
            { key: 'poster-standalone', title: '独立部署海报', width: 440, height: 784, data: 'data:image/webp;base64,AAAA' },
          ],
        }),
      )
      process.chdir(root)
      vi.resetModules()
      const fresh = await import('../src/lib/server/cinema-media')
      const poster = await fresh.getFirstDramaPoster()
      expect(poster?.key).toBe('poster-standalone')
    } finally {
      process.chdir(prevCwd)
      rmSync(root, { recursive: true, force: true })
    }
  })
})
