/**
 * html lang 双档口径（143 合并门 G4）：
 * - nonce 档：proxy 无条件覆写内部头 x-navhub-html-lang，根布局读头在
 *   SSR 首字节直出 <html lang="en">（/en 与 /en/*），本预绘脚本与之幂等。
 * - 非 nonce 档：根布局不读头、SSR 首字节为 zh-CN，靠本预绘脚本在水合前、
 *   样式表之前同步把 documentElement.lang 改 en 作兜底，读屏/翻译按英文处理。
 * SPA 导航后的 DOM lang 由 components/html-lang-sync 同步（根布局不重渲染）。
 *
 * 此前脚本内联在 /en 页且未登记 CSP 哈希，enforce 档 script-src 拦截后
 * DOM lang 实际仍 zh-CN（部署 #340 回读 ISSUES）。现收敛为 lib 常量由
 * 根布局注入，哈希登记在 csp-script-hashes.ts，改字符串须同步哈希。
 */
export const HTML_LANG_PREPAINT_SCRIPT =
  "if(location.pathname==='/en'||location.pathname.indexOf('/en/')===0)document.documentElement.lang='en'"

/** proxy → 根布局的内部请求头（仅 nonce 档读取，proxy 无条件覆写防客户端伪造）。 */
export const HTML_LANG_HEADER = 'x-navhub-html-lang'

/** 路由 → `<html lang>`：只认精确 `/en` 或 `/en/*`，其余一律 `zh-CN`。 */
export function resolveHtmlLangForPath(pathname: string): 'zh-CN' | 'en' {
  return pathname === '/en' || pathname.startsWith('/en/') ? 'en' : 'zh-CN'
}

/** 内部请求头值严格收敛：只接受精确 `'en'`，其余一律回落 `'zh-CN'`。 */
export function resolveHtmlLangHeader(value: string | null | undefined): 'zh-CN' | 'en' {
  return value === 'en' ? 'en' : 'zh-CN'
}
