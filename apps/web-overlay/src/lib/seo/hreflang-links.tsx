/**
 * 双向 hreflang 显式 link（2026-12-23 全测修复）：metadata alternates.languages
 * 在生产 HTML 未渲染（首页与 /en 均 0 条），改走与 RSS 自动发现同一先例——
 * 显式 <link> 由 React 提升到 head，不依赖 metadata 合并。绝对 URL 写死规范域，
 * 与 canonical 口径一致（www 为规范域，apex 301 到 www）。
 */
export function HreflangLinks() {
  return (
    <>
      <link rel="alternate" hrefLang="zh-CN" href="https://www.58q8.com/" />
      <link rel="alternate" hrefLang="en" href="https://www.58q8.com/en" />
      <link rel="alternate" hrefLang="x-default" href="https://www.58q8.com/" />
    </>
  )
}
