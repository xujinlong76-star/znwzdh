/**
 * R12 / R21：唯一 HTML 净化入口 lib/sanitize.ts 的回归测试。
 *
 * 钉住的语义：
 *   1. 脚本 / 事件处理器 / javascript: URI / iframe 等主动内容被去掉；
 *   2. 正常正文与链接保留；
 *   3. 导出的 .html 一律带 CSP meta（default-src 'none'; sandbox），
 *      且 CSP 在净化之后注入（DOMPurify 会剥离 <meta>）。
 */
import { describe, expect, it } from "vitest";
import { buildExportableArchiveHtml, sanitizeHtml } from "@/lib/sanitize";

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; sandbox">`;

describe("sanitizeHtml", () => {
  it("去掉 script 与事件处理器，保留正文", () => {
    const out = sanitizeHtml(
      `<p onclick="alert(1)">正文</p><script>alert(2)</script><a href="https://example.com">链接</a>`,
    );
    expect(out).not.toContain("<script");
    expect(out).not.toContain("onclick");
    expect(out).toContain("正文");
    expect(out).toContain("https://example.com");
  });

  it("去掉 javascript: URI 与 iframe/object 等主动内容", () => {
    const out = sanitizeHtml(
      `<a href="javascript:alert(1)">点我</a><iframe src="https://evil.example.com"></iframe><img src="x" onerror="alert(3)">`,
    );
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("onerror");
  });

  it("mXSS 常见载荷：嵌套 / 未闭合标签不带出可执行脚本", () => {
    const out = sanitizeHtml(
      `<math><mtext><script>alert(1)</script></mtext></math><svg><a><animate attributeName="href" values="javascript:alert(2)"/></a></svg>`,
    );
    expect(out).not.toContain("<script");
    expect(out).not.toContain("javascript:");
  });
});

describe("buildExportableArchiveHtml", () => {
  it("无 head 的文档：CSP 前置，脚本已净化", () => {
    const out = buildExportableArchiveHtml(`<p>正文</p><script>alert(1)</script>`);
    expect(out.startsWith(CSP)).toBe(true);
    expect(out).not.toContain("<script");
    expect(out).toContain("正文");
  });

  it("有 head 的文档：DOMPurify 返回片段，CSP 前置、脚本已净化", () => {
    const out = buildExportableArchiveHtml(
      `<!doctype html><html><head><title>t</title></head><body><p>正文</p></body></html>`,
    );
    expect(out.startsWith(CSP)).toBe(true);
    expect(out).toContain("正文");
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<title>");
  });

  it("CSP 恰好出现一次", () => {
    const out = buildExportableArchiveHtml(`<html><head></head><body><p>x</p></body></html>`);
    expect(out.split("Content-Security-Policy").length - 1).toBe(1);
  });
});
