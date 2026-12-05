/**
 * 全仓唯一的 HTML 转义入口（R12 / R21）。
 *
 * 规则：任何地方需要把不可信文本拼进 HTML（导出文件、属性值、文本节点）
 * 时，只调这里的 escapeHtml，不许各自写转义函数。
 *
 * 注意（R2-W4，2026-12-05）：本分支基底是 origin/main @ 0138b35f，R1 修复
 * 分支 fix/security-audit-2026-12-05 上的 DOMPurify 版 sanitize.ts
 *（sanitizeHtml / buildExportableArchiveHtml）不在本基底内，且本树未装
 * isomorphic-dompurify，故这里只落 escapeHtml（实现与
 * favorites-export-import.ts:79 的现成 escapeHtml 逐字同口径，不是新写
 * 的第二份转义）。与 R1 分支合流时，两个 sanitize.ts 需做并集合并
 *（escapeHtml + sanitizeHtml + buildExportableArchiveHtml）。
 */

/** 转义 & < > " '（与 favorites-export-import.ts 的现成实现同口径）。 */
export function escapeHtml(str: string): string {
  if (!str) return ''
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}
