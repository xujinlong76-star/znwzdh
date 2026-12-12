/**
 * 客户端读取本页 CSP nonce（layout 在 nonce 档下渲染
 * <meta name="csp-nonce" content="…">）。
 *
 * 用途：srcdoc 沙盒（video-code-sandbox / video-opaque-sandbox）的内联
 * 脚本需要与父页策略匹配的 nonce 才能在 nonce 档 enforce 下运行——
 * srcdoc 文档继承父页 CSP，沙盒的隔离边界是 iframe sandbox 属性
 * （opaque origin），nonce 在此只满足策略继承，不授予任何源权限。
 * 非 nonce 档下 meta 不存在，返回 undefined，沙盒行为与改造前一致。
 */
export function readCspNonceFromMeta(): string | undefined {
  if (typeof document === 'undefined') return undefined
  const value = document.querySelector('meta[name="csp-nonce"]')?.getAttribute('content')
  return value && value.length > 0 ? value : undefined
}



/** 给 srcdoc HTML 里的 <script> 注入 nonce（已有 nonce 的不动）。 */
export function injectNonceIntoSrcDoc(html: string, nonce: string | undefined): string {
  if (!nonce) return html
  return html.replace(/<script(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`)
}
