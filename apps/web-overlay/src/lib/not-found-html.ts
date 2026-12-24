import { RECOVERY_LINKS } from '@/lib/recovery-links'

/**
 * proxy 存在性闸的真 404 响应体（A-03 v2）。
 *
 * 为什么不用 rewrite 到 /not-found-page 路由：Cache Components 下该路由
 * 的 PPR 静态壳会先流式刷出 200，rewrite 的 status 404 只在新鲜渲染时
 * 生效，壳/路由缓存命中后退化回 200（2026-12-11 build11/build12 冷
 * 矩阵实测：x-nextjs-prerender: 1 → 200）。proxy 直接回 404 响应体
 * 没有壳、没有缓存交互，状态码恒定。
 *
 * 响应体是自包含 HTML（无外部资源依赖）：搜索走 /search 的 GET 表单
 * （无 JS 也能用），恢复链接与框架 404 页共用 lib/recovery-links 数据。
 * 框架级 404（未匹配路由、页面级 notFound 兜底）仍走 app/not-found.tsx
 * 的完整视图；这里只承担闸判定出的详情页真 404。
 */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 构建真 404 的完整 HTML 文档；missingPath 为未找到的站内路径 */
export function notFoundHtml(missingPath: string): string {
  const path = escapeHtml(missingPath)
  const links = RECOVERY_LINKS.map(
    (link) =>
      `<li><a href="${escapeHtml(link.href)}"><strong>${escapeHtml(link.label)}</strong><span>${escapeHtml(link.description)}</span></a></li>`,
  ).join('')
  const categoryHint = missingPath.startsWith('/category/')
    ? '<p class="hint">分类页只对站点数达标的类目开放：这个分类可能还没积累足够内容、已停用或已合并。可以到「分类总览」按主题换个入口，或直接搜索站点。</p>'
    : ''
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, follow">
<title>页面未找到 · 58q8导航</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: #f6f7f9; color: #171a21; }
  main { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
  .card { max-width: 640px; width: 100%; background: #fff; border: 1px solid #e3e6ec; border-radius: 20px; padding: 28px; box-shadow: 0 12px 32px rgba(20, 24, 40, .08); text-align: center; }
  .badge { display: inline-block; font-size: 12px; font-family: ui-monospace, monospace; padding: 2px 10px; border-radius: 999px; background: #eef2ff; color: #3b5bdb; border: 1px solid #dbe4ff; }
  h1 { font-size: 24px; margin: 12px 0 8px; }
  p { font-size: 13px; color: #5b6472; line-height: 1.7; margin: 6px 0; }
  code { background: #f1f3f6; border: 1px solid #e3e6ec; border-radius: 6px; padding: 1px 6px; font-family: ui-monospace, monospace; word-break: break-all; }
  form { display: flex; gap: 8px; margin: 18px 0 6px; }
  input[type="search"] { flex: 1; min-width: 0; height: 42px; border: 1px solid #d5dae3; border-radius: 12px; padding: 0 14px; font-size: 14px; background: #fff; color: inherit; }
  button { height: 42px; border: 0; border-radius: 12px; padding: 0 18px; background: #3b5bdb; color: #fff; font-size: 14px; cursor: pointer; }
  @media (max-width: 767px) { input[type="search"] { font-size: 16px; } }
  ul { list-style: none; margin: 14px 0 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; text-align: left; }
  li a { display: block; border: 1px solid #e3e6ec; border-radius: 12px; padding: 10px 12px; text-decoration: none; color: inherit; }
  li a:hover { border-color: #b9c6f5; background: #f5f7ff; }
  li strong { display: block; font-size: 13px; }
  li span { display: block; font-size: 12px; color: #5b6472; line-height: 1.6; }
  @media (max-width: 560px) { ul { grid-template-columns: 1fr; } }
  @media (prefers-color-scheme: dark) {
    body { background: #0d1017; color: #e8ebf1; }
    .card { background: #151a24; border-color: #262e3f; }
    p, li span { color: #9aa4b5; }
    code { background: #1c2331; border-color: #2a3347; }
    input[type="search"] { background: #10141d; border-color: #2a3347; }
    li a { border-color: #262e3f; }
    li a:hover { background: #182034; border-color: #33406b; }
    .badge { background: #182034; border-color: #2c3a63; color: #91a7ff; }
  }
</style>
</head>
<body>
<main>
  <div class="card">
    <span class="badge">404 NOT FOUND</span>
    <h1>页面未找到</h1>
    <p>你访问的 <code>${path}</code> 不存在或已被移除。</p>
    ${categoryHint}
    <form action="/search" method="get" role="search">
      <input type="search" name="q" placeholder="没找到？直接搜导航…（中文 / 拼音 / 语义）" aria-label="搜索导航">
      <button type="submit">搜索</button>
    </form>
    <ul>${links}</ul>
  </div>
</main>
</body>
</html>`
}
