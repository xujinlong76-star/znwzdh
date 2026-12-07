/**
 * NavHub Service Worker。
 *
 * 开发环境与本地回环保护：
 *  如果在 localhost 或 127.0.0.1 下运行，立即自毁并清空缓存，绝不干扰开发与热重载。
 *
 * 缓存分工（Wave 1 §5.3）：
 *  - STATIC_CACHE：构建产物与静态资源（/_next/static/、/brand-icons/、/icons/、
 *    /fonts/、/assets/、manifest），stale-while-revalidate。
 *  - PAGES_CACHE：导航页面（SHELL 预缓存 + 访问过的页面），network-first，
 *    上限 50 页，超限按最久未访问驱逐（SHELL 页受保护不驱逐）。
 *
 * 版本失效取舍：仓库没有把构建期 BUILD_ID 注入 public/ 静态文件的现成机制
 * （public/sw.js 原样下发，.next/BUILD_ID 在 SW 内不可达），故用 SW_VERSION
 * 命名缓存 + activate 清理非当前缓存做等价失效：改 SW 逻辑或 SHELL 清单时
 * 必须 bump SW_VERSION，旧缓存（含历史单缓存 navhub-v6）在激活时全删，
 * 不会新旧混杂。/_next/static/ 是内容哈希 URL，页面 network-first 在线
 * 永远拿新 HTML + 新哈希资源，未 bump 的部署也不会串版。
 */
if (self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1') {
  self.addEventListener('install', () => {
    self.skipWaiting()
  })
  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches.keys()
        .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        .then(() => self.registration.unregister())
    )
  })
  // 本地开发直接放行，不做任何 fetch 拦截
} else {
  const SW_VERSION = 'v7'
  const STATIC_CACHE = `navhub-static-${SW_VERSION}`
  const PAGES_CACHE = `navhub-pages-${SW_VERSION}`
  const CURRENT_CACHES = [STATIC_CACHE, PAGES_CACHE]
  const PAGES_CACHE_LIMIT = 50
  const SHELL = [
    '/',
    '/offline',
    '/favorites',
    '/me',
    '/algorithms',
    '/videos',
    '/scenes',
    '/hot',
    '/tags',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/manifest.webmanifest'
  ]
  // SHELL 里无扩展名的是 HTML 页（进 PAGES_CACHE），图标与 manifest 是静态资源（进 STATIC_CACHE）
  const SHELL_PAGES = SHELL.filter((entry) => !/\/[^/]*\.[^/]+$/.test(entry))
  const SHELL_ASSETS = SHELL.filter((entry) => /\/[^/]*\.[^/]+$/.test(entry))
  const PROTECTED_PAGE_URLS = new Set(SHELL_PAGES.map((entry) => new URL(entry, self.location.origin).href))

  // 预缓存各离线壳页面引用的构建产物与品牌图标：SHELL 只抓 HTML 不会带
  // _next/static 与 /brand-icons/，首次离线打开时会白屏/缺图标，因此在安装
  // 阶段顺手把脚本、样式与图标收进 STATIC_CACHE。
  // 直接读预缓存刚写入的 HTML（cache.match），不再对同一批页面发第二遍
  // 网络请求；单页失败（离线安装 / 某页 404 未入缓存）只跳过该页。
  async function precacheOfflineAssets(pagesCache, staticCache) {
    await Promise.allSettled(SHELL_PAGES.map(async (page) => {
      try {
        const hit = await pagesCache.match(page)
        if (!hit) return
        const html = await hit.text()
        const urls = new Set()
        const re = /(?:src|href)="(\/(?:_next\/static|brand-icons)\/[^"]+)"/g
        let match
        while ((match = re.exec(html))) urls.add(match[1])
        await Promise.allSettled([...urls].map((url) => staticCache.add(url)))
      } catch {
        // 单页预缓存失败：跳过该页，其余页面照常
      }
    }))
  }

  // PAGES_CACHE 容量驱逐：总条目超上限时删最久未访问的非 SHELL 页。
  // cache.keys() 按写入顺序返回；putPage 先删后写把刚访问页挪到队尾，
  // 队首即最久未访问。SHELL 页受保护，离线壳不被访问页挤掉。
  async function trimPagesCache(cache) {
    const keys = await cache.keys()
    let excess = keys.length - PAGES_CACHE_LIMIT
    if (excess <= 0) return
    for (const key of keys) {
      if (excess <= 0) break
      if (PROTECTED_PAGE_URLS.has(key.url)) continue
      await cache.delete(key)
      excess -= 1
    }
  }

  // 页面写入串行化：并发导航的 put+trim 若并行跑，trim 读到的 keys 是旧快照，
  // 上限会被突破；用一条 promise 链把写入排队，保证每次 trim 看到最新状态。
  // 单次写入失败（如磁盘满 QuotaExceededError）必须在链内吸收错误，否则
  // pageWriteChain 永久处于 rejected 态导致后续所有页面缓存全部瘫痪。
  let pageWriteChain = Promise.resolve()
  function putPage(req, res) {
    const next = pageWriteChain.then(async () => {
      const cache = await caches.open(PAGES_CACHE)
      await cache.delete(req)
      await cache.put(req, res)
      await trimPagesCache(cache)
    })
    pageWriteChain = next.catch(() => undefined)
    return next
  }

  self.addEventListener('install', (event) => {
    event.waitUntil(
      (async () => {
        const pagesCache = await caches.open(PAGES_CACHE)
        const staticCache = await caches.open(STATIC_CACHE)
        // 逐项预缓存而非 addAll：addAll 任一请求失败（某页 5xx / 离线安装）
        // 会整批拒绝、离线壳全空；逐项 allSettled 让失败只丢该项，
        // 其余页面照常入缓存，安装期每页仍只发一遍网络请求。
        await Promise.allSettled(SHELL_PAGES.map((page) => pagesCache.add(page)))
        await Promise.allSettled(SHELL_ASSETS.map((asset) => staticCache.add(asset)))
        await precacheOfflineAssets(pagesCache, staticCache)
      })()
        .then(() => self.skipWaiting())
        .catch((err) => console.warn('[sw] 预缓存失败：', err))
    )
  })

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => !CURRENT_CACHES.includes(k)).map((k) => caches.delete(k))))
        .then(() => self.clients.claim())
    )
  })

  self.addEventListener('fetch', (event) => {
    const req = event.request
    if (req.method !== 'GET') return
    const url = new URL(req.url)
    if (url.origin !== self.location.origin) return

    // 1. 数据接口与 Next.js RSC 路由载荷：完全直通网络，绝不缓存
    if (url.pathname.startsWith('/api/') || url.searchParams.has('_rsc') || req.headers.get('RSC') === '1') {
      return
    }

    // 2. 导航请求（页面切换）：network-first + 离线回退 /offline，页面只入 PAGES_CACHE
    if (req.mode === 'navigate') {
      event.respondWith(
        fetch(req)
          .then((res) => {
            // 只缓存 200 成功页，避免把 dev 重建期的 404/500 钉进缓存
            if (res && res.ok) {
              event.waitUntil(putPage(req, res.clone()).catch(() => undefined))
            }
            return res
          })
          .catch(() => caches.match(req).then((hit) => {
            if (hit) return hit
            return caches.match('/offline').then((offline) => {
              if (!offline) return offline
              // 已在 /offline 本身：直接返回缓存响应，避免 ?from 自循环
              if (url.pathname === '/offline') return offline
              // 未缓存的站内路由：带上原路径去 /offline，只做展示，不自动跳转
              return Response.redirect(`/offline?from=${encodeURIComponent(url.pathname + url.search)}`, 302)
            })
          }))
      )
      return
    }

    // 3. 静态构建产物与品牌图标：stale-while-revalidate，只入 STATIC_CACHE
    if (
      url.pathname.startsWith('/_next/static/') ||
      url.pathname.startsWith('/brand-icons/') ||
      url.pathname.startsWith('/icons/') ||
      url.pathname.startsWith('/fonts/') ||
      url.pathname.startsWith('/assets/')
    ) {
      event.respondWith(
        caches.open(STATIC_CACHE).then((cache) =>
          cache.match(req).then((hit) => {
            const network = fetch(req)
              .then((res) => {
                if (res && res.status === 200) {
                  const copy = res.clone()
                  event.waitUntil(cache.put(req, copy).catch(() => undefined))
                }
                return res
              })
              .catch(() => hit)
            return hit || network
          })
        )
      )
    }
  })
}
