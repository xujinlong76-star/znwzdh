/**
 * 用户中心子导航分组匹配（走查 A7，纯函数、无 IO）。
 *
 * 陷阱：'/me' 是所有 /me/* 路径的前缀。C 档给「概览」域加了子项（/me、/me/all、
 * /me/growth）之后，子项匹配若用「精确或前缀」，'/me' 子项会命中 /me/account、
 * /me/history、/me/notifications 等一切 /me/* 页面，把它们全错划进概览组——
 * 顶级胶囊与二级切换带同时亮错分组。根治：'/me' 子项只按精确路径命中，
 * 其余子项保持「精确或子路径」。
 */

export interface UserCenterNavDomain {
  href: string
  label: string
  subItems?: readonly { href: string; label: string }[]
}

/** 某个子入口是否对应当前路径。 */
export function isSubNavActive(subHref: string, pathname: string): boolean {
  if (subHref === '/me') return pathname === '/me'
  return pathname === subHref || pathname.startsWith(subHref + '/')
}

/** 当前路径属于哪个顶级领域；通知中心等独立入口不属于任何领域，返回 undefined。 */
export function findActiveDomain<T extends UserCenterNavDomain>(
  domains: readonly T[],
  pathname: string,
): T | undefined {
  return domains.find((item) => {
    if (pathname === item.href) return true
    if (item.subItems?.some((sub) => isSubNavActive(sub.href, pathname))) return true
    if (item.href !== '/me' && pathname.startsWith(item.href + '/')) return true
    return false
  })
}
