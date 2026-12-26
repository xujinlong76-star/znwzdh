/**
 * 百度自动推送门控（#1414 引入 push.js 后的隐私收口）。
 *
 * push.js 会把完整 window.location.href（含查询串）+ referrer 以图片信标
 * 发往百度收录队列。根布局全站加载时，noindex/私有页（/admin、/auth、
 * /me、/search?q= 等）的 URL 与搜索词会被主动外发——与 robots/noindex
 * 口径自相矛盾。故改为门控加载：命中任一条件就不加载 push.js：
 *  - 页面 robots meta 含 noindex；
 *  - 私有/功能前缀路径；
 *  - 带查询串或 hash（可能含搜索词、callbackUrl、token 等）。
 * 公开无参页面照常推送，不占百度 API 配额的收益不变。
 */
export const BAIDU_AUTO_PUSH_SRC = 'https://zz.bdstatic.com/linksubmit/push.js'

export const BAIDU_AUTO_PUSH_PRIVATE_PREFIXES = ['/admin', '/auth', '/me', '/search', '/api'] as const

export function shouldLoadBaiduAutoPush(input: {
  pathname: string
  search: string
  hash: string
  robotsContent: string | null
}): boolean {
  if (input.robotsContent && /noindex/i.test(input.robotsContent)) return false
  if (input.search || input.hash) return false
  const pathname = input.pathname || '/'
  return !BAIDU_AUTO_PUSH_PRIVATE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + '/'),
  )
}

/**
 * 内联门控加载脚本（根布局以 nonce 注入，lazyOnload）。
 * 前缀表与 shouldLoadBaiduAutoPush 同源生成，防两处口径漂移。
 */
export const BAIDU_AUTO_PUSH_SCRIPT = `(function () {
  try {
    var robots = document.querySelector('meta[name="robots"]');
    if (robots && /noindex/i.test(robots.getAttribute('content') || '')) return;
    if (window.location.search || window.location.hash) return;
    var pathname = window.location.pathname || '/';
    var prefixes = ${JSON.stringify(BAIDU_AUTO_PUSH_PRIVATE_PREFIXES)};
    for (var i = 0; i < prefixes.length; i++) {
      if (pathname === prefixes[i] || pathname.indexOf(prefixes[i] + '/') === 0) return;
    }
    var s = document.createElement('script');
    s.src = ${JSON.stringify(BAIDU_AUTO_PUSH_SRC)};
    s.async = true;
    document.head.appendChild(s);
  } catch (e) {}
})();`
