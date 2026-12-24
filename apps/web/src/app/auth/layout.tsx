import type { Metadata } from 'next'

/**
 * /auth/* 的共享布局。
 *
 * 注册 / 验证 / 忘记密码 / 重置密码都是客户端组件（需要交互与 fetch），
 * 无法导出 metadata，标题由各自子层的 server layout 提供（只写页面名，
 * 站点名由根 layout 的 title.template 统一追加）。
 *
 * 本层**刻意不定义 title**：中间层一旦定义字符串 title，根模板向孙级
 * 的传递即被截断（tags/layout.tsx 头注释有 2026-10-21 实测），五张
 * auth 页的 <title> 会只剩光杆页面名、拿不到品牌后缀。本层只留
 * description 与 robots，给未来新增子路由兜底 noindex。
 */
// 自愈周期（ISR 3600s）：本页是静态外壳（数据都在客户端）。缺 NAVHUB_SITE_URL 的
// 构建会把 http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示「给它 revalidate」
// 补一份自愈周期即可。生产配置了 NAVHUB_SITE_URL 时地址本就正确，行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export const metadata: Metadata = {
  description: '账号',
  robots: { index: false, follow: true },
}

/**
 * 认证页布局：直接渲染子内容。
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
