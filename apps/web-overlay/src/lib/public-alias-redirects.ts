/**
 * 公开面别名跳转的运行时判定（proxy 层，渲染前执行）。
 *
 * 为什么不能只靠 next.config.js 的 redirects()：2026-12-13 PR #643
 * 部署宝塔后公网实测，配置里明明有 /plugins、/login、/diy、/categories
 * 的永久跳转，现网却仍回 404，/category/reg-ai-tools 仍回 200（页面级
 * permanentRedirect 被流式壳/缓存冲掉）。配置层跳转依赖构建产物
 * routes-manifest.json，standalone 产物生成或增量同步任一环陈旧，
 * 跳转就静默失效，而文本守卫查不出运行时不生效。
 *
 * 本模块是纯判定函数，由 proxy.ts 在渲染前调用并回真 308；判定随
 * server bundle 一起部署，不依赖 routes-manifest。next.config.js 里的
 * 同名 redirects 保留作双保险，两处口径必须一致（守卫
 * test/public-alias-redirects.test.ts 同时盯两边）。
 *
 * 分类段归一：种子类目 id 是 `reg-{slug}` 形，旧 slug 形经
 * CATEGORY_SLUG_ALIASES 归一（与 category-match 解析层同源），
 * `/category/reg-ai-tools`、`/category/design-creative` 一律 308 到
 * 规范 slug，不留双 200 重复页。uuid 形不在此处理：uuid→slug 需要
 * 查中枢分类表，仍归页面级 permanentRedirect。
 */
import { resolveCategoryAliasRef } from './seo/category-match'

/** 精确别名表：直觉叫法 → 真实路由（与 next.config.js redirects 同口径） */
const EXACT_ALIASES: Record<string, string> = {
  '/plugins': '/marketplace',
  '/login': '/auth/signin',
  // 真实段名就叫 signin，去掉 /auth 前缀是最自然拼法（2026-12-27 公网实测 /signin、/sign-in 均 404）
  '/signin': '/auth/signin',
  '/sign-in': '/auth/signin',
  '/diy': '/custom',
  '/categories': '/category',
  '/register': '/auth/signup',
  '/signup': '/auth/signup',
  '/forgot-password': '/auth/forgot-password',
  '/auth/register': '/auth/signup',
  '/preferences': '/me/settings',
  '/me/favorites': '/favorites',
  '/me/preferences': '/me/settings',
  // 单数/直觉别名（2026-12-18 战略轮次51，现网实测均 404）：规范路由
  // 是复数形（/tags、/collections、/scenes），访客与外链按单数拼 URL
  // 是最自然的叫法；/feed、/rss 是订阅入口的直觉叫法，真实 feed 在
  // /feed.xml。全部一跳 308 到最接近的等价页，不往首页倾倒。
  '/tag': '/tags',
  '/collection': '/collections',
  '/scene': '/scenes',
  '/feed': '/feed.xml',
  '/rss': '/feed.xml',
  // 英文平替直觉别名：规范路由为 /similar，复数/单数拼法一跳 308 收口
  '/alternatives': '/similar',
  '/alternative': '/similar',
}

/** 前缀别名：子路径整体映射（与 next.config.js 的 :path* / :slug 同口径） */
const PREFIX_ALIASES: Array<{ source: string; destination: string }> = [
  { source: '/plugins/', destination: '/marketplace/' },
  { source: '/categories/', destination: '/category/' },
  // 单数前缀：源带尾斜杠，规范复数形（/tags/…）不会误命中
  { source: '/tag/', destination: '/tags/' },
  { source: '/collection/', destination: '/collections/' },
  { source: '/scene/', destination: '/scenes/' },
  { source: '/alternatives/', destination: '/similar/' },
  { source: '/alternative/', destination: '/similar/' },
]

/**
 * 判定 pathname 是否为公开别名，是则返回 308 目标路径，否则 null。
 * 只看 pathname；query 由调用方（proxy）原样保留。
 * @param pathname 请求路径（不含 query）
 * @returns 跳转目标路径；非别名返回 null
 */
export function resolvePublicAliasRedirect(pathname: string): string | null {
  if (!pathname || pathname === '/') return null
  // 尾斜杠形态与裸形态同义（/plugins/ 与 /plugins 一样是别名）
  const normalized =
    pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname

  const exact = Object.hasOwn(EXACT_ALIASES, normalized)
    ? EXACT_ALIASES[normalized]
    : undefined
  if (exact) return exact

  for (const { source, destination } of PREFIX_ALIASES) {
    if (normalized.startsWith(source) && normalized.length > source.length) {
      return destination + normalized.slice(source.length)
    }
  }

  // 分类段归一：/category/{ref} 与 /category/{ref}/p/{n}
  const categoryMatch = /^\/category\/([^/]+)(\/p\/[0-9]+)?$/.exec(normalized)
  if (categoryMatch) {
    const ref = categoryMatch[1]
    const pageSuffix = categoryMatch[2] ?? ''
    // reg-{slug} 是种子类目 id 形；先剥前缀再过旧 slug 别名表
    const bare = ref.startsWith('reg-') && ref.length > 4 ? ref.slice(4) : ref
    const canonical = resolveCategoryAliasRef(bare)
    if (canonical !== ref) return `/category/${canonical}${pageSuffix}`
  }

  return null
}
