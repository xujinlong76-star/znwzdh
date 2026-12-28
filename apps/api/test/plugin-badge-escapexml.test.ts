import { describe, expect, it } from "vitest";
import { escapeXml, renderBadgeSvg } from "../src/routes/plugin-presentation.ts";

/**
 * 守卫（fixall 2026-12-29 07:17 轮，搭车 #1807 同族）：徽章 SVG 的 escapeXml
 * 此前只转义特殊字符、不剥 C0 控制字符，用户可控 ?label=a%00b%0Bc 可产出
 * 非法 XML 使外链徽章碎图。修复：先剥 INVALID_XML_CHARS 再转义（同 feed 口径）。
 */
describe("plugin badge escapeXml 剥 C0 控制字符", () => {
  it("剥除 NUL/VT/US 等非法字符，保留 \t\n 与正常中英文/★", () => {
    expect(escapeXml("a\u0000b\u000bc\u001fd")).toBe("abcd");
    expect(escapeXml("中文★\t\n")).toBe("中文★\t\n");
  });
  it("特殊字符仍转义", () => {
    expect(escapeXml("<a>&'\"")).toBe("&lt;a&gt;&amp;&apos;&quot;");
  });
  it("renderBadgeSvg 输出无非法 XML 字符", () => {
    const svg = renderBadgeSvg("58q8\u0000", "ok\u000b\u001f", "#4c1");
    expect(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(svg)).toBe(false);
    expect(svg).toContain("58q8");
  });
});
