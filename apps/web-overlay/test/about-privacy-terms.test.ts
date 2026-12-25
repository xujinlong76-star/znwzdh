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
    expect(html).toContain("关于58q8");
    expect(html).toContain('href="/category"');
    expect(html).toContain('href="/me/feedback"');
    // P0 承接枢纽内链（2026-12-19 战略轮次65）：场景/平替两枢纽须从关于页主要入口可达，
    // 锚文本描述目标页（Google 内链规范：可抓取 <a href> + 描述性锚文本）。
    expect(html).toContain('href="/scenes"');
    expect(html).toContain("按场景找工具");
    expect(html).toContain('href="/similar"');
    expect(html).toContain("找相似站与平替");
  });

  it("关于页：收录与排序原则（官方入口/付费隔离/核验时间）", () => {
    const html = renderToString(createElement(AboutPage));
    expect(html).toContain("收录、排序与付费隔离规则");
    expect(html).toContain('id="trust"');
    expect(html).toContain("不买评分与平替首选");
    expect(html).toContain("逐项回官方页面核对");
    expect(html).toContain("只指向官方入口");
    expect(html).toContain("付费不买自然排序位置");
    expect(html).toContain("不与自然条目混排");
    expect(html).toContain("待核验");
    expect(html).toContain("核验覆盖（截至 2026-12-17）");
    expect(html).toContain("已逐项回官网核验 27 个工具");
    expect(html).toContain("不展示中位价等类目统计");
  });

  it("隐私页：普通收藏明文同步按账号隔离、E2EE 仅金库域（防假加密句回归）", () => {
    const html = renderToString(createElement(PrivacyPage));
    expect(html).toContain("隐私政策");
    // 正向：与实现一致的事实句（adapter 明文组 ops、store 明文落表、按 user_id 隔离）
    expect(html).toContain("明文字段");
    expect(html).toContain("按账号隔离");
    expect(html).toContain("普通收藏同步不采用端到端加密");
    expect(html).toContain("云端回收站");
    expect(html).toContain("90 天");
    // 负向：历史假承诺不得回归（订正前页面必红）。钉普通收藏假句原句而非
    // 「服务端只保存密文」——后者是金库域合法表述（client 支隐私页已用），钉它会假红。
    expect(html).not.toContain("收藏采用端到端加密");
    expect(html).not.toContain("收藏内容在你的设备上加密后才上传");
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
