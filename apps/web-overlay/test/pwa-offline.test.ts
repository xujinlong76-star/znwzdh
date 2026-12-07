import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { describe, expect, it } from "vitest"

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p))
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel)
  return readFileSync(hit, "utf8")
}

describe("PWA: 安装引导接线", () => {
  it("根布局挂载 InstallPrompt", () => {
    const layout = overlaySource("src/app/layout.tsx")
    // 首屏瘦身 Step 5 起走客户端挂载壳（ssr:false 动态加载），挂载点不变
    expect(layout).toContain("InstallPrompt,")
    expect(layout).toContain("from '@/components/shell-background'")
    expect(layout).toContain("<InstallPrompt />")
    expect(overlaySource("src/components/shell-background.tsx")).toContain(
      "import('@/components/install-prompt')",
    )
  })

  it("安装引导只监听浏览器安装事件并复用纯判定", () => {
    const src = overlaySource("src/components/install-prompt.tsx")
    expect(src).toContain('window.addEventListener("beforeinstallprompt", onPrompt)')
    expect(src).toContain('window.addEventListener("appinstalled", onInstalled)')
    expect(src).toContain("shouldOfferInstall(")
  })
})

describe("PWA: 离线阅读接线", () => {
  it("Service Worker 预缓存 /offline 并带构建产物", () => {
    const sw = overlaySource("public/sw.js")
    expect(sw).toContain("'/offline'")
    expect(sw).toContain("precacheOfflineAssets")
    // §5.3：单缓存 navhub-v6 拆为版本化双缓存（页面/静态），旧名只许出现在
    // 「历史单缓存」的注释说明里，不许再作缓存名使用
    expect(sw).toContain("navhub-static-${SW_VERSION}")
    expect(sw).toContain("navhub-pages-${SW_VERSION}")
    expect(sw).not.toContain("const CACHE = 'navhub-v6'")
    expect(sw).not.toContain("navhub-v5")
  })

  it("SW v7 的 SHELL 覆盖 9 条 HTML 路由（不含 /search、不含 /me/* 子页）", () => {
    const sw = overlaySource("public/sw.js")
    const shellBlock = sw.match(/const SHELL = \[([\s\S]*?)\]/)
    expect(shellBlock).not.toBeNull()
    const shell = shellBlock![1]
    for (const route of ["'/'", "'/offline'", "'/favorites'", "'/me'", "'/algorithms'", "'/videos'", "'/scenes'", "'/hot'", "'/tags'"]) {
      expect(shell).toContain(route)
    }
    expect(shell).not.toContain("'/search'")
    expect(shell).not.toContain("'/me/history'")
    expect(shell).not.toContain("'/me/data'")
    // 图标与 manifest 行保留
    expect(shell).toContain("'/icons/icon-192.png'")
    expect(shell).toContain("'/manifest.webmanifest'")
  })

  it("precache 循环解析 SHELL 里每个 HTML 的 _next/static，单页失败跳过", () => {
    const sw = overlaySource("public/sw.js")
    expect(sw).toContain("SHELL.filter")
    expect(sw).toContain("_next/static")
    expect(sw).toContain("Promise.allSettled")
    // §5.3：precache 改读预缓存已写入的 HTML，安装期零重复请求——
    // 不许再对 SHELL 页面发 no-store 第二遍抓取
    expect(sw).toContain("pagesCache.match(page)")
    // 预缓存逐项 allSettled：单页 5xx 不许整批拒绝（addAll 原子拒绝会让离线壳全空）
    expect(sw).not.toContain(".addAll(")
    expect(sw).not.toContain("cache: 'no-store'")
    // 品牌图标随 precache 一并收进静态缓存，离线首页不缺图
    expect(sw).toContain("brand-icons")
  })

  it("导航失败回退 /offline（不是 /），并带上 ?from=<原路径> 只做展示", () => {
    const sw = overlaySource("public/sw.js")
    expect(sw).toContain("caches.match('/offline')")
    expect(sw).not.toContain("caches.match('/')")
    expect(sw).toContain("Response.redirect")
    expect(sw).toContain("?from=")
    expect(sw).toContain("encodeURIComponent")
  })

  it("红线不动：localhost 自毁、/api/ 与 RSC 直通、只缓存 200、SWR 只给静态产物", () => {
    const sw = overlaySource("public/sw.js")
    expect(sw).toContain("localhost")
    expect(sw).toContain("registration.unregister()")
    expect(sw).toContain("startsWith('/api/')")
    expect(sw).toContain("'_rsc'")
    expect(sw).toContain("res.ok")
    expect(sw).toContain("skipWaiting")
    expect(sw).toContain("clients.claim()")
    expect(sw).toContain("startsWith('/_next/static/')")
    expect(sw).toContain("startsWith('/icons/')")
    // §5.3：静态规则补 /brand-icons/（全站站点图标都在此路径下，离线不许缺图）
    expect(sw).toContain("startsWith('/brand-icons/')")
    // §5.3：页面缓存有界（50 页上限 + 驱逐），不再无上限 put
    expect(sw).toContain("PAGES_CACHE_LIMIT = 50")
    expect(sw).toContain("trimPagesCache")
  })

  it("overlay 与 apps/web 镜像的 sw.js 一致", () => {
    const overlaySw = overlaySource("public/sw.js")
    const mirrorPath = resolve(HERE, "..", "public", "sw.js")
    if (existsSync(mirrorPath)) {
      expect(readFileSync(mirrorPath, "utf8")).toBe(overlaySw)
    }
  })

  it("离线提示可以跳到离线阅读页", () => {
    expect(overlaySource("src/components/offline-banner.tsx")).toContain('href="/offline"')
  })

  it("普通点击卡片会记录最近访问，多选点击不记录", () => {
    // 点击与离线记录已收进共享 controller；NavigationCard 三档均复用该处理器。
    const src = overlaySource("src/components/site-item-shell.tsx")
    const card = overlaySource("src/components/navigation-card.tsx")
    const idx = src.indexOf("const handleLinkClick")
    expect(idx).toBeGreaterThan(-1)
    const body = src.slice(idx, src.indexOf("const handleDetailClick", idx))
    const guard = body.indexOf("if (!selectable) {")
    const record = body.indexOf("recordOfflineVisit(")
    const prevent = body.indexOf("preventDefault", guard)
    expect(guard).toBeGreaterThan(-1)
    expect(record).toBeGreaterThan(guard)
    expect(prevent).toBeGreaterThan(record)
    /**
     * 2026-11-28（W32）：原断言要求 controller 形态 = 2、裸 handleLinkClick = 2，
     * 这是「迁移进行中」的历史快照。迁移完成后四个渲染档全部改走共享 controller
     * （实测：bento :651、compact :791、rich :1000、standard :1278），裸形态 0 处。
     * 断言要守的行为是「每个可点入口都经共享处理器，没有档位绕开 controller」，
     * 因此改成：四档各接一次 + 裸处理器必须为 0（绕开 controller 就红）。
     */
    expect((card.match(/onClick=\{controller\.handleLinkClick\}|onClick: controller\.handleLinkClick,/g) ?? []).length).toBe(4)
    // 裸 handleLinkClick 若回潮，说明有档位绕开了「多选不记录」的共享判定
    expect((card.match(/onClick=\{handleLinkClick\}|onClick: handleLinkClick,/g) ?? []).length).toBe(0)
  })
})

/**
 * §5.3 行为级验收：node:vm 真加载 sw.js，假 CacheStorage + 计数 fetch。
 * 守三件事：安装期 SHELL 页只请求一遍（precache 读缓存不重抓）、
 * /brand-icons/ 进静态缓存、页面缓存 50 页上限驱逐最久未访问且 SHELL 不被挤掉。
 */
describe("PWA: SW 行为（§5.3）", () => {
  const ORIGIN = "https://example.com"
  const SHELL_PAGES = ["/", "/offline", "/favorites", "/me", "/algorithms", "/videos", "/scenes", "/hot", "/tags"]

  function createSwEnv(failPaths: ReadonlySet<string> = new Set()) {
    const fetchCounts = new Map<string, number>()
    const stores = new Map<string, Map<string, Response>>()
    const handlers: Record<string, (ev: unknown) => void> = {}
    const keyOf = (req: string | { url: string }) =>
      typeof req === "string" ? new URL(req, ORIGIN).href : req.url

    async function envFetch(input: string | { url: string }): Promise<Response> {
      const url = typeof input === "string" ? new URL(input, ORIGIN).href : input.url
      fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1)
      const path = new URL(url).pathname
      if (failPaths.has(path)) return new Response("boom", { status: 500 })
      if (path.startsWith("/_next/static/")) return new Response("/*chunk*/", { status: 200 })
      if (path.startsWith("/brand-icons/")) return new Response("PNG", { status: 200 })
      if (path.startsWith("/icons/") || path.endsWith(".webmanifest")) return new Response("asset", { status: 200 })
      return new Response(
        '<html><script src="/_next/static/chunks/app.js"></script><img src="/brand-icons/github.png"></html>',
        { status: 200, headers: { "content-type": "text/html" } },
      )
    }

    function makeCache(name: string) {
      if (!stores.has(name)) stores.set(name, new Map())
      const store = stores.get(name)!
      return {
        async addAll(urls: string[]) { for (const u of urls) await this.add(u) },
        async add(req: string | { url: string }) {
          const res = await envFetch(req)
          if (!res.ok) throw new Error("add failed")
          store.set(keyOf(req), res.clone())
        },
        async put(req: string | { url: string }, res: Response) { store.set(keyOf(req), res.clone()) },
        async match(req: string | { url: string }) { const hit = store.get(keyOf(req)); return hit ? hit.clone() : undefined },
        async keys() { return [...store.keys()].map((url) => ({ url })) },
        async delete(req: string | { url: string }) { return store.delete(keyOf(req)) },
      }
    }

    const caches = {
      async open(name: string) { return makeCache(name) },
      async match(req: string | { url: string }) {
        for (const name of stores.keys()) {
          const hit = await makeCache(name).match(req)
          if (hit) return hit
        }
        return undefined
      },
      async keys() { return [...stores.keys()] },
      async delete(name: string) { return stores.delete(name) },
    }

    const self = {
      location: { hostname: "example.com", origin: ORIGIN },
      addEventListener(type: string, fn: (ev: unknown) => void) { handlers[type] = fn },
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
      registration: { unregister: () => Promise.resolve(true) },
    }
    const sandbox: Record<string, unknown> = { self, caches, fetch: envFetch, URL, Response, console }
    sandbox.globalThis = sandbox
    vm.createContext(sandbox)
    vm.runInContext(overlaySource("public/sw.js"), sandbox)

    async function dispatch(type: string, event: Record<string, unknown> = {}) {
      const waits: Promise<unknown>[] = []
      const ev = {
        ...event,
        waitUntil(p: Promise<unknown>) { waits.push(Promise.resolve(p)) },
        respondWith(p: Promise<unknown>) { (ev as Record<string, unknown>)._response = Promise.resolve(p) },
      }
      handlers[type](ev)
      const out = ev as Record<string, unknown> & { _response?: Promise<Response> }
      // waitUntil 可能在 respondWith 的 promise 链里才注册：先等响应落定，
      // 再把期间注册的 waitUntil 全部等完（与浏览器延长 SW 生命周期的语义一致）
      if (out._response) await out._response.catch(() => undefined)
      while (waits.length > 0) await Promise.all(waits.splice(0))
      return out
    }
    const navRequest = (path: string) => ({
      method: "GET", url: ORIGIN + path, mode: "navigate", headers: new Headers(), clone() { return this },
    })
    const staticRequest = (path: string) => ({
      method: "GET", url: ORIGIN + path, mode: "cors", headers: new Headers(), clone() { return this },
    })
    return { dispatch, fetchCounts, stores, navRequest, staticRequest }
  }

  it("安装期 SHELL 页只请求一遍，precache 读缓存收构建产物与品牌图标", async () => {
    const env = createSwEnv()
    await env.dispatch("install")
    for (const page of SHELL_PAGES) {
      expect(env.fetchCounts.get(ORIGIN + page) ?? 0, page).toBe(1)
    }
    const pages = env.stores.get("navhub-pages-v7")
    const statik = env.stores.get("navhub-static-v7")
    expect(pages?.size).toBe(9)
    expect([...(statik?.keys() ?? [])].some((u) => u.includes("/_next/static/chunks/app.js"))).toBe(true)
    expect([...(statik?.keys() ?? [])].some((u) => u.includes("/brand-icons/github.png"))).toBe(true)
    expect([...(statik?.keys() ?? [])].some((u) => u.includes("/manifest.webmanifest"))).toBe(true)
  })

  it("安装期单页 5xx 只丢该页，其余离线壳照常预缓存（逐项 allSettled，非 addAll 整批拒绝）", async () => {
    const env = createSwEnv(new Set(["/hot"]))
    await env.dispatch("install")
    const pages = env.stores.get("navhub-pages-v7")
    expect(pages?.size).toBe(8)
    expect(pages?.has(ORIGIN + "/hot")).toBe(false)
    expect(pages?.has(ORIGIN + "/offline")).toBe(true)
    expect([...(env.stores.get("navhub-static-v7")?.keys() ?? [])].some((u) => u.includes("/brand-icons/github.png"))).toBe(true)
    for (const page of SHELL_PAGES) {
      expect(env.fetchCounts.get(ORIGIN + page) ?? 0, page).toBe(1)
    }
  })

  it("/brand-icons/ 运行时走静态缓存，不进页面缓存", async () => {
    const env = createSwEnv()
    await env.dispatch("install")
    const ev = await env.dispatch("fetch", { request: env.staticRequest("/brand-icons/other.png") })
    const res = await ev._response
    expect(res?.status).toBe(200)
    expect([...(env.stores.get("navhub-static-v7")?.keys() ?? [])].some((u) => u.includes("/brand-icons/other.png"))).toBe(true)
    expect([...(env.stores.get("navhub-pages-v7")?.keys() ?? [])].some((u) => u.includes("/brand-icons/"))).toBe(false)
  })

  it("页面缓存上限 50：超限驱逐最久未访问，SHELL 页不被挤掉，复访刷新新旧", async () => {
    const env = createSwEnv()
    await env.dispatch("install")
    for (let i = 0; i < 55; i++) {
      const ev = await env.dispatch("fetch", { request: env.navRequest("/site/" + i) })
      await ev._response
    }
    const pages = env.stores.get("navhub-pages-v7")!
    expect(pages.size).toBe(50)
    expect(pages.has(ORIGIN + "/")).toBe(true)
    expect(pages.has(ORIGIN + "/offline")).toBe(true)
    expect(pages.has(ORIGIN + "/site/13")).toBe(false)
    expect(pages.has(ORIGIN + "/site/14")).toBe(true)
    expect(pages.has(ORIGIN + "/site/54")).toBe(true)
    // 复访 /site/14 把它挪到队尾，下一次驱逐先走 /site/15 而不是它
    const again = await env.dispatch("fetch", { request: env.navRequest("/site/14") })
    await again._response
    const fresh = await env.dispatch("fetch", { request: env.navRequest("/site/55") })
    await fresh._response
    expect(pages.size).toBe(50)
    expect(pages.has(ORIGIN + "/site/14")).toBe(true)
    expect(pages.has(ORIGIN + "/site/15")).toBe(false)
    expect(pages.has(ORIGIN + "/site/55")).toBe(true)
  })

  it("activate 清理旧版缓存（含历史单缓存 navhub-v6），当前双缓存保留", async () => {
    const env = createSwEnv()
    await env.dispatch("install")
    env.stores.set("navhub-v6", new Map([[ORIGIN + "/", new Response("old")]]))
    env.stores.set("navhub-static-v6", new Map())
    await env.dispatch("activate")
    expect(env.stores.has("navhub-v6")).toBe(false)
    expect(env.stores.has("navhub-static-v6")).toBe(false)
    expect(env.stores.has("navhub-pages-v7")).toBe(true)
    expect(env.stores.has("navhub-static-v7")).toBe(true)
  })
})
