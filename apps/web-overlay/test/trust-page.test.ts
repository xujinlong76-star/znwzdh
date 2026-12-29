import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import TrustPage from "../src/app/trust/page";
import AboutPage from "../src/app/about/page";
import { Footer } from "../src/components/footer";
import { STATIC_PATHS } from "../src/lib/seo/sitemap-entries";
import { LLMS_ENTRIES, buildLlmsTxt } from "../src/lib/seo/llms-txt";

/**
 * 核验透明页守卫（2026-12-29）：/trust 是信任规则唯一详版。
 * 主张须有真实机制依据（site-decision 核验信封 / site-health 巡检判定 /
 * json-ld 不写 aggregateRating），无真实数据不写数字、不造评分；
 * /about 只留摘要防两份口径漂移；sitemap/页脚/llms.txt 三处入链齐全。
 */
describe("核验透明页 /trust", () => {
  it("渲染：收录/排序付费隔离/核验/存活巡检/纠错五节", () => {
    const html = renderToString(createElement(TrustPage));
    expect(html).toContain("核验与透明度");
    expect(html).toContain("只指向官方入口");
    expect(html).toContain("付费不买自然排序位置");
    expect(html).toContain("不买评分与平替首选");
    expect(html).toContain("不与自然条目混排");
    expect(html).toContain("逐项回官方页面核对");
    expect(html).toContain("待核验");
    expect(html).toContain("核验覆盖（截至 2026-12-17）");
    expect(html).toContain("已逐项回官网核验 27 个工具");
    expect(html).toContain("不展示中位价等类目统计");
    expect(html).toContain("单次巡检失败只记疑似");
    expect(html).toContain("疑似反爬");
    expect(html).toContain("没有巡检记录的站点不显示存活结论");
    // 返修（2026-12-29 复核）：巡检日期在悬停 title 非徽标外显；平替「可用」
    // 仅实测可用才可宣称（dead-link 纪律），无平替时不无条件承接。
    expect(html).toContain("悬停可看巡检日期");
    expect(html).toContain("平替入口（如有）");
    expect(html).not.toContain("可用平替入口");
    expect(html).not.toContain("并标注巡检日期");
    expect(html).toContain('href="/me/feedback"');
    expect(html).toContain('href="/changelog"');
  });

  it("不造评分：明示无评价体系、不写 aggregateRating 数字", () => {
    const html = renderToString(createElement(TrustPage));
    expect(html).toContain("没有用户评价体系");
    expect(html).not.toMatch(/\d(\.\d)?\s*分|★|ratingValue/);
  });

  it("/about 只留摘要并链向 /trust，旧 #trust 锚点保留", () => {
    const html = renderToString(createElement(AboutPage));
    expect(html).toContain('id="trust"');
    expect(html).toContain('href="/trust"');
    // 详版独有口径不再在 /about 重复一份
    expect(html).not.toContain("已逐项回官网核验 27 个工具");
  });

  it("入链闭环：sitemap 静态清单、页脚、llms.txt 均含 /trust", () => {
    expect(STATIC_PATHS as readonly string[]).toContain("/trust");
    const footer = renderToString(createElement(Footer));
    expect(footer).toContain('href="/trust"');
    expect(LLMS_ENTRIES.map((e) => e.path)).toContain("/trust");
    expect(buildLlmsTxt("https://www.example.test")).toContain("/trust");
  });
});
