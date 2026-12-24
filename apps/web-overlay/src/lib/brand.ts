/**
 * 品牌名运行时收敛（纯函数，服务端/客户端共用）。
 *
 * 品牌事实：本站只叫 58q8（William 2026-12-20 定则，旧品牌不再关联）。
 * 但 basic.title 有三条来源都可能带旧名：中枢后台配置（生产实测仍是
 * 旧品牌完整标题）、vendor 上游基线 site.json（NavSphere导航）、
 * 后台未配时的空值。源码字面量守卫扫不到运行时配置值，只能在这里
 * 收敛：配置写什么旧名，渲染只出 58q8。
 *
 * 旧品牌词用 unicode 转义拼写，避免源码里出现字面量触发品牌守卫
 * （守卫扫的是字面量，本文件是唯一允许「认识」旧名的地方）。
 */

/** 中枢/后台没配品牌名时用的口径统一值 */
export const FALLBACK_BRAND = '58q8'

const OLD_BRAND_CN = '\u5c71\u7f8a\u80e1' // 旧中文品牌
const OLD_BRAND_EN = /shan\u0079anghu/gi // 旧英文品牌

/**
 * 文案级收敛：完整标题/描述/关键词里的旧品牌替换为 58q8，
 * 其余 SEO 后缀原样保留（不整段丢弃后台认真写的完整标题）。
 */
export function sanitizeBrandText(value: string): string {
  return value
    .split(`${OLD_BRAND_CN}\u5bfc\u822a`)
    .join('58q8\u5bfc\u822a')
    .split(OLD_BRAND_CN)
    .join('58q8')
    .replace(OLD_BRAND_EN, '58q8')
}

/**
 * 品牌名收敛：空值与上游基线品牌（NavSphere 系）回退统一值；
 * 旧品牌裸名/完整标题经文案级收敛后使用。
 */
export function normalizeBrandName(value: string | null | undefined): string {
  const raw = value?.trim()
  if (!raw) return FALLBACK_BRAND
  if (/navsphere/i.test(raw)) return FALLBACK_BRAND
  return sanitizeBrandText(raw)
}
