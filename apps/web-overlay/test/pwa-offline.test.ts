import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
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
    expect(sw).toContain("navhub-v8")
    expect(sw).not.toContain("navhub-v7")
  })

  it("SW v8 的 SHELL 覆盖 8 条 HTML 路由（与 OFFLINE_SHELL_ROUTES 一致，不含已删除的 /algorithms）", () => {
    const sw = overlaySource("public/sw.js")
    const shellBlock = sw.match(/const SHELL = \[([\s\S]*?)\]/)
    expect(shellBlock).not.toBeNull()
    const shell = shellBlock![1]
    for (const route of ["'/'", "'/offline'", "'/favorites'", "'/me'", "'/videos'", "'/scenes'", "'/hot'", "'/tags'"]) {
      expect(shell).toContain(route)
    }
    expect(shell).not.toContain("'/search'")
    // /algorithms 已随算法实验室删除（2026-12-11）：lib 白名单已删，sw.js 不得再预缓存死路由
    expect(shell).not.toContain("'/algorithms'")
    // 精确路由集防漂移：SHELL 里 HTML 路由必须与 lib 白名单逐条一致
    const htmlRoutes = [...shell.matchAll(/'(\/[^']*)'/g)].map((m) => m[1]).filter((p) => !/\.[a-z]+$/.test(p))
    expect(htmlRoutes).toEqual(["/", "/offline", "/favorites", "/me", "/videos", "/scenes", "/hot", "/tags"])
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
    // 壳页预缓存不能全有全无：任一壳页部署瞬间失败不应阻断新 SW 接管。
    expect(sw).toContain("SHELL.map((url) => cache.add(url))")
    expect(sw).not.toContain("cache.addAll(SHELL)")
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
    // 导航 5xx 回退同页缓存/离线壳；404 仍如实返回。
    expect(sw).toContain("res.status >= 500")
    expect(overlaySource("src/components/pwa-register.tsx")).toContain("updateViaCache: 'none'")
    expect(overlaySource("src/components/pwa-register.tsx")).toContain("reg.update()")
    expect(overlaySource("src/lib/offline-shell.ts")).toContain("navhub-v8")
  })


  it("导航运行时缓存只进离线壳白名单，登录态/带令牌页不入 Cache Storage", () => {
    const sw = overlaySource("public/sw.js")
    // 白名单判定 + 敏感参数 + no-store/private 纵深防御都在 put 之前
    expect(sw).toContain("isCacheableNavigation")
    expect(sw).toContain("SHELL_ROUTES")
    expect(sw).toContain("'token'")
    expect(sw).toContain("no-store")
    expect(sw).toContain("private")
    const putAt = sw.indexOf("c.put(req, copy)")
    expect(putAt).toBeGreaterThan(sw.indexOf("isCacheableNavigation(url, res)"))
    // 离线/5xx 回放同页缓存同样只限白名单；?from 只带路径不带 query（防令牌进跳转 URL）
    expect(sw).toContain("isShellRoute(url.pathname) ? await caches.match(req)")
    expect(sw).not.toContain("url.pathname + url.search")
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
