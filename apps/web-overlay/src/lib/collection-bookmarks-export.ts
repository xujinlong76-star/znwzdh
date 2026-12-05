/**
 * 专题合集书签导出 HTML 构建（R82）。
 *
 * 全部 6 处插值（站点 URL / 标题 / 备注或描述、合集标题 ×3）一律走唯一入口
 * lib/sanitize.ts 的 escapeHtml；URL 进 HREF 属性时 `"` 同样被转义，
 * 属性越狱不成立。导出文件 <head> 另加 CSP meta
 * `default-src 'none'; sandbox` 作纵深（与 R12 修复同款口径）：
 * 即便转义被未知方式绕过，导出的文件在浏览器里仍不能联网、不能跑脚本。
 *
 * 纯函数：便于回归测试直接断言导出内容，不依赖组件挂载。
 */
import { escapeHtml } from '@/lib/sanitize'

export interface CollectionBookmarkSite {
  url: string
  title: string
  description?: string | null
  collectionNote?: string | null
}

export interface CollectionBookmarkCollection {
  title: string
}

/**
 * 生成 Netscape 书签格式 HTML（与旧 handleExportBookmarks 逐字节同构，
 * 只差：6 处插值全部转义 + 补 CSP meta）。
 */
export function buildCollectionBookmarksHtml(
  collection: CollectionBookmarkCollection,
  sites: CollectionBookmarkSite[],
  nowSec: number = Math.floor(Date.now() / 1000),
): string {
  const now = nowSec
  const items = sites
    .map(
      (s) =>
        `        <DT><A HREF="${escapeHtml(s.url)}" ADD_DATE="${now}">${escapeHtml(s.title)}</A>${
          s.collectionNote || s.description ? `\n        <DD>${escapeHtml(s.collectionNote || s.description || '')}` : ''
        }`,
    )
    .join('\n')
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file. -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; sandbox">
<TITLE>${escapeHtml(collection.title)} - 山羊胡专题书签</TITLE>
<H1>${escapeHtml(collection.title)}</H1>
<DL><p>
    <DT><H3 ADD_DATE="${now}" LAST_MODIFIED="${now}">${escapeHtml(collection.title)}</H3>
    <DL><p>
${items}
    </DL><p>
</DL><p>`
}
