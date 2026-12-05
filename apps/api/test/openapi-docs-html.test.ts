import { describe, expect, it } from "vitest";
import { renderDocsHtml } from "../src/openapi";

/**
 * R103 [Info 已确认]：/api/docs 的 renderDocsHtml 把 op.summary 未转义拼进 HTML。
 *
 * 锁：summary 与 info.title / info.version / info.description 统一走
 * 同一 escHtml（与路径模板同口径：< → &lt;、> → &gt;）。
 * 当前来源只是静态文案，属潜伏纵深；将来描述拼入动态串时此处即防线。
 */

describe("R103 renderDocsHtml：summary 与 info 字段全部转义", () => {
  const doc = {
    info: {
      title: 'API <script>alert(1)</script>',
      version: '1.0<b>',
      description: 'desc <img src=x onerror=alert(1)>',
    },
    paths: {
      "/api/x/<id>": {
        get: { summary: "<script>alert(1)</script>", security: [] },
        post: { summary: "正常说明", security: [{ bearer: [] }] },
      },
    },
  };

  it("含 <script> 的 summary 被转义，输出里无可执行标签", () => {
    const html = renderDocsHtml(doc as unknown as Record<string, unknown>);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("info.title / version / description 同样转义", () => {
    const html = renderDocsHtml(doc as unknown as Record<string, unknown>);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("v1.0&lt;b&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img src=x");
  });

  it("路径模板仍按原口径转义，正常 summary 原样通过", () => {
    const html = renderDocsHtml(doc as unknown as Record<string, unknown>);
    expect(html).toContain("/api/x/&lt;id&gt;");
    expect(html).toContain("正常说明");
  });
});
