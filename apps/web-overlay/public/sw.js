/**
 * NavHub Service Worker。
 *
 * 开发环境与本地回环保护：
 *  如果在 localhost 或 127.0.0.1 下运行，立即自毁并清空缓存，绝不干扰开发与热重载。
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
  const CACHE = 'navhub-v8'
  const SHELL = [
    '/',
    '/offline',
    '/favorites',
    '/me',
    '/videos',
    '/scenes',
    '/hot',
    '/tags',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/manifest.webmanifest'
  ]

  // 导航运行时缓存白名单：只缓存离线壳路由的 HTML。/admin、/auth、/me/* 子页等
  // 登录态页面与带 token 的 URL（重置密码/验证邮箱链接）绝不入 Cache Storage——
  // Cache.put 不看响应 Cache-Control，登出也不清 Cache Storage，写进去就会在
  // 共享设备上被下一位使用者离线回放。缓存名升 v8 后 activate 会删旧缓存，
  // 存量登录态页一并清掉。
  const SHELL_ROUTES = new Set(SHELL.filter((entry) => !/\/[^/]*\.[^/]+$/.test(entry)))
  const SENSITIVE_PARAMS = ['token', 'code', 'password', 'secret']
  function isShellRoute(pathname) {
    const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
    return SHELL_ROUTES.has(normalized)
  }
  function isCacheableNavigation(url, res) {
    if (!isShellRoute(url.pathname)) return false
    if (SENSITIVE_PARAMS.some((name) => url.searchParams.has(name))) return false
    const cacheControl = (res.headers.get('cache-control') || '').toLowerCase()
    if (cacheControl.includes('no-store') || cacheControl.includes('private')) return false
    return true
  }

  // 预缓存各离线壳页面引用的构建产物：SHELL 只抓 HTML 不会带 _next/static，
  // 首次离线打开时会白屏，因此在安装阶段顺手把脚本/样式收进缓存。
  // 循环解析 SHELL 里每个 HTML 页面（图标与 manifest 不是 HTML，不解析），
  // 单页失败（离线安装 / 某页 404）只跳过该页，不阻断其余页面。
  async function precacheOfflineAssets(cache) {
    const pages = SHELL.filter((entry) => !/\/[^/]*\.[^/]+$/.test(entry))
    await Promise.allSettled(pages.map(async (page) => {
      try {
        const res = await fetch(page, { cache: 'no-store' })
        if (!res.ok) return
        const html = await res.text()
        const urls = new Set()
        const re = /(?:src|href)="(\/_next\/static\/[^"]+)"/g
        let match
        while ((match = re.exec(html))) urls.add(match[1])
        await Promise.allSettled([...urls].map((url) => cache.add(url)))
      } catch {
        // 单页预缓存失败：跳过该页，其余页面照常
      }
    }))
  }

  self.addEventListener('install', (event) => {
    event.waitUntil(
      caches.open(CACHE)
        .then(async (cache) => {
          // 不用 cache.addAll：它全有全无，部署瞬间任一壳页 404/5xx 都会让
          // 整批预缓存失败、新 SW 迟迟不能接管，旧壳与旧 chunk 继续服役。
          await Promise.allSettled(SHELL.map((url) => cache.add(url)))
          await precacheOfflineAssets(cache)
        })
        .then(() => self.skipWaiting())
        .catch((err) => console.warn('[sw] 预缓存失败：', err))
    )
  })

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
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

    // 2. 导航请求（页面切换）：network-first + 离线回退 /offline
    if (req.mode === 'navigate') {
      event.respondWith(
        fetch(req)
          .then(async (res) => {
            // 只缓存 200 成功页，避免把 dev 重建期的 404/500 钉进缓存
            if (res && res.ok) {
              if (isCacheableNavigation(url, res)) {
                const copy = res.clone()
                caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined)
              }
              return res
            }
            // 部署/上游抖动返回 5xx 时优先给已缓存的同页壳；404 是真不存在，
            // 不能拿离线壳掩盖。无同页缓存才退到 /offline。
            if (res && res.status >= 500) {
              const hit = isShellRoute(url.pathname) ? await caches.match(req) : undefined
              if (hit) return hit
              const offline = await caches.match('/offline')
              if (offline && url.pathname !== '/offline') {
                return Response.redirect(`/offline?from=${encodeURIComponent(url.pathname)}`, 302)
              }
              if (offline) return offline
            }
            return res
          })
          .catch(() => (isShellRoute(url.pathname) ? caches.match(req) : Promise.resolve(undefined)).then((hit) => {
            if (hit) return hit
            return caches.match('/offline').then((offline) => {
              if (!offline) return offline
              // 已在 /offline 本身：直接返回缓存响应，避免 ?from 自循环
              if (url.pathname === '/offline') return offline
              // 未缓存的站内路由：带上原路径去 /offline，只做展示，不自动跳转
              return Response.redirect(`/offline?from=${encodeURIComponent(url.pathname)}`, 302)
            })
          }))
      )
      return
    }

    // 3. 静态构建产物（_next/static、图片、字体）：stale-while-revalidate
    if (
      url.pathname.startsWith('/_next/static/') ||
      url.pathname.startsWith('/icons/') ||
      url.pathname.startsWith('/fonts/') ||
      url.pathname.startsWith('/assets/')
    ) {
      event.respondWith(
        caches.match(req).then((hit) => {
          const network = fetch(req)
            .then((res) => {
              if (res && res.status === 200) {
                const copy = res.clone()
                caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined)
              }
              return res
            })
            .catch(() => hit)
          return hit || network
        })
      )
    }
  })
}
