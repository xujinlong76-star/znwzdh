/**
 * 动态页 <title> 的长度口径——纯函数，无 React、无取数。
 *
 * 为什么需要：description 早有 SITE_DESCRIPTION_MAX=160 收口，title 一直没有。
 * 静态字面量标题都很短（route-titles 守卫覆盖），但动态标题直接拼运行时数据：
 * 站点详情拼 DB/采集来的 site.title、相似页拼最长 120 字符的域名参数、
 * 合集/公开页/插件/视频拼用户自填标题——任一超长都会原样进 <title> 与分享卡，
 * 搜索结果里被截断且挤掉后面的分类/品牌后缀（根 layout 还要再拼「 - 站点名」）。
 *
 * 上限 60 字符：种子库 1759 个站名最长 30 字符，正常「站名 · 分类」远低于
 * 上限，只切病态超长；60 字符约等于 SERP 标题展示宽度（≈30 个汉字）。
 */

/** 动态 title 上限（字符数，不含根 layout 追加的「 - 站点名」） */
export const META_TITLE_MAX = 60

/**
 * 收口动态 title：压缩空白（含换行，防用户标题把标签页/分享卡撑成多行），
 * 超上限时截断并以省略号收尾，总长不超过 META_TITLE_MAX。
 * 空输入返回空串，兜底文案由调用方决定（不编造标题）。
 */
export function clampMetaTitle(title: string | null | undefined, max = META_TITLE_MAX): string {
  const t = (title ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  // slice 按 UTF-16 码元切：emoji 等代理对恰落边界时只剩孤高代理，
  // 进 <title>/og:title 后编码成 U+FFFD 乱码，截断后剥掉尾随高代理。
  const cut = t.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')
  return `${cut.trimEnd()}…`
}
