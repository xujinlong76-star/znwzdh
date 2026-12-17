import { describe, it, expect } from "vitest";
import { enrichArchiveForClient } from "../src/routes/archive.ts";
import type { SiteOfflineArchive } from "@navhub/core";

/**
 * 公开 archive GET 一族性能面守卫：enrichArchiveForClient 是纯派生
 * （只依赖 htmlContent/title/excerpt/tags/byteSize），大快照纯文本抽取
 * 热态 p50 4.62ms。守卫断言「同一快照重复 enrich 命中缓存」的语义契约：
 * 派生对象（meta）引用跨调用稳定——无缓存时每次都是新对象，此断言为红。
 */
function makeArchive(overrides: Partial<SiteOfflineArchive> = {}): SiteOfflineArchive {
  return {
    siteId: "site-1",
    title: "示例站点",
    url: "https://example.com",
    capturedAt: 1_700_000_000_000,
    excerpt: "站点描述",
    readTimeMinutes: 1,
    htmlContent:
      "<article><h1>示例站点</h1><p>正文第一段</p><p>正文第二段</p><ul><li>条目一</li><li>条目二</li></ul></article>",
    byteSize: 100,
    tags: ["git", "devops"],
    ...overrides,
  };
}

describe("enrichArchiveForClient memoize（archive GET 一族性能面）", () => {
  it("同一快照重复 enrich：派生结果命中缓存（meta 对象引用稳定）", () => {
    const archive = makeArchive();
    const first = enrichArchiveForClient(archive);
    const second = enrichArchiveForClient(archive);
    expect(first.plainText).toBe(second.plainText);
    // 缓存命中：派生的 meta 对象被复用而非每次新建（无 memoize 时此断言为红）
    expect(first.meta).toBe(second.meta);
  });

  it("输入指纹变化（htmlContent/title/excerpt/tags）即失效，产出随新快照更新", () => {
    const original = enrichArchiveForClient(makeArchive());
    const updated = enrichArchiveForClient(
      makeArchive({
        htmlContent: "<article><h1>新标题</h1><p>新正文</p></article>",
        title: "新标题",
        excerpt: "新描述",
        tags: ["new"],
      }),
    );
    expect(updated.plainText).not.toBe(original.plainText);
    expect(updated.plainText).toContain("# 新标题");
    expect(updated.meta.description).toBe("新描述");
    expect(updated.meta.keywords).toEqual(["new"]);
  });

  it("回归：派生字段契约完整且原字段保留", () => {
    const enriched = enrichArchiveForClient(makeArchive());
    expect(enriched.plainText).toContain("# 示例站点");
    expect(enriched.plainText).toContain("- 条目一");
    expect(enriched.contentLength).toBe(enriched.plainText.length);
    expect(enriched.meta.description).toBe("站点描述");
    expect(enriched.meta.keywords).toEqual(["git", "devops"]);
    expect(enriched.siteId).toBe("site-1");
    expect(enriched.htmlContent).toContain("<article>");
  });
});
