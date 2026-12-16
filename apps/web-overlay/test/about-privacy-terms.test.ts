import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import AboutPage from "../src/app/about/page";
import PrivacyPage from "../src/app/privacy/page";
import TermsPage from "../src/app/terms/page";
import { Footer } from "../src/components/footer";

/**
 * 关于/隐私/条款三页渲染守卫（2026-12-12 手机端实测发现本站无此三页后补建）：
 * 三页可直渲、标题与关键口径在 HTML 里；页脚含三页链接。
 */
describe("关于/隐私/条款三页", () => {
  it("关于页：定位与主要入口", () => {
    const html = renderToString(createElement(AboutPage));
    expect(html).toContain("关于山羊胡");
    expect(html).toContain('href="/category"');
    expect(html).toContain('href="/me/feedback"');
  });

  it("关于页：收录与排序原则（官方入口/付费隔离/核验时间）", () => {
    const html = renderToString(createElement(AboutPage));
    expect(html).toContain("收录与排序原则");
    expect(html).toContain("只指向官方入口");
    expect(html).toContain("付费不决定自然排序");
    expect(html).toContain("不与自然条目混排");
    expect(html).toContain("待核验");
  });

  it("关于页：配置 origin 时输出 AboutPage JSON-LD（深测 A3）", () => {
    const prev = process.env.NAVHUB_SITE_URL;
    process.env.NAVHUB_SITE_URL = "https://www.58q8.com";
    try {
      const html = renderToString(createElement(AboutPage));
      expect(html).toContain('type="application/ld+json"');
      expect(html).toContain('"@type":"AboutPage"');
      expect(html).toContain('"url":"https://www.58q8.com/about"');
    } finally {
      if (prev === undefined) delete process.env.NAVHUB_SITE_URL;
      else process.env.NAVHUB_SITE_URL = prev;
    }
  });

  it("隐私页：账号/收藏加密/本机数据/遥测口径", () => {
    const html = renderToString(createElement(PrivacyPage));
    expect(html).toContain("隐私政策");
    expect(html).toContain("端到端加密");
    expect(html).toContain("localStorage");
    expect(html).toContain("遥测开关");
  });

  it("条款页：服务内容/账号/投稿口径", () => {
    const html = renderToString(createElement(TermsPage));
    expect(html).toContain("服务条款");
    expect(html).toContain("第三方网站");
    expect(html).toContain('href="/privacy"');
  });

  it("页脚含关于/隐私政策/服务条款链接", () => {
    const html = renderToString(createElement(Footer));
    expect(html).toContain('href="/about"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
  });
});
