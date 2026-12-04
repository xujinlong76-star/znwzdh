/**
 * 全仓唯一的 HTML 净化入口（R12 / R21）。
 *
 * 规则：任何地方需要把「不可信 HTML」变成可渲染/可导出的 HTML 时，
 * 只允许调这里的函数，不许各自写正则清洗、不许直接 innerHTML / Blob
 * 导出原始 HTML。服务端 apps/api/src/routes/archive.ts 的 sanitizeSnapshotHtml
 * 是第一层（快照落盘前）；这里是第二层（导出为可执行 .html 文件前）。
 *
 * 两层防御（R12 选定方案，依据写在 buildExportableArchiveHtml 上）：
 *   1. DOMPurify 净化（isomorphic-dompurify）：去脚本、去事件处理器、
 *      去 javascript: 等危险 URI、去 iframe/object/embed 等主动内容；
 *   2. CSP meta `default-src 'none'; sandbox`：即使净化被 mXSS 绕过，
 *      导出的文件在浏览器里仍不能联网、不能跑脚本（sandbox 无
 *      allow-scripts）、不能导航——纵深防御的最后一道，不依赖净化器。
 *
 * 注意：DOMPurify 会剥离 <meta>，所以 CSP meta 必须在净化**之后**注入。
 */
import DOMPurify from "isomorphic-dompurify";

/** 净化后的 HTML（去脚本 / 事件处理器 / 危险 URI / 主动内容标签）。 */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    // 主动内容与可执行载体一律禁掉；DOMPurify 默认配置已去掉 on* 事件
    // 处理器与 javascript:/data:text/html 等危险 URI scheme。
    FORBID_TAGS: [
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "meta",
      "link",
      "base",
      "title",
      "noscript",
    ],
    FORBID_ATTR: ["style", "srcset"],
  });
}

/**
 * 把快照 HTML 变成可安全导出的 .html 文件内容。
 *
 * 选定方案依据（R12）：CSP meta 是主保证——零依赖、确定性，不依赖
 * DOMPurify 对 mXSS 的完备性；DOMPurify 是第二层，负责去掉大多数
 * 恶意内容、让导出的文件在任何打开方式下都尽量干净。两者叠加后，
 * 即使净化被未知 mXSS 绕过，文件在浏览器里仍是「无脚本、无联网、
 * 无导航」的沙箱文档。
 *
 * 注入位置：<head> 存在时插到它紧后；否则前置到文档开头。
 * 实测 DOMPurify 返回片段（剥离 <html>/<head>/<body>），所以前置是
 * 常规路径——浏览器打开文件时开头的 <meta> 仍按 head 内容解析，
 * CSP 照样生效；<head> 分支只为万一上游保留 head 的情形兜底。
 * 须在 sanitizeHtml 之后调用——DOMPurify 会剥离 <meta>。
 */
export function buildExportableArchiveHtml(html: string): string {
  const clean = sanitizeHtml(html);
  const csp =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; sandbox">';
  const headMatch = clean.match(/<head[^>]*>/i);
  if (headMatch?.[0]) {
    const idx = clean.indexOf(headMatch[0]) + headMatch[0].length;
    return clean.slice(0, idx) + csp + clean.slice(idx);
  }
  return csp + clean;
}
