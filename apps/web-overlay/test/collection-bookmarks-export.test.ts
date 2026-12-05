import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { escapeHtml } from "../src/lib/sanitize";
import { buildCollectionBookmarksHtml } from "../src/lib/collection-bookmarks-export";

/**
 * R82 [Medium 已确认]：专题合集书签导出 HTML 零转义（存储型 XSS）。
 *
 * 锁：标题 / 描述 / URL / 合集标题 6 处插值全部经唯一入口 escapeHtml；
 * 导出文件带 CSP meta `default-src 'none'; sandbox`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const viewSrc = readFileSync(
  resolve(HERE, "..", "src/app/collections/[slug]/collection-detail-view.tsx"),
  "utf8",
);

describe("R82 escapeHtml（唯一入口 lib/sanitize.ts）", () => {
  it("转义 & < > \" ' 五个字符", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#039;");
    expect(escapeHtml("")).toBe("");
    expect(escapeHtml("plain text")).toBe("plain text");
  });
});

describe("R82 buildCollectionBookmarksHtml", () => {
  const malicious = {
    collection: { title: "<script>alert(1)</script>合集" },
    sites: [
      {
        url: 'https://example.com/?a="b',
        title: "x</A><svg onload=alert(1)>",
        description: "</TITLE><script>alert(1)</script>",
        collectionNote: null,
      },
    ],
  };

  it("含 </A><svg onload=…> 的标题/描述导出后被转义、无可执行标签", () => {
    const html = buildCollectionBookmarksHtml(malicious.collection, malicious.sites, 1700000000);
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("<script");
    // 模板自身的 </TITLE> 闭合标签仍在；断言 payload 里的那一份已被转义
    expect(html).toContain("&lt;/A&gt;&lt;svg onload=alert(1)&gt;");
    expect(html).toContain("&lt;/TITLE&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("合集标题在 TITLE / H1 / H3 三处全部转义", () => {
    // 用干净站点，避免描述里的 payload 干扰计数
    const html = buildCollectionBookmarksHtml(
      malicious.collection,
      [{ url: "https://example.com/", title: "正常站" }],
      1700000000,
    );
    expect(html.match(/&lt;script&gt;/g)?.length).toBe(3);
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("URL 里的双引号被转义，打不破 HREF 属性", () => {
    const html = buildCollectionBookmarksHtml(malicious.collection, malicious.sites, 1700000000);
    expect(html).toContain('HREF="https://example.com/?a=&quot;b"');
  });

  it("导出 HTML 带 CSP meta（纵深：default-src 'none'; sandbox）", () => {
    const html = buildCollectionBookmarksHtml({ title: "正常合集" }, [], 1700000000);
    expect(html).toContain(
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; sandbox">',
    );
  });

  it("正常标题/URL 原样通过，ADD_DATE 正常", () => {
    const html = buildCollectionBookmarksHtml(
      { title: "前端导航" },
      [{ url: "https://example.com/a", title: "示例站", description: "一个好站" }],
      1700000000,
    );
    expect(html).toContain('<A HREF="https://example.com/a" ADD_DATE="1700000000">示例站</A>');
    expect(html).toContain("<DD>一个好站");
  });
});

describe("R82 视图接线：handleExportBookmarks 走已转义的 builder", () => {
  it("视图调 buildCollectionBookmarksHtml，不再内联拼未转义模板", () => {
    expect(viewSrc).toContain("buildCollectionBookmarksHtml(collection, sites)");
    expect(viewSrc).not.toContain('HREF="${s.url}"');
    expect(viewSrc).not.toContain("${s.title}</A>");
    expect(viewSrc).not.toContain("${collection.title} - 山羊胡专题书签</TITLE>");
  });
});
